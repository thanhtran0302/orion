/** Les attentes d'un agent (bloc ```orion-wait```, ticket 12) : ce que l'app lit dans sa réponse. */
import type { ChatMessage, WaitState } from "./types";

/** Les blocs ```orion-wait``` d'une réponse, dans l'ordre. */
export function waitBlocks(text: string): { what: string; from?: string; until?: string; then: string }[] {
  const found: { what: string; from?: string; until?: string; then: string }[] = [];
  for (const match of text.matchAll(/```orion-wait\s*\n([\s\S]*?)```/g)) {
    try {
      const raw = JSON.parse(match[1]) as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
      const what = str(raw.what);
      const then = str(raw.then);
      if (what && then) found.push({ what, then, ...(str(raw.from) ? { from: str(raw.from) } : {}), ...(str(raw.until) ? { until: str(raw.until) } : {}) });
    } catch {
      /* un bloc mal formé : ignoré */
    }
  }
  return found;
}

// ---------------------------------------------------------------- La pastille au-dessus du champ (WaitPill.tsx)

/** Une attente encore ouverte de la conversation, avec la réponse qui l'a posée : son agent, et depuis quand. */
export type OpenWait = WaitState & { messageId: string; agentId?: string; since: number };

/**
 * Les attentes ouvertes d'une conversation, d'après l'état que le service écrit sur chaque réponse (`waits`) : les plus
 * proches d'abord. Vide quand plus rien n'est attendu (arrivé, date passée, annulé, remplacé).
 */
export function openWaitsOf(messages: readonly Pick<ChatMessage, "id" | "agentId" | "createdAt" | "waits">[]): OpenWait[] {
  return messages
    .flatMap((m) => (m.waits ?? []).filter((w) => w.state === "open").map((w): OpenWait => ({ ...w, messageId: m.id, ...(m.agentId ? { agentId: m.agentId } : {}), since: m.createdAt })))
    .sort((a, b) => a.until - b.until);
}

/** « 1 attente en cours », « 2 attentes en cours ». */
export function waitsCount(n: number): string {
  return `${n} ${n > 1 ? "attentes" : "attente"} en cours`;
}

/** La pastille repliée : « J'attends : la réponse d'Hexa » pour une seule, « 2 attentes en cours » au-delà. */
export function waitsLabel(waits: readonly { what: string }[]): string {
  return waits.length === 1 ? `J'attends : ${waits[0].what}` : waitsCount(waits.length);
}

const startOfDay = (at: number) => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** « depuis aujourd'hui », « depuis hier », « depuis 3 jours » : depuis la réponse qui l'a posée. */
export function waitingSince(since: number, now = Date.now()): string {
  const days = Math.max(0, Math.round((startOfDay(now) - startOfDay(since)) / 86_400_000));
  return days === 0 ? "depuis aujourd'hui" : days === 1 ? "depuis hier" : `depuis ${days} jours`;
}

/**
 * Sous ce qui est attendu, dans la liste dépliée : de qui, jusqu'à quand, depuis quand. « un mail de hexa.com · jusqu'au
 * 26 nov. · depuis 2 jours », ou pour une simple date « le 10 nov. à 09:00 · depuis hier ». `agent` : son nom, dans un
 * groupe, où plusieurs agents peuvent attendre.
 */
export function waitDetail(w: Pick<OpenWait, "from" | "until" | "since">, now = Date.now(), agent?: string): string {
  const day = new Date(w.until).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  const when = w.from ? `un mail de ${w.from.replace(/^@/, "")} · jusqu'au ${day}` : `le ${day} à ${new Date(w.until).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
  return [agent, when, waitingSince(w.since, now)].filter(Boolean).join(" · ");
}
