/**
 * « Fait » et « Plus tard » sur un rappel qui arrive (tickets 31 et 8) : sur son message dans la conversation, dans la
 * vue Rappels, et dans sa notification, où l'iPhone répond en arrière-plan, sans ouvrir l'app (le Mac aussi).
 *
 * - **Un rappel** : une routine avec un message de rappel, ou à heure unique (comme la vue Rappels), jamais une routine
 *   sur événement. Chaque passage arrive comme un message (`reminder`, crons.ts) ; sa notification porte la catégorie
 *   `ORION_REMINDER` (« Fait », « Dans 1 h », « Demain matin », OrionNotifications.swift) et l'id de ce message.
 * - **Fait** : ce passage est fait. Hermes ne sait pas sauter un passage : un rappel qui revient est seulement coché
 *   jusqu'au suivant (`doneAt` sur sa fiche, gardé dans routine_state) ; un rappel unique est déjà passé.
 * - **Plus tard** : le même rappel, une fois, à l'heure choisie (l'appareil la calcule, à son heure). Un rappel unique
 *   pas encore passé est déplacé ; sinon un rappel unique de plus est créé, dans la même conversation, par le même agent.
 * - **Le message** garde ce qu'on en a fait (`reminder.done`, `reminder.later`), écrit par le service seul : la bulle le
 *   dit sur tous les appareils (« Fait », « Je te le rappelle à 15 h 10 »). Depuis la vue Rappels (sans message), c'est
 *   le message du dernier passage qui suit.
 * - **Depuis la notification** (`POST /orion/v1/push/action`, `done`, ou `later` avec `at`) : la référence est l'id du
 *   message, qui ne donne aucun droit seule ; la clé de l'appareil, si. Pas de Face ID : rien ne part de chez
 *   l'utilisateur. Une seule réponse par message (409 ensuite), et rien sur un passage dépassé par un plus récent (410).
 *   La notification est remplacée, sans son, sur l'appareil qui a répondu (par l'app elle-même) et sur les autres qui
 *   l'avaient reçue (push.ts, `notifySettled`).
 */
import { force, messagesOf, parentOf, record, setRoutineDone } from "./db.ts";
import { HttpError } from "./errors.ts";
import { SERVICE_DEVICE } from "./groups.ts";
import { notifySettled, pushAvailable } from "./push.ts";
import { createRoutine, knownRoutine, remirror, routinesAvailable, updateRoutine, zoneOf, type Routine, type Schedule } from "./routines.ts";
import { isTriggerKey } from "./triggers.ts";

/** La catégorie que l'app iOS enregistre au lancement (OrionNotifications.swift) : « Fait », « Dans 1 h », « Demain matin ». */
export const REMINDER_CATEGORY = "ORION_REMINDER";
/** « Plus tard » : au plus dans un an. */
const LATER_MAX_MS = 366 * 86_400_000;

type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps | undefined;

export function startReminders(next: Deps): void {
  deps = next;
}

/** Ce que le message d'un passage dit du rappel (`ChatMessage.reminder` des apps). */
type ReminderNote = { jobId?: string; name?: string; key?: string; outcome?: string; done?: number; later?: { at: number; key: string } };
type Target = { id: string; conversationId: string; data: Record<string, unknown> & { reminder: ReminderNote } };

/** Une routine est un rappel : un message de rappel, ou une heure unique (la vue Rappels), pas une routine sur événement. */
export function isReminderRoutine(key: string, r: Pick<Routine, "reminder" | "schedule">): boolean {
  return !isTriggerKey(key) && (r.reminder !== undefined || r.schedule?.kind === "once");
}

/**
 * Les boutons de la notification d'un passage (crons.ts) : la catégorie et la référence (l'id du message), quand la
 * routine est un rappel et que le serveur sait prévenir. Sinon rien : la notification de toujours.
 */
export function reminderButtons(key: string, messageId: string): { category: string; action: Record<string, unknown> } | undefined {
  if (!pushAvailable() || !routinesAvailable()) return undefined;
  const routine = knownRoutine(key);
  if (!routine || !isReminderRoutine(key, routine)) return undefined;
  return { category: REMINDER_CATEGORY, action: { kind: "reminder", ref: messageId } };
}

// ---------------------------------------------------------------- Le message d'un passage

/** Le message d'un passage de rappel, et sa conversation. Pas une ligne discrète ni un échec. */
async function reminderMessage(id: string): Promise<Target | undefined> {
  const [stored, conversationId] = await Promise.all([record("message", id), parentOf("message", id)]);
  const data = stored?.data as Target["data"] | null | undefined;
  const key = data?.reminder?.key;
  if (!data || !conversationId || !key || data.reminder.outcome || isTriggerKey(key)) return undefined;
  return { id, conversationId, data };
}

/** Le message du dernier passage d'un rappel, s'il est arrivé : la vue Rappels le fait suivre. */
async function currentMessage(key: string, routine: Routine): Promise<Target | undefined> {
  if (!routine.conversationId) return undefined;
  const list = await messagesOf(routine.conversationId);
  for (let i = list.length - 1; i >= 0; i--) {
    const reminder = list[i].data.reminder as ReminderNote | undefined;
    if (reminder?.key !== key || reminder.outcome) continue;
    if (!isCurrent(routine, list[i].data)) return undefined;
    return { id: list[i].id, conversationId: routine.conversationId, data: list[i].data as Target["data"] };
  }
  return undefined;
}

/** Le message parle du dernier passage : aucun n'a eu lieu depuis qu'il est arrivé. */
function isCurrent(routine: Routine | undefined, message: Record<string, unknown>): boolean {
  return !routine?.lastRunAt || (Number(message.createdAt) || 0) >= routine.lastRunAt;
}

/** Écrit sur le message ce qu'on a fait du rappel (l'un remplace l'autre ; rien : de nouveau à faire). */
async function mark(target: Target, next: { done?: number; later?: { at: number; key: string } }): Promise<void> {
  if (!deps) return;
  const rev = await deps.serialize(async () => {
    const latest = (await record("message", target.id))?.data as Target["data"] | null | undefined;
    if (!latest?.reminder) return null;
    const reminder: ReminderNote = { ...latest.reminder };
    delete reminder.done;
    delete reminder.later;
    const data = { ...latest, reminder: { ...reminder, ...next } };
    return force(SERVICE_DEVICE, [{ kind: "message", id: target.id, parent: target.conversationId, data, at: Date.now() }]);
  });
  if (rev !== null) deps.broadcast(rev);
}

// ---------------------------------------------------------------- Fait, Plus tard

/**
 * « Fait » (ou plus, `done` false, depuis la vue) sur le dernier passage d'un rappel, et sur son message (`messageId`,
 * sinon celui du dernier passage). Renvoie la fiche à jour.
 */
export async function reminderDone(key: string, done: boolean, messageId?: string): Promise<(Routine & { key: string }) | null> {
  if (!routinesAvailable()) throw new HttpError(404, "Routines aren't installed on this server.");
  const routine = knownRoutine(key);
  const target = messageId ? await ownMessage(messageId, key) : routine ? await currentMessage(key, routine) : undefined;
  if (!routine && !target) throw new HttpError(404, "This reminder no longer exists.");
  // Depuis son message : déjà fait, rien à refaire ; déjà reporté (depuis un autre appareil), il reviendra.
  if (messageId && done && target?.data.reminder.done) return routine ? { ...routine, key } : null;
  if (messageId && target?.data.reminder.later) throw await settled(target.data.reminder);
  const at = done ? Date.now() : null;
  if (routine) await setRoutineDone(key, at);
  if (target) await mark(target, at ? { done: at } : {});
  if (!routine) return null;
  await remirror().catch((e: unknown) => console.error("Routines:", e));
  const fresh = knownRoutine(key);
  return fresh ? { ...fresh, key } : null;
}

/**
 * « Plus tard » : le rappel revient une fois, à `at` (ms, arrondi à la minute). Comme la vue Rappels : un rappel unique
 * pas encore passé est déplacé, sinon un rappel unique de plus est créé (avec le texte du message, s'il n'a plus de
 * fiche ou que c'était un script). Le message (`messageId`, sinon celui du dernier passage) dit quand il revient.
 */
export async function reminderLater(key: string, at: number, messageId?: string): Promise<{ routine: (Routine & { key: string }) | null; at: number }> {
  if (!routinesAvailable()) throw new HttpError(404, "Routines aren't installed on this server.");
  const now = Date.now();
  if (!Number.isFinite(at) || at < now - 60_000 || at > now + LATER_MAX_MS) throw new HttpError(400, "Choose a time in the future.");
  const when = Math.max(Math.floor(at / 60_000) * 60_000, Math.ceil(now / 60_000) * 60_000 + 60_000);
  const routine = knownRoutine(key);
  // Déplacé seulement s'il n'a pas encore sonné. Depuis son message (`messageId`), il a sonné, même si le miroir (relu
  // chaque minute) le croit encore « prévu » : on en crée un autre, au lieu de déplacer une tâche que Hermes a finie.
  const moving = !messageId && routine?.schedule?.kind === "once" && routine.state === "scheduled" && (routine.nextRunAt ?? 0) > now;
  const target = messageId ? await ownMessage(messageId, key) : routine && !moving ? await currentMessage(key, routine) : undefined;
  if (!routine && !target) throw new HttpError(404, "This reminder no longer exists.");
  // Depuis son message, une seule fois : deux appareils ne le reportent pas deux fois.
  if (messageId && (target?.data.reminder.done || target?.data.reminder.later)) throw await settled(target.data.reminder);
  const schedule = onceAt(when, zoneOf((await record("profile", "me"))?.data));
  let next: (Routine & { key: string }) | null;
  if (routine && moving) next = await updateRoutine(key, { schedule });
  else {
    const text = typeof target?.data.text === "string" ? target.data.text.trim().slice(0, 2000) : "";
    const what = routine?.reminder !== undefined ? { reminder: routine.reminder } : routine?.prompt ? { prompt: routine.prompt } : { reminder: text };
    if (!what.reminder && !what.prompt) throw new HttpError(400, "This reminder can't be repeated from here: ask your agent.");
    const agentId = routine ? (routine.agentId ?? null) : typeof target?.data.agentId === "string" ? target.data.agentId : null;
    next = await createRoutine({
      name: (routine?.name ?? target?.data.reminder.name ?? "Reminder").slice(0, 80),
      ...what,
      schedule,
      conversationId: routine?.conversationId ?? target?.conversationId,
      agentId,
    });
  }
  if (target) await mark(target, { later: { at: when, key: next?.key ?? key } });
  return { routine: next, at: when };
}

/** 409 `settled` : ce qu'on a déjà fait de ce passage (« C'est déjà noté. », « Déjà reporté : je te le rappelle à 15 h 10. »). */
async function settled(note: ReminderNote): Promise<HttpError> {
  if (!note.later) return new HttpError(409, "It's already noted.", "settled");
  const zone = zoneOf((await record("profile", "me"))?.data);
  return new HttpError(409, `Already postponed: ${laterText(note.later.at, zone)}.`, "settled");
}

/** Le message d'un passage de ce rappel. */
async function ownMessage(messageId: string, key: string): Promise<Target> {
  const target = await reminderMessage(messageId);
  if (!target || target.data.reminder.key !== key) throw new HttpError(404, "This reminder no longer exists.");
  return target;
}

/** Une heure unique pour Hermes : l'heure murale dans le fuseau de l'utilisateur (routines.ts y met son décalage), sinon en UTC. */
export function onceAt(at: number, zone: string | null): Schedule {
  if (!zone) return { kind: "once", at: `${new Date(at).toISOString().slice(0, 16)}+00:00` };
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return { kind: "once", at: `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}` };
}

// ---------------------------------------------------------------- Depuis la notification

/** Ce qu'envoie l'iPhone pour un rappel (actions.ts, `validAction`) : `ref`, l'id du message. */
export type ReminderInput = { device: string; ref: string; action: "done" | "later"; at?: number };

const FAILED = "Your answer didn't go through. Open Orion to try again.";

/**
 * Un bouton touché sur la notification d'un rappel. 200 `{ state: "done", text }` (`text` : ce que dit la notification
 * de remplacement, « C'est noté ») ; 409 `settled` : déjà fait ou reporté ; 410 `expired` : il n'existe plus, ou un
 * passage plus récent est arrivé depuis.
 */
export async function reminderAction(input: ReminderInput): Promise<{ state: "done"; text: string }> {
  const target = await reminderMessage(input.ref);
  if (!target) throw new HttpError(410, "This reminder no longer exists.", "expired");
  const note = target.data.reminder;
  if (note.done || note.later) throw await settled(note);
  const zone = zoneOf((await record("profile", "me"))?.data);
  const key = note.key!;
  if (!isCurrent(knownRoutine(key), target.data)) throw new HttpError(410, "This reminder has already come back since.", "expired");
  let text: string;
  try {
    if (input.action === "done") {
      await reminderDone(key, true, input.ref);
      text = "Noted";
    } else {
      text = laterText((await reminderLater(key, input.at ?? NaN, input.ref)).at, zone);
    }
  } catch (e) {
    if (e instanceof HttpError && e.status < 500) throw e;
    console.error("Reminder from a notification:", e instanceof Error ? e.message : e);
    throw new HttpError(502, FAILED, "not_sent");
  }
  const agentId = typeof target.data.agentId === "string" ? target.data.agentId : undefined;
  const agent = agentId ? ((await record("agent", agentId))?.data as { name?: string } | null | undefined) : undefined;
  const conversation = (await record("conversation", target.conversationId))?.data as { kind?: string; title?: string } | null | undefined;
  const subtitle = conversation?.kind === "group" && typeof conversation.title === "string" ? conversation.title : undefined;
  // L'appareil qui a répondu remplace la sienne lui-même : il a le texte, même si le service a redémarré depuis.
  void notifySettled({ id: target.id, conversationId: target.conversationId, title: agent?.name ?? "Orion", subtitle, body: text }, input.device);
  return { state: "done", text };
}

// ---------------------------------------------------------------- Les mots

/** « 8 AM », « 3:10 PM ». */
function hourText(hour: number, minute: number): string {
  return `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, "0")}` : ""} ${hour < 12 ? "AM" : "PM"}`;
}

/** Le jour d'un instant dans un fuseau, pour comparer : « 2026-10-29 ». */
function dayKey(at: number, zone: string | null): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone ?? undefined, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** « à 15 h 10 » (aujourd'hui), « demain à 9 h », « lundi à 9 h », « samedi 14 nov. à 9 h » (comme les apps, shared/schedule.ts). */
function whenText(at: number, zone: string | null, now: number): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: zone ?? undefined, hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(at).map((p) => [p.type, p.value]),
  );
  const time = hourText(Number(parts.hour), Number(parts.minute));
  const days = Math.round((Date.parse(dayKey(at, zone)) - Date.parse(dayKey(now, zone))) / 86_400_000);
  if (days === 0) return `at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: zone ?? undefined, weekday: "long" }).format(at);
  if (days > 1 && days < 7) return `${weekday} at ${time}`;
  const date = new Intl.DateTimeFormat("en-US", { timeZone: zone ?? undefined, weekday: "long", day: "numeric", month: "short" }).format(at);
  return `${date} at ${time}`;
}

/** « Je te le rappelle à 15 h 10 », « Je te le rappelle demain à 9 h ». */
export function laterText(at: number, zone: string | null, now = Date.now()): string {
  return `I'll remind you ${whenText(at, zone, now)}`;
}
