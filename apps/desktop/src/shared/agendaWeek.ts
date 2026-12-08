/**
 * La vraie semaine de Google Agenda dans la vue Agenda (ticket 30, fonction « agenda-week » d'Orion Sync,
 * apps/sync/src/agendaView.ts) : les rendez-vous déjà pris, relus ici, mêlés à ceux que l'agent a mis dans son bloc, et
 * ce qui gêne un créneau proposé. Les heures sont celles de l'utilisateur, écrites comme l'agent les écrit
 * (`2026-11-10T14:00`, ou `2026-11-10` pour une journée entière).
 */

export type WeekEvent = { start: string; end?: string; title: string; where?: string; people?: string; allDay: boolean; account: string };
export type AgendaWeek = { events: WeekEvent[]; calendars: number; trouble: string[] };
/** Le résultat d'une lecture : la semaine, ou pourquoi pas (la vue reste alors celle de l'agent). */
export type AgendaWeekResult = { ok: true; value: AgendaWeek } | { ok: false; error: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const WHEN = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown, max = 200): string => (typeof v === "string" ? v.slice(0, max) : "");

/** `GET /orion/v1/agenda/week`, relu. */
export function agendaWeekOf(raw: unknown): AgendaWeek {
  const data = obj(raw);
  const events = (Array.isArray(data.events) ? data.events : []).slice(0, 400).flatMap((x): WeekEvent[] => {
    const e = obj(x);
    const start = str(e.start, 16);
    const end = str(e.end, 16);
    if (!WHEN.test(start)) return [];
    return [{
      start,
      ...(WHEN.test(end) ? { end } : {}),
      title: str(e.title, 160) || "Sans titre",
      ...(str(e.where) ? { where: str(e.where) } : {}),
      ...(str(e.people, 120) ? { people: str(e.people, 120) } : {}),
      allDay: e.allDay === true || DAY.test(start),
      account: str(e.account, 120),
    }];
  });
  return { events, calendars: typeof data.calendars === "number" ? data.calendars : 0, trouble: (Array.isArray(data.trouble) ? data.trouble : []).map((t) => str(t, 120)).filter(Boolean) };
}

/** Les jours d'une vue : du premier au dernier, 14 au plus (la route n'en lit pas plus). */
export function weekRange(days: string[]): { from: string; to: string } | null {
  const sorted = days.filter((d) => DAY.test(d)).sort();
  if (!sorted.length) return null;
  return { from: sorted[0], to: sorted.slice(0, 14).at(-1)! };
}

const minutesOf = (iso: string): number | null => {
  const m = /T(\d{2}):(\d{2})/.exec(iso);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Les rendez-vous de l'agenda que le bloc de l'agent ne montre pas déjà (même heure de début et même titre, ou même heure de début et de fin). */
export function realOnly(agent: { start: string; end?: string; title: string }[], real: WeekEvent[]): WeekEvent[] {
  return real.filter((r) => !agent.some((a) => a.start.slice(0, 16) === r.start && (sameTitle(a.title, r.title) || (!!a.end && a.end.slice(0, 16) === r.end))));
}

/**
 * La fin d'un créneau en minutes depuis le début de son jour : après minuit, elle dépasse 1 440 (22 h – 0 h finit à
 * 1 440, pas à 0, sans quoi le créneau ne chevauchait rien). Sans fin lisible : une heure après le début.
 */
export function endMinutes(start: string, end: string | undefined): number | null {
  const from = minutesOf(start);
  if (from === null) return null;
  const to = end ? minutesOf(end) : null;
  if (!end || to === null) return from + 60;
  const days = Math.round((Date.parse(end.slice(0, 10)) - Date.parse(start.slice(0, 10))) / 86_400_000);
  return to + (days > 0 ? days * 1440 : 0);
}

/** Le premier rendez-vous déjà pris qui chevauche ce créneau (même jour, heures qui se croisent) ; une journée entière ne gêne pas. */
export function clashOf(slot: { start: string; end?: string; allDay?: boolean }, real: WeekEvent[]): WeekEvent | undefined {
  const from = minutesOf(slot.start);
  if (slot.allDay || from === null) return undefined;
  const to = endMinutes(slot.start, slot.end) ?? from + 60;
  return real.find((r) => {
    if (r.allDay || r.start.slice(0, 10) !== slot.start.slice(0, 10)) return false;
    const a = minutesOf(r.start)!;
    const b = endMinutes(r.start, r.end) ?? a + 60;
    return a < to && b > from;
  });
}
