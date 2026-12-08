/**
 * Les rendez-vous du brief du matin (ticket 10) : la préparation d'un rendez-vous proche, en quelques lignes, et le rappel
 * 10 minutes avant. Sans IA et sans rien lire de plus : tout vient de ce que le brief a déjà (agenda.ts : le rendez-vous,
 * ses invités et leurs réponses, sa visio, le texte de l'invitation ; brief.ts : les mails importants retenus).
 *
 * - **La préparation** (`prep`, repliée dans « Ta journée ») : pour un rendez-vous qui commence dans moins de 4 heures
 *   (`PREP_LEAD_MS`), jusqu'à sa fin. Avec qui, qui ne viendra pas, ce que dit l'invitation, les derniers mails importants
 *   de ces invités. Rien à dire : pas de préparation. Du texte simple, que l'app ne passe jamais par Markdown.
 * - **Le rappel** : 10 minutes avant (`REMINDER_LEAD_MS`), « Dans 10 min : Appel avec Martin Dupont ». Sur l'iPhone par
 *   APNs (push.ts ; le toucher ouvre la page Aujourd'hui), sur le Mac par la fiche (`remindedAt`, que l'app remarque en la
 *   recevant). Une seule fois par rendez-vous et par heure de début (table `meeting_reminders`), même après un
 *   redémarrage. Juste avant, l'agenda est relu s'il date de plus de 5 minutes (`RECHECK_MS`) : un rendez-vous annulé ne
 *   sonne pas, un rendez-vous déplacé sonne à sa nouvelle heure. Les journées entières, jamais.
 * - Seulement quand le brief est allumé : c'est son pas de chaque minute (brief.ts) qui appelle `remindMeetings`.
 */
import { createHash } from "node:crypto";
import type { Guest, Meeting } from "./agenda.ts";
import { hour, shiftDay, wallClock, type BriefMail } from "./brief.ts";
import { claimMeetingReminder, meetingReminders } from "./db.ts";
import { notify } from "./push.ts";

/** Un rendez-vous a sa préparation 4 heures avant. */
export const PREP_LEAD_MS = 4 * 3600_000;
/** Le rappel part 10 minutes avant. */
export const REMINDER_LEAD_MS = 10 * 60_000;
/** L'agenda est lu jusqu'à minuit, et au moins 6 heures devant : un rendez-vous juste après minuit a aussi son rappel. */
export const LOOKAHEAD_MS = 6 * 3600_000;
/** Avant un rappel, l'agenda est relu s'il date de plus de 5 minutes (`BRIEF_RECHECK_MS` pour les tests). */
export const RECHECK_MS = Number(process.env.BRIEF_RECHECK_MS ?? 5 * 60_000);
/** Les rappels notés s'effacent au bout de 2 jours : leurs rendez-vous sont passés. */
const REMINDERS_KEPT_MS = 2 * 86_400_000;
const NAMES_SHOWN = 4;
const MAILS_SHOWN = 2;

/** Un rendez-vous de la fiche `brief` : sans le compte, les invités ni l'invitation ; avec sa préparation et son rappel. */
export type BriefMeeting = Omit<Meeting, "account" | "guests" | "notes"> & {
  /** « Pour préparer » : quelques lignes de texte simple, pour un rendez-vous dans moins de 4 heures. */
  prep?: string[];
  /** Le rappel est parti (ms) : l'app du Mac prévient à son tour. */
  remindedAt?: number;
};

// ---------------------------------------------------------------- La préparation

/** « Martin Dupont, Léa Petit et Paul Durand », ou « … et 3 autres » au-delà de 4 noms. */
function names(guests: Guest[]): string {
  const shown = guests.slice(0, NAMES_SHOWN).map((g) => g.name);
  const rest = guests.length - shown.length;
  if (rest > 0) return `${shown.join(", ")} et ${rest} autre${rest > 1 ? "s" : ""}`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} et ${shown.at(-1)}` : (shown[0] ?? "");
}

/** « aujourd'hui à 9 h », « hier », « le 3 nov. » : quand un mail est arrivé, à l'heure de l'utilisateur. */
function arrived(at: number, now: number, zone: string): string {
  const day = wallClock(at, zone).day;
  const today = wallClock(now, zone).day;
  if (day === today) return `aujourd'hui à\u00a0${hour(at, zone)}`;
  if (day === shiftDay(today, -1)) return "hier";
  return `le ${new Intl.DateTimeFormat("fr-FR", { timeZone: zone, day: "numeric", month: "short" }).format(at)}`;
}

/** Les lignes « Pour préparer » d'un rendez-vous, ou undefined quand il n'y a rien à dire. */
export function prepOf(m: Meeting, mail: BriefMail[], now: number, zone: string): string[] | undefined {
  const guests = m.guests ?? [];
  const lines: string[] = [];
  const coming = guests.filter((g) => g.response !== "declined");
  const declined = guests.filter((g) => g.response === "declined");
  // La ligne du rendez-vous ne nomme que le premier (« Martin Dupont et 2 autres ») : ici, tout le monde.
  if (coming.length > 1) lines.push(`Avec ${names(coming)}.`);
  if (declined.length) lines.push(`${names(declined)} ${declined.length > 1 ? "ne viendront pas" : "ne viendra pas"}.`);
  if (m.notes) lines.push(`Dans l'invitation : ${m.notes}`);
  const emails = new Set(guests.flatMap((g) => (g.email ? [g.email] : [])));
  const theirs = mail.filter((x) => emails.has(x.address)).sort((a, b) => b.at - a.at);
  for (const x of theirs.slice(0, MAILS_SHOWN)) lines.push(`${x.from} t'a écrit ${arrived(x.at, now, zone)} : « ${x.subject} ». ${x.why}`);
  return lines.length ? lines : undefined;
}

/** Ce que la fiche garde d'un rendez-vous : sa préparation quand il approche, son rappel quand il est parti. */
export function meetingsShown(meetings: Meeting[], mail: BriefMail[], reminded: ReadonlyMap<string, number>, now: number, zone: string): BriefMeeting[] {
  return meetings.map((m) => {
    const { account: _account, guests: _guests, notes: _notes, ...shown } = m;
    const prep = !m.allDay && m.start - now <= PREP_LEAD_MS && m.end > now ? prepOf(m, mail, now, zone) : undefined;
    const remindedAt = reminded.get(reminderKey(m));
    return { ...shown, ...(prep ? { prep } : {}), ...(remindedAt !== undefined ? { remindedAt } : {}) };
  });
}

/** Les rendez-vous de la fiche du jour (brief.ts, `compose`), avec les rappels déjà partis. */
export async function briefMeetings(meetings: Meeting[], mail: BriefMail[], now: number, zone: string): Promise<BriefMeeting[]> {
  const near = meetings.some((m) => !m.allDay && m.start - now <= REMINDER_LEAD_MS);
  return meetingsShown(meetings, mail, near ? await meetingReminders(now - REMINDERS_KEPT_MS) : new Map(), now, zone);
}

// ---------------------------------------------------------------- Le rappel

/**
 * Un rendez-vous à une heure : l'identifiant de Google (le même dans deux agendas invités au même rendez-vous), puis
 * l'heure de début. Déplacé, il a une autre clé, et son rappel à sa nouvelle heure.
 */
export function reminderKey(m: Pick<Meeting, "id" | "start">): string {
  return `${m.id.replace(/^ev:.*:/, "")}@${m.start}`;
}

/** Les rendez-vous qui commencent dans 10 minutes ou moins, et dont le rappel n'est pas encore parti. */
export function remindersDue(meetings: Meeting[], sent: { has(key: string): boolean }, now: number): Meeting[] {
  const seen = new Set<string>();
  return meetings.filter((m) => {
    const key = reminderKey(m);
    if (m.allDay || m.start <= now || m.start - now > REMINDER_LEAD_MS || sent.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** « Dans 10 min : Appel avec Martin Dupont », avec les minutes qui restent vraiment (une relecture a pu prendre du temps). */
export function reminderTitle(m: Pick<Meeting, "start" | "title">, now: number): string {
  const minutes = Math.min(REMINDER_LEAD_MS / 60_000, Math.max(1, Math.round((m.start - now) / 60_000)));
  return `Dans ${minutes}\u00a0min : ${m.title}`;
}

/** « 9 h 30 – 10 h · 12 rue des Lilas », ou « · en visio ». Jamais les invités : l'écran verrouillé les montrerait. */
export function reminderBody(m: Pick<Meeting, "start" | "end" | "where" | "join">, zone: string): string {
  return [`${hour(m.start, zone)} – ${hour(m.end, zone)}`, m.where ?? (m.join ? "en visio" : "")].filter(Boolean).join(" · ");
}

let lastReread = 0;

/**
 * Le pas de chaque minute du brief allumé (brief.ts) : prévient des rendez-vous qui commencent dans 10 minutes. `read`
 * rend les rendez-vous lus et la date de la lecture ; `reread` relit l'agenda. True si un rappel est parti : la fiche doit
 * le dire (`remindedAt`), pour que le Mac prévienne aussi.
 */
export async function remindMeetings(read: () => Promise<{ meetings: Meeting[]; checkedAt: number | null }>, reread: () => Promise<void>, now: number, zone: string): Promise<boolean> {
  let { meetings, checkedAt } = await read();
  // Rien dans les 10 minutes : pas même une requête à la base.
  if (!remindersDue(meetings, new Set(), now).length) return false;
  const sent = await meetingReminders(now - REMINDERS_KEPT_MS);
  if (!remindersDue(meetings, sent, now).length) return false;
  if (now - (checkedAt ?? 0) > RECHECK_MS && now - lastReread > RECHECK_MS) {
    lastReread = now;
    await reread().catch((e: unknown) => console.error("Brief : relecture de l'agenda ratée :", (e as Error).message));
    ({ meetings } = await read());
  }
  let reminded = false;
  for (const m of remindersDue(meetings, sent, now)) {
    const key = reminderKey(m);
    if (!(await claimMeetingReminder(key, now, now - REMINDERS_KEPT_MS))) continue;
    reminded = true;
    const id = createHash("sha256").update(key).digest("hex").slice(0, 24);
    void notify({ id: `rdv:${id}`, open: "brief", title: reminderTitle(m, now), body: reminderBody(m, zone) });
  }
  return reminded;
}
