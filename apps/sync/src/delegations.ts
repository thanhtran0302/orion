/**
 * Les sous-tâches que les agents lancent en arrière-plan (outil delegate_task de Hermes). Hermes les fait tourner après
 * la réponse de l'agent, puis range leurs résultats dans sa session sans le relancer : c'est au client de reprendre la
 * main. Le service s'en charge pour tous les appareils, même endormis :
 * - à leur lancement (repéré par groups.ts après un tour mené ici, ou signalé par l'app qui a mené la réponse :
 *   `/delegations/watch`), elles sont écrites sur la réponse de l'agent (`delegations`) ;
 * - le service lit la session de l'agent toutes les 5 s, jusqu'à leur retour, et met la réponse à jour ;
 * - au retour, il relance l'agent dans la conversation (groups.ts, `followUp`) pour qu'il donne la suite promise ;
 * - « Arrêter » (`/delegations/stop`) : Hermes ne sait pas les arrêter par son API, alors une courte tâche, invisible
 *   dans la conversation, demande à l'agent de le faire (delegate_task, action stop). Leur retour ne relance personne.
 * Le même suivi existe dans l'app, pour un serveur sans ce service (apps/desktop/src/main/delegations.ts).
 * La clé de Hermes (ou du profil) est celle que garde le service (auth.ts) ; celle qu'envoie encore une app d'avant les
 * comptes sert en secours, en mémoire le temps du suivi, jamais écrite. Un redémarrage du service arrête les suivis :
 * les apps les redemandent quand elles le rejoignent.
 */
import { randomUUID } from "node:crypto";
import { keyFor } from "./auth.ts";
import { force, record } from "./db.ts";
import { followUp, SERVICE_DEVICE, type Member } from "./groups.ts";
import { Hermes, type SessionMessage } from "./hermes/api.ts";

export type Task = { goal: string; status: "running" | "done" | "error" | "stopped"; durationS?: number };

/** apps/desktop/src/shared/types.ts, Delegation. */
export type Delegation = {
  id: string;
  agentId?: string;
  sessionId: string;
  profile?: string;
  tasks: Task[];
  state: "running" | "stopping" | "done" | "stopped" | "lost";
  startedAt: number;
  endedAt?: number;
  followUp?: string;
};

type Named = { id: string; name: string };

/** De quoi suivre des sous-tâches, puis relancer l'agent qui les a lancées : sa consigne, sa clé, où il parle. */
export type DelegationWatch = {
  conversationId: string;
  /** La réponse de l'agent qui porte ces sous-tâches. */
  messageId: string;
  kind: "direct" | "group";
  title: string;
  /**
   * L'agent (sans `id` : l'assistant d'une conversation libre), avec sa consigne et son profil dédié. `key` : la clé de
   * ce profil, qu'envoie encore une app d'avant les comptes.
   */
  agent: { id?: string; name: string; instructions: string; profile?: string; key?: string };
  /** Groupe : les noms des agents, pour dire qui a écrit quoi dans la relance. */
  names?: Named[];
  delegation: Delegation;
};

type Deps = {
  hermesUrl: string;
  serialize: <T>(task: () => Promise<T>) => Promise<T>;
  broadcast: (rev: number) => void;
};

const POLL_MS = Number(process.env.DELEGATIONS_POLL_MS ?? 5000);
/** Sans nouvelles au bout de 3 heures : on arrête de les attendre. */
const MAX_MS = 3 * 3600_000;
/** Les derniers messages de la session lus à chaque fois : le retour est d'habitude le tout dernier. */
const WINDOW = 40;
const STOP_WAIT_MS = 120_000;
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);

let deps: Deps;
type Tracked = { token?: string; request: DelegationWatch; stop: boolean };
const tracked = new Map<string, Tracked>();

export function startDelegations(next: Deps): void {
  deps = next;
}

export function trackedDelegations(): number {
  return tracked.size;
}

/** Suit ces sous-tâches jusqu'à leur retour (une seule fois chacune : une nouvelle demande met juste la clé à jour). */
export function watchDelegation(token: string | undefined, request: DelegationWatch): void {
  const id = request.delegation.id;
  const known = tracked.get(id);
  if (known) {
    known.token = token ?? known.token;
    known.request = { ...request, delegation: known.request.delegation };
    return;
  }
  if (request.delegation.state !== "running" && request.delegation.state !== "stopping") return;
  const entry: Tracked = { token, request: structuredClone(request), stop: false };
  tracked.set(id, entry);
  // Un arrêt demandé avant un redémarrage du service : on le redemande, sans risque s'il a déjà eu lieu.
  if (request.delegation.state === "stopping") void askToStop(entry);
  void follow(entry)
    .catch((e: unknown) => console.error(`Sous-tâches ${id} :`, e))
    .finally(() => tracked.delete(id));
}

/** « Arrêter » : l'agent arrête ses sous-tâches. Rend la main tout de suite ; la réponse dit « Arrêt demandé ». */
export async function stopDelegation(token: string | undefined, request: DelegationWatch): Promise<void> {
  watchDelegation(token, request);
  const entry = tracked.get(request.delegation.id);
  if (!entry || entry.stop) return;
  void askToStop(entry);
  entry.request.delegation.state = "stopping";
  await save(entry);
}

async function follow(entry: Tracked): Promise<void> {
  const d = entry.request.delegation;
  for (;;) {
    await sleep(POLL_MS);
    if (Date.now() - d.startedAt > MAX_MS) {
      d.state = "lost";
      d.endedAt = Date.now();
      await save(entry);
      return;
    }
    let rows: SessionMessage[];
    try {
      rows = await (await client(entry)).sessionMessages(d.sessionId, WINDOW);
    } catch {
      continue; // Hermes injoignable un moment : on réessaie au tour suivant
    }
    const back = completionIn(
      rows,
      d.id,
      d.tasks.map((t) => t.goal),
    );
    if (!back) continue;
    const changed = merge(d, back);
    if (!back.final) {
      if (changed && !(await save(entry))) return;
      continue;
    }
    d.endedAt = back.at;
    d.state = entry.stop && d.tasks.some((t) => t.status === "stopped") ? "stopped" : "done";
    for (const task of d.tasks) if (task.status === "running") task.status = entry.stop ? "stopped" : "error";
    // La réponse a disparu (conversation supprimée) : personne à relancer.
    if (!(await save(entry))) return;
    if (!entry.stop) relaunch(entry, back.at);
    return;
  }
}

/** L'agent reprend la main dans la conversation, avec les résultats (groups.ts). */
function relaunch(entry: Tracked, since: number): void {
  const { conversationId, kind, title, agent, names = [], delegation } = entry.request;
  const member: Member = { id: agent.id ?? "", name: agent.name, role: "", instructions: agent.instructions, profile: agent.profile, key: agent.key };
  followUp(entry.token, {
    conversationId,
    kind,
    title,
    member,
    sessionId: delegation.sessionId,
    names,
    since,
    relaunch: "delegation",
    started: (replyId) => {
      delegation.followUp = replyId;
      void save(entry).catch((e: unknown) => console.error("Délégation, la reprise :", e));
    },
  });
}

/**
 * Demande à l'agent d'arrêter ses sous-tâches : une courte tâche dans sa session, qui n'apparaît pas dans la
 * conversation. Leur retour (interrompu) arrive ensuite comme d'habitude.
 */
async function askToStop(entry: Tracked): Promise<void> {
  entry.stop = true;
  const { delegation: d, agent } = entry.request;
  try {
    const hermes = await client(entry);
    const run = await hermes.createRun({ text: stopText(d.id) }, d.sessionId, randomUUID(), agent.instructions);
    if (!run.run_id) return;
    const deadline = Date.now() + STOP_WAIT_MS;
    while (Date.now() < deadline) {
      await sleep(1500);
      const state = await hermes.getRun(run.run_id).catch(() => null);
      if (state?.status && TERMINAL.has(state.status)) return;
    }
    await hermes.stop(run.run_id);
  } catch (e) {
    console.error(`Arrêt des sous-tâches ${d.id} :`, e);
  }
}

export function stopText(id: string): string {
  return [
    `[Orion] L'utilisateur demande d'arrêter tout de suite les sous-tâches que tu as lancées en arrière-plan (délégation ${id}).`,
    "Appelle delegate_task avec action « list », puis action « stop » avec le subagent_id de chacune qui tourne encore.",
    "Ne lance rien d'autre et ne refais pas leur travail. Réponds seulement : Arrêtées.",
  ].join(" ");
}

/** Un client de Hermes pour l'agent, avec la clé que garde le service (celles de la requête en secours). */
async function client(entry: Tracked): Promise<Hermes> {
  const { profile, key } = entry.request.agent;
  return new Hermes(deps.hermesUrl, await keyFor(profile, profile ? key : entry.token), profile);
}

/** Écrit l'état des sous-tâches sur la réponse qui les porte. false : elle n'existe plus. */
async function save(entry: Tracked): Promise<boolean> {
  const { conversationId, messageId, delegation } = entry.request;
  const rev = await deps.serialize(async () => {
    const stored = await record("message", messageId);
    const m = stored?.data as Record<string, unknown> | null | undefined;
    if (!m) return null;
    const list = Array.isArray(m.delegations) ? (m.delegations as Delegation[]) : [];
    const at = list.findIndex((x) => x.id === delegation.id);
    m.delegations = at === -1 ? [...list, delegation] : list.map((x, i) => (i === at ? delegation : x));
    return force(SERVICE_DEVICE, [{ kind: "message", id: messageId, parent: conversationId, data: m, at: Date.now() }]);
  });
  if (rev === null) return false;
  deps.broadcast(rev);
  return true;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- Lire la session (comme l'app)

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

type Back = { final: boolean; at: number; tasks: Map<number, Pick<Task, "status" | "durationS">> };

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

function statusOf(status: string): Task["status"] {
  if (["completed", "success", "done"].includes(status)) return "done";
  if (["interrupted", "cancelled", "stopped"].includes(status)) return "stopped";
  return "error";
}

/** Reporte le retour sur les tâches. Renvoie true si quelque chose a changé. */
function merge(d: Delegation, back: Back): boolean {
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
