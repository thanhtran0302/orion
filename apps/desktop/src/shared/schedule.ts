/**
 * Les horaires des routines, en mots (« Chaque lundi à 8 h », « Du lundi au vendredi à 9 h 30 », « Toutes les
 * 2 heures », « Demain à 9 h ») : jamais d'expression cron à l'écran. Et l'aller-retour avec l'éditeur « Quand » de la
 * page Routines (une fois, chaque jour, certains jours, toutes les…). Les heures se lisent dans le fuseau de la routine
 * (celui de l'utilisateur, que le service a mis dans Hermes).
 */
import { Cron } from "croner";
import type { RoutineMailCondition, RoutineMessageCondition, RoutineSchedule, RoutineTrigger } from "./types";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];
/** L'ordre de la semaine en France : lundi d'abord. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** « 8 h », « 8 h 30 ». */
export function hourText(hour: number, minute: number): string {
  const h = hour % 12 || 12;
  const half = hour < 12 ? "AM" : "PM";
  return minute ? `${h}:${String(minute).padStart(2, "0")} ${half}` : `${h} ${half}`;
}

function list(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** Les jours d'une expression cron (0 = dimanche), ou null s'ils ne sont pas une simple liste. */
function daysOf(field: string): number[] | null {
  if (field === "*") return [0, 1, 2, 3, 4, 5, 6];
  const days = new Set<number>();
  for (const part of field.split(",")) {
    const range = /^(\d)(?:-(\d))?$/.exec(part);
    if (!range) return null;
    const [from, to] = [Number(range[1]) % 7, Number(range[2] ?? range[1]) % 7];
    if (to < from && range[2] !== "7") return null;
    for (let d = from; d <= (range[2] === "7" ? 6 : to); d++) days.add(d);
    if (range[2] === "7") days.add(0);
  }
  return [...days].sort((a, b) => a - b);
}

function daysText(days: number[]): string {
  const key = days.join(",");
  if (key === "0,1,2,3,4,5,6") return "Every day";
  if (key === "1,2,3,4,5") return "Monday to Friday";
  if (key === "0,6") return "On weekends";
  if (days.length === 1) return `Every ${DAYS[days[0]]}`;
  return `On ${list(WEEK.filter((d) => days.includes(d)).map((d) => DAYS[d]))}`;
}

/** L'horaire en mots, ou « Selon le réglage de ton agent » quand il ne se dit pas simplement. */
export function scheduleText(schedule: RoutineSchedule | null, zone: string | null, now = Date.now()): string {
  if (!schedule) return "As set by your agent";
  if (schedule.kind === "once") return capitalize(whenText(Date.parse(schedule.at), zone, now));
  if (schedule.kind === "interval") return intervalText(schedule.minutes);
  const fields = schedule.expr.trim().split(/\s+/);
  if (fields.length !== 5) return "As set by your agent";
  const [min, hour, dom, month, dow] = fields;
  if (month !== "*") return "As set by your agent";
  // Toutes les N minutes, toutes les N heures.
  const everyMin = /^\*\/(\d+)$/.exec(min);
  if (everyMin && hour === "*" && dom === "*" && dow === "*") return intervalText(Number(everyMin[1]));
  const everyHour = /^\*\/(\d+)$/.exec(hour);
  if (/^\d+$/.test(min) && (everyHour || hour === "*") && dom === "*" && dow === "*") return intervalText(60 * Number(everyHour?.[1] ?? 1));
  if (!/^\d+$/.test(min) || !/^\d+(,\d+)*$/.test(hour)) return "As set by your agent";
  const times = list(hour.split(",").map((h) => hourText(Number(h), Number(min))));
  if (/^\d+$/.test(dom) && dow === "*") return `On the ${ordinal(Number(dom))} of every month at ${times}`;
  if (dom !== "*") return "As set by your agent";
  const days = daysOf(dow);
  return days ? `${daysText(days)} at ${times}` : "As set by your agent";
}

function intervalText(minutes: number): string {
  if (minutes === 1440) return "Every day";
  if (minutes % 60 === 0) return minutes === 60 ? "Every hour" : `Every ${minutes / 60} hours`;
  return `Every ${minutes} min`;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

/** Le jour d'un instant dans un fuseau, pour comparer : « 2026-10-29 ». */
function dayKey(at: number, zone: string | null): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone ?? undefined, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** « aujourd'hui à 8 h », « demain à 9 h 30 », « lundi à 8 h » (dans la semaine), « samedi 1 nov. à 9 h ». */
export function whenText(at: number, zone: string | null, now = Date.now()): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: zone ?? undefined, hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(at).map((p) => [p.type, p.value]),
  );
  const time = hourText(Number(parts.hour), Number(parts.minute));
  const days = Math.round((Date.parse(dayKey(at, zone)) - Date.parse(dayKey(now, zone))) / 86_400_000);
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `tomorrow at ${time}`;
  if (days === -1) return `yesterday at ${time}`;
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: zone ?? undefined, weekday: "long" }).format(at);
  if (days > 1 && days < 7) return `${weekday} at ${time}`;
  const date = new Intl.DateTimeFormat("en-US", { timeZone: zone ?? undefined, weekday: "long", day: "numeric", month: "short" }).format(at);
  return `${date} at ${time}`;
}

// ---------------------------------------------------------------- L'éditeur « Quand »

/** Ce que l'éditeur sait montrer. `time` : « 08:30 » ; `date` : « 2026-11-01 » ; `days` : 0 = dimanche. */
export type Editable =
  | { mode: "once"; date: string; time: string }
  | { mode: "daily"; time: string }
  | { mode: "days"; days: number[]; time: string }
  | { mode: "interval"; every: number; unit: "minutes" | "hours" };

const pad = (n: number) => String(n).padStart(2, "0");

/** L'horaire dans l'éditeur, ou null s'il ne sait pas le montrer (« Réglage de ton agent »). */
export function toEditable(schedule: RoutineSchedule | null, zone: string | null): Editable | null {
  if (!schedule) return null;
  if (schedule.kind === "interval") {
    return schedule.minutes % 60 === 0 ? { mode: "interval", every: schedule.minutes / 60, unit: "hours" } : { mode: "interval", every: schedule.minutes, unit: "minutes" };
  }
  if (schedule.kind === "once") {
    const at = Date.parse(schedule.at);
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", { timeZone: zone ?? undefined, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
        .formatToParts(at)
        .map((p) => [p.type, p.value]),
    );
    return { mode: "once", date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
  }
  const [min, hour, dom, month, dow] = schedule.expr.trim().split(/\s+/);
  if (!/^\d+$/.test(min ?? "") || !/^\d+$/.test(hour ?? "") || dom !== "*" || month !== "*") return null;
  const time = `${pad(Number(hour))}:${pad(Number(min))}`;
  const days = daysOf(dow ?? "");
  if (!days) return null;
  return days.length === 7 ? { mode: "daily", time } : { mode: "days", days, time };
}

/** L'horaire que l'éditeur décrit, pour le service. Une date et une heure se lisent dans le fuseau de l'utilisateur. */
export function fromEditable(e: Editable): RoutineSchedule {
  if (e.mode === "interval") return { kind: "interval", minutes: Math.max(5, Math.round(e.every * (e.unit === "hours" ? 60 : 1))) };
  if (e.mode === "once") return { kind: "once", at: `${e.date}T${e.time}` };
  const [hour, minute] = e.time.split(":").map(Number);
  const days = e.mode === "daily" || e.days.length === 7 ? "*" : [...e.days].sort((a, b) => a - b).join(",");
  return { kind: "cron", expr: `${minute} ${hour} * * ${days}` };
}

/** Une phrase pour l'éditeur, pendant qu'on le règle. */
export function editableText(e: Editable, zone: string | null, now = Date.now()): string {
  if (e.mode === "once") return capitalize(`on ${e.date.slice(5, 7)}/${e.date.slice(8, 10)}/${e.date.slice(0, 4)} at ${hourText(Number(e.time.slice(0, 2)), Number(e.time.slice(3)))}`);
  return scheduleText(fromEditable(e), zone, now);
}

// ---------------------------------------------------------------- Le calendrier de la semaine

/** Les passages d'un horaire entre deux instants (au plus `max`), pour le calendrier. */
export function runsBetween(schedule: RoutineSchedule | null, zone: string | null, from: number, to: number, next: number | null, max = 200): number[] {
  if (!schedule) return next && next >= from && next < to ? [next] : [];
  if (schedule.kind === "once") {
    const at = Date.parse(schedule.at);
    return at >= from && at < to ? [at] : [];
  }
  if (schedule.kind === "interval") {
    if (!next) return [];
    const step = schedule.minutes * 60_000;
    let at = next - Math.ceil((next - from) / step) * step;
    const out: number[] = [];
    for (; at < to && out.length < max; at += step) if (at >= from) out.push(at);
    return out;
  }
  try {
    const cron = new Cron(schedule.expr, { timezone: zone ?? undefined, paused: true });
    const out: number[] = [];
    let at = cron.nextRun(new Date(from - 1));
    while (at && at.getTime() < to && out.length < max) {
      out.push(at.getTime());
      at = cron.nextRun(at);
    }
    return out;
  } catch {
    return next && next >= from && next < to ? [next] : [];
  }
}

// ---------------------------------------------------------------- Les routines sur événement (ticket 49)

/**
 * « Quand » d'une routine sur événement, comme le service l'écrit (apps/sync/src/triggers.ts, `triggerText`) :
 * « Quand un mail de edf.fr arrive · boîte Perso », « Quand Karim t'écrit sur iMessage », « Quand un service l'appelle ».
 */
export function triggerText(trigger: Pick<RoutineTrigger, "kind"> & { mail?: Partial<RoutineMailCondition>; message?: Partial<RoutineMessageCondition>; hook?: { label?: string } }): string {
  if (trigger.kind === "mail") {
    const c = trigger.mail ?? {};
    const what = c.from
      ? `When an email from ${c.from} arrives`
      : c.subject?.length
        ? `When an email about “${c.subject.join(", ")}” arrives`
        : c.words?.length
          ? `When an email mentioning “${c.words.join(", ")}” arrives`
          : "When an email arrives";
    return c.account ? `${what} · mailbox ${c.account}` : what;
  }
  if (trigger.kind === "message") {
    const c = trigger.message ?? {};
    const words = c.words?.length ? ` (“${c.words.join(", ")}”)` : "";
    return c.from ? `When ${c.from.name} messages you on iMessage${words}` : `When a message arrives${words}`;
  }
  if (trigger.kind === "hook") return trigger.hook?.label ? `When “${trigger.hook.label}” calls it` : "When a service calls it";
  return "When something happens in an app";
}

/** La deuxième ligne de la carte et de la page : « Quand … · sur ton Mac », « Quand un service l'appelle · son adresse est dans sa fiche ». */
export function triggerLine(trigger: RoutineTrigger): string {
  const text = trigger.text || triggerText(trigger);
  if (trigger.kind === "message") return `${text} · on your Mac`;
  if (trigger.kind === "hook") return `${text} · its address is in its form`;
  return text;
}
