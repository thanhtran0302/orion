/**
 * « Fait » et « Plus tard » sur un rappel (tickets 31 et 8) : ce que la vue Rappels, la bulle d'un rappel qui arrive et
 * la notification du Mac ont en commun. Le service fait le reste (apps/sync/src/reminders.ts) : il coche le passage
 * (`Routine.doneAt`), redit le rappel une fois à l'heure choisie, et écrit sur le message ce qu'on en a fait.
 */
import { whenText } from "./schedule";
import type { ChatMessage, Routine } from "./types";

/**
 * Le début de la consigne d'un rappel simple : l'agent transmet le message tel quel. Le même que `REMINDER` du service
 * (apps/sync/src/routines.ts), qui reconnaît ainsi un rappel ; un agent qui en crée un l'écrit aussi (persona.ts).
 */
export const REMINDER_PROMPT = "Reminder to pass on to the user, as is, without doing anything else or adding anything:";

/** Les choix de « Plus tard », à l'heure de l'appareil. « Ce soir » seulement s'il reste plus d'une heure et demie avant 19 h. */
export function laterChoices(now = new Date()): { label: string; at: Date }[] {
  const evening = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 19, 0);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0);
  return [
    { label: "In 15 min", at: new Date(now.getTime() + 15 * 60_000) },
    { label: "In 1 hour", at: new Date(now.getTime() + 60 * 60_000) },
    ...(evening.getTime() - now.getTime() > 90 * 60_000 ? [{ label: "This evening", at: evening }] : []),
    { label: "Tomorrow morning", at: tomorrow },
  ];
}

/** L'heure d'un rappel unique (`{ kind: "once", at }`), à l'heure de l'appareil : `2026-11-14T09:00`. */
export function onceAt(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * « Me le rappeler » sur une chose d'une liste (ticket 28) : son échéance (`2026-11-14`, à 9 h, ou `2026-11-14T18:30`),
 * si elle est encore à venir ; sinon null, et seuls les choix de « Plus tard » restent.
 */
export function dueReminderAt(due: string | undefined, now = new Date()): Date | null {
  const m = due ? /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(due) : null;
  if (!m) return null;
  const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), m[4] ? Number(m[4]) : 9, m[5] ? Number(m[5]) : 0);
  return at.getTime() - now.getTime() > 60_000 ? at : null;
}

/** Une routine est un rappel : un message de rappel, ou une heure unique ; jamais une routine sur événement. */
export function isReminderRoutine(r: Pick<Routine, "key" | "reminder" | "schedule">): boolean {
  return !r.key.startsWith("@trigger:") && (r.reminder !== undefined || r.schedule?.kind === "once");
}

/**
 * Ce que montre la bulle d'un rappel qui arrive :
 * - `done` : « Fait » (touché sur ce passage, ou coché dans la vue Rappels tant qu'aucun autre passage n'est venu) ;
 * - `later` : « Je te le rappelle à 15 h 10 » ;
 * - `open` : les boutons « Fait » et « Plus tard » (le dernier passage d'un rappel, sur un serveur qui sait les faire) ;
 * - `none` : rien de plus (une tâche qui n'est pas un rappel, un passage dépassé par un plus récent, un serveur d'avant).
 */
export type ReminderState = { kind: "none" } | { kind: "open" } | { kind: "done" } | { kind: "later"; at: number };

export function reminderState(message: Pick<ChatMessage, "reminder" | "createdAt" | "status">, routine: Routine | undefined, available: boolean): ReminderState {
  const note = message.reminder;
  if (!note?.key || note.outcome || message.status === "running" || note.key.startsWith("@trigger:")) return { kind: "none" };
  if (note.done) return { kind: "done" };
  if (note.later) return { kind: "later", at: note.later.at };
  if (!routine || !isReminderRoutine(routine)) return { kind: "none" };
  // Un passage plus récent est arrivé depuis : celui-ci n'a plus de boutons.
  if (routine.lastRunAt && routine.lastRunAt > message.createdAt) return { kind: "none" };
  if (routine.doneAt && routine.doneAt >= message.createdAt) return { kind: "done" };
  return available ? { kind: "open" } : { kind: "none" };
}

/** « Je te le rappelle à 15 h 10 », « Je te le rappelle demain à 9 h » ; une fois l'heure passée, « Reporté à 15 h 10 ». */
export function laterLine(at: number, zone: string | null, now = Date.now()): string {
  const when = whenText(at, zone, now).replace(/^today /, "");
  return at > now ? `I'll remind you ${when}` : `Postponed to ${when.replace(/^at /, "")}`;
}
