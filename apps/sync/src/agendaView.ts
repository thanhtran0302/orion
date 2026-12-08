/**
 * La vraie semaine de Google Agenda dans la vue Agenda (ticket 30, fonction « agenda-week ») : autour des créneaux que
 * l'agent propose, l'app montre les rendez-vous déjà pris, lus par le service sans l'agent (agenda.ts), comme le brief.
 *
 *   GET /orion/v1/agenda/week?from=AAAA-MM-JJ&to=AAAA-MM-JJ  (14 jours au plus) → { events, zone, calendars, trouble }
 *
 * - Les heures comme l'agent les écrit dans ses blocs (`2026-11-10T14:00`), à l'heure de l'utilisateur (le fuseau de sa
 *   fiche « me »), sans fuseau ; une journée entière (`2026-11-10`) sur chaque jour qu'elle couvre.
 * - Ce qui sort : le titre, l'heure, le lieu, les autres invités en une ligne (« Martin et 2 autres »), le compte. Ni le
 *   texte de l'invitation, ni les adresses des invités, ni les liens de visio.
 * - La clé d'un appareil seulement, comme la vue Mail (mailDirect.ts) ; rien au journal : l'utilisateur lit son agenda.
 * - Une lecture par agenda connecté ; la même période relue dans les 2 minutes vient de la mémoire.
 */
import { meetingsBetween, type Meeting } from "./agenda.ts";
import { shiftDay, wallClock, wallTime } from "./brief.ts";
import { record } from "./db.ts";
import { HttpError } from "./errors.ts";
import { connectedAccounts, mailAvailable } from "./mail.ts";
import { offsetAt, zoneOf } from "./routines.ts";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 14;
const KEEP_MS = 2 * 60_000;
const THOUGHT = "Orion Sync : la vue Agenda d'Orion montre les rendez-vous déjà pris autour des créneaux proposés.";

export type WeekEvent = { start: string; end?: string; title: string; where?: string; people?: string; allDay: boolean; account: string };
export type Week = { events: WeekEvent[]; zone: string; calendars: number; trouble: string[] };

export function agendaWeekAvailable(): boolean {
  return mailAvailable();
}

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** Les rendez-vous, aux heures de l'utilisateur, entre deux jours compris ; le même dans deux agendas une seule fois. */
export function weekEvents(meetings: Meeting[], from: string, to: string, zone: string): WeekEvent[] {
  const out: WeekEvent[] = [];
  const seen = new Set<string>();
  const push = (e: WeekEvent) => {
    const key = `${e.start}|${e.end ?? ""}|${e.title.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(e);
  };
  for (const m of [...meetings].sort((a, b) => a.start - b.start)) {
    const base = { title: m.title, ...(m.where ? { where: m.where } : {}), ...(m.people ? { people: m.people } : {}), account: m.account };
    if (m.allDay) {
      const last = wallClock(Math.max(m.start, m.end - 1), zone).day;
      let day = wallClock(m.start, zone).day;
      for (let i = 0; day <= last && i < 60; i++, day = shiftDay(day, 1)) if (day >= from && day <= to) push({ start: day, allDay: true, ...base });
      continue;
    }
    const a = wallClock(m.start, zone);
    if (a.day < from || a.day > to) continue;
    const b = wallClock(m.end, zone);
    // Un rendez-vous qui finit le lendemain s'arrête à minuit dans la vue.
    push({ start: `${a.day}T${hhmm(a.minutes)}`, end: b.day === a.day ? `${b.day}T${hhmm(b.minutes)}` : `${a.day}T23:59`, allDay: false, ...base });
  }
  return out;
}

const kept = new Map<string, { week: Week; at: number }>();

/** `GET /agenda/week` : les rendez-vous de tous les agendas Google connectés, du jour `from` au jour `to` compris. */
export async function agendaWeek(from: unknown, to: unknown): Promise<Week> {
  if (typeof from !== "string" || typeof to !== "string" || !DAY.test(from) || !DAY.test(to) || to < from) throw new HttpError(400, "Choisis des jours dans l'ordre.");
  if (shiftDay(from, MAX_DAYS - 1) < to) throw new HttpError(400, `${MAX_DAYS} jours au plus.`);
  const now = Date.now();
  const key = `${from}|${to}`;
  const known = kept.get(key);
  if (known && now - known.at < KEEP_MS) return known.week;
  const me = (await record("profile", "me"))?.data;
  const zone = zoneOf(me) ?? "Europe/Paris";
  let accounts: Awaited<ReturnType<typeof connectedAccounts>>;
  try {
    accounts = (await connectedAccounts()).filter((a) => a.toolkit === "googlecalendar");
  } catch (e) {
    console.error("Vue Agenda :", (e as Error).message);
    throw new HttpError(502, "Les applications ne répondent pas pour le moment. Réessaie dans un instant.", "apps");
  }
  const offsetOf = (d: string) => offsetAt(`${d}T00:00`, zone);
  const meetings: Meeting[] = [];
  const trouble = accounts.filter((a) => a.status !== "active").map((a) => a.name);
  for (const account of accounts.filter((a) => a.status === "active")) {
    try {
      meetings.push(...(await meetingsBetween(account.name, wallTime(from, "00:00", zone), wallTime(shiftDay(to, 1), "00:00", zone), zone, offsetOf, 250, THOUGHT)));
    } catch (e) {
      console.error("Vue Agenda :", (e as Error).message);
      trouble.push(account.name);
    }
  }
  const week: Week = { events: weekEvents(meetings, from, to, zone), zone, calendars: accounts.length, trouble };
  for (const [k, v] of kept) if (now - v.at > KEEP_MS) kept.delete(k);
  // Un agenda qui n'a pas répondu : la prochaine fois, on le relit.
  if (trouble.length === accounts.filter((a) => a.status !== "active").length) kept.set(key, { week, at: now });
  return week;
}
