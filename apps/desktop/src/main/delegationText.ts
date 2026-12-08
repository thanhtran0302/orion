/**
 * Ce que la session Hermes d'un agent dit de ses sous-tâches en arrière-plan (delegate_task) : leur lancement, puis
 * leur retour. Le même code que le service du serveur (apps/sync/src/delegations.ts), qui les suit d'habitude.
 */
import type { DelegatedTask, Delegation } from "../shared/types";
import type { SessionMessage } from "./hermes";

/**
 * Les sous-tâches lancées en arrière-plan depuis `since` (ms), d'après les résultats de delegate_task dans la session :
 * `{"status": "dispatched", "mode": "background", "delegation_id": …, "goals": […]}`.
 */
export function launchedIn(rows: SessionMessage[], since: number): Pick<Delegation, "id" | "tasks" | "startedAt">[] {
  const found: Pick<Delegation, "id" | "tasks" | "startedAt">[] = [];
  for (const row of rows) {
    if (row.role !== "tool" || typeof row.content !== "string" || !row.content.includes('"dispatched"')) continue;
    const at = (row.timestamp ?? 0) * 1000;
    if (at && at < since) continue;
    let data: { status?: unknown; mode?: unknown; delegation_id?: unknown; goals?: unknown; goal?: unknown };
    try {
      data = JSON.parse(row.content) as typeof data;
    } catch {
      continue;
    }
    if (data.status !== "dispatched" || data.mode !== "background" || typeof data.delegation_id !== "string") continue;
    const goals = (Array.isArray(data.goals) ? data.goals : [data.goal]).filter((g): g is string => typeof g === "string");
    if (goals.length === 0 || found.some((d) => d.id === data.delegation_id)) continue;
    found.push({ id: data.delegation_id, tasks: goals.map((goal) => ({ goal: goal.slice(0, 600), status: "running" })), startedAt: at || Date.now() });
  }
  return found;
}

export type Back = { final: boolean; at: number; tasks: Map<number, Pick<DelegatedTask, "status" | "durationS">> };

/**
 * Ce que la session dit du retour de ces sous-tâches. Hermes y range un message par lot terminé (« [ASYNC DELEGATION
 * BATCH COMPLETE — id] », une ligne « --- ✓ TASK 1/4: … (status=completed, api_calls=6, 74.35s) --- » par tâche), ou
 * par tâche seule (« [ASYNC DELEGATION COMPLETE — id] »), et prévient d'une tâche en échec pendant que les autres
 * tournent (« [ASYNC DELEGATION TASK FAILED — id, task 2/4] »).
 */
export function completionIn(rows: SessionMessage[], id: string, goals: string[]): Back | undefined {
  let back: Back | undefined;
  /** Les tâches revenues pour de bon (pas seulement signalées en échec), parmi les `total` de l'appel. */
  const reported = new Set<number>();
  let total = goals.length;
  for (const row of rows) {
    const text = typeof row.content === "string" ? row.content : "";
    const head = /^\[ASYNC DELEGATION (BATCH COMPLETE|COMPLETE|TASK FAILED) — ([^\],]+)(?:, task (\d+)\/\d+)?\]/.exec(text);
    if (!head || head[2].trim() !== id) continue;
    back ??= { final: false, at: 0, tasks: new Map() };
    back.at = Math.max(back.at, (row.timestamp ?? 0) * 1000 || Date.now());
    if (head[1] === "TASK FAILED") {
      const index = Number(head[3]) - 1;
      if (!reported.has(index)) back.tasks.set(index, { status: "error" });
      continue;
    }
    if (head[1] === "COMPLETE") {
      // Une tâche seule : laquelle, d'après son but (« Original goal: … »).
      const goal = /^Original goal: (.*)$/m.exec(text)?.[1]?.slice(0, 80) ?? "";
      const matched = goal ? goals.findIndex((g) => g.startsWith(goal) || goal.startsWith(g.slice(0, 80))) : -1;
      const index = matched >= 0 ? matched : Math.max(0, goals.findIndex((_, i) => !reported.has(i)));
      const status = /^Status: ([\w-]+)/m.exec(text)?.[1] ?? "completed";
      const seconds = /Duration: ([\d.]+)s/.exec(text)?.[1];
      back.tasks.set(index, { status: statusOf(status), ...(seconds ? { durationS: Number(seconds) } : {}) });
      reported.add(index);
      continue;
    }
    let lines = 0;
    for (const line of text.split("\n")) {
      const task = /^--- \S+ TASK (\d+)\/(\d+)\b.*\(status=([\w-]+)(?:, api_calls=\d+)?(?:, ([\d.]+)s)?/.exec(line);
      if (!task) continue;
      lines++;
      total = Math.max(total, Number(task[2]));
      reported.add(Number(task[1]) - 1);
      back.tasks.set(Number(task[1]) - 1, { status: statusOf(task[3]), ...(task[4] ? { durationS: Number(task[4]) } : {}) });
    }
    // Le lot a échoué tout entier (« --- ERROR --- ») : aucune tâche n'a abouti.
    if (lines === 0) {
      for (let i = 0; i < total; i++) {
        reported.add(i);
        if (!back.tasks.has(i)) back.tasks.set(i, { status: "error" });
      }
    }
  }
  // Un lot à part (`group` de delegate_task) ne rapporte que ses tâches : les autres reviennent dans d'autres messages.
  if (back) back.final = reported.size >= Math.max(total, 1);
  return back;
}

function statusOf(status: string): DelegatedTask["status"] {
  if (["completed", "success", "done"].includes(status)) return "done";
  if (["interrupted", "cancelled", "stopped"].includes(status)) return "stopped";
  return "error";
}

/** Reporte le retour sur les tâches. Renvoie true si quelque chose a changé. */
export function merge(d: Delegation, back: Back): boolean {
  let changed = false;
  for (const [index, result] of back.tasks) {
    const task = d.tasks[index];
    if (!task || (task.status === result.status && task.durationS === result.durationS)) continue;
    task.status = result.status;
    if (result.durationS !== undefined) task.durationS = result.durationS;
    changed = true;
  }
  return changed;
}

/** La consigne de la courte tâche qui fait arrêter ses sous-tâches à l'agent (Hermes n'a pas d'autre moyen). */
export function stopText(id: string): string {
  return [
    `[Orion] L'utilisateur demande d'arrêter tout de suite les sous-tâches que tu as lancées en arrière-plan (délégation ${id}).`,
    "Appelle delegate_task avec action « list », puis action « stop » avec le subagent_id de chacune qui tourne encore.",
    "Ne lance rien d'autre et ne refais pas leur travail. Réponds seulement : Arrêtées.",
  ].join(" ");
}

/** Ce qu'on rappelle à l'agent qui reprend la main : ses résultats sont arrivés juste avant. */
export const TASKS_BACK =
  "(Les sous-tâches que tu as lancées en arrière-plan sont terminées : leurs résultats viennent d'arriver, juste avant ce message. Appuie-toi dessus, sans relancer les mêmes recherches.)";
