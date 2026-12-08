/**
 * Les routines (ticket 9) : les tâches planifiées de Hermes, que les apps montrent et gèrent (page Routines, carte
 * « Programmé » sous la réponse qui en crée une).
 *
 * - **Le miroir** : toutes les minutes, le service lit les tâches de tous les profils par le tableau de bord de Hermes
 *   (`GET /api/cron/jobs`) et en tient une fiche `routine` par tâche, écrite par lui seul et synchronisée vers les
 *   appareils (comme `document`), réécrite seulement quand elle change. Clé : `<profil>:<tâche>` (`default` pour
 *   l'agent par défaut). Le profil réservé `orion-veille` n'y figure jamais.
 * - **Les actions des apps** (`server.ts`) : créer, modifier (nom, consigne ou message de rappel, horaire, conversation
 *   où le résultat arrive), mettre en pause, reprendre, lancer maintenant, supprimer, et annuler ce qu'un agent vient de
 *   faire (tant que la routine n'a pas changé depuis). Après chaque action, la fiche est réécrite tout de suite.
 * - **Les passages manqués** : une routine active dont le prochain passage a plus de 15 minutes de retard (Hermes était
 *   arrêté) écrit une ligne dans sa conversation, une seule par série, sans notification.
 * - **Le fuseau** : Hermes lit les heures dans le fuseau de sa configuration (`timezone`), sinon dans celui du serveur
 *   (souvent UTC). Le service y met celui de l'utilisateur (`timeZone` de sa fiche « me ») : « à 8 h » veut dire 8 h
 *   chez lui, et changer de fuseau garde la même heure murale.
 * - **Les routines sur événement** (ticket 49, triggers.ts) : tenues par le service, pas par Hermes. Leurs fiches ont
 *   la clé `@trigger:<id>` (un profil ne commence jamais par « @ ») et passent par le même miroir ; chaque action
 *   ci-dessous sait les deux sortes. Passer d'« À heure fixe » à « Quand quelque chose arrive » (ou l'inverse) recrée
 *   la routine de l'autre sorte, avec les mêmes nom, consigne et conversation : la clé change.
 * Rien de technique ne s'affiche : ni horaire en expression cron, ni nom de profil, ni erreur de Hermes (elle reste dans
 * le journal du service).
 */
import { createHash } from "node:crypto";
import { Cron } from "croner";
import { devicesAvailable } from "./auth.ts";
import { postReminder } from "./crons.ts";
import {
  cronLinks,
  dropRoutineState,
  force,
  linkCron,
  noteRoutineChange,
  record,
  routineChange,
  routineRecords,
  routineStates,
  saveRoutineState,
  unlinkCron,
  type Change,
  type CronLink,
  type RoutineState,
} from "./db.ts";
import { SERVICE_DEVICE } from "./groups.ts";
import { HttpError } from "./errors.ts";
import {
  configuredZone,
  createCronJob,
  cronJob,
  cronJobRuns,
  cronJobs,
  dashboardAvailable,
  DashboardError,
  deleteCronJob,
  gatewayBusy,
  pauseCronJob,
  profileNames,
  restartGateway,
  resumeCronJob,
  setConfiguredZone,
  triggerCronJob,
  updateCronJob,
  type CronJobDetail,
} from "./hermes/dashboard.ts";
import {
  createTrigger,
  deleteTrigger,
  isTriggerKey,
  pauseTrigger,
  resumeTrigger,
  triggerFiches,
  triggerRunsOf,
  triggersAvailable,
  tryTrigger,
  undoTrigger,
  updateTriggerRoutine,
  type TriggerInput,
} from "./triggers.ts";

const POLL_MS = Number(process.env.ROUTINES_POLL_MS ?? 60_000);
/** Le profil des tâches d'Orion lui-même (le brief du matin, le rêve de nuit) : jamais montré à l'utilisateur. */
const RESERVED = "orion-veille";
/** Un passage en retard de plus de 15 minutes est manqué (Hermes était arrêté). */
const LATE_MS = 15 * 60_000;
/** Les rappels uniques passés restent 7 jours dans « Terminées ». */
const DONE_KEPT_MS = 7 * 24 * 3600_000;
/** « Lancer maintenant » : une fois par minute au plus. */
const RUN_AGAIN_MS = 60_000;

/** Ce que dit le début de la consigne d'un rappel simple, créé depuis l'app : l'agent transmet le message, tel quel. */
export const REMINDER = "Reminder to pass on to the user, as is, without doing anything else or adding anything:";
/** La même consigne, écrite en français par les versions d'avant : un rappel déjà créé reste un rappel. */
const LEGACY_REMINDER = "Rappel à transmettre à l'utilisateur, tel quel, sans rien faire d'autre ni rien ajouter :";

export type Schedule = { kind: "cron"; expr: string } | { kind: "interval"; minutes: number } | { kind: "once"; at: string };

/** Une tâche telle que la liste le tableau de bord de Hermes (les champs dont le service se sert). */
type Job = CronJobDetail;

/** La fiche `routine` : ce que les apps reçoivent. */
export type Routine = {
  jobId: string;
  name: string;
  /** La consigne, sauf pour une tâche technique (`technical`) ou un rappel simple (`reminder`). */
  prompt?: string;
  /** Un rappel simple : le message que l'agent transmet, tel quel. */
  reminder?: string;
  schedule: Schedule | null;
  /** Le fuseau où Hermes lit les heures (celui de l'utilisateur, une fois réglé). null : celui du serveur. */
  timeZone: string | null;
  state: "scheduled" | "paused" | "completed";
  /** Un script ou une tâche sans agent : seulement Pause, Reprendre, Supprimer. */
  technical: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastOutcome: "done" | "quiet" | "failed" | "missed" | null;
  failureStreak: number;
  missed: { count: number; since: number } | null;
  /** Un nombre de passages limité : combien en tout, combien faits. */
  repeat: { times: number; completed: number } | null;
  /** Où le résultat arrive. Absent : une tâche que le service n'a reliée à rien (créée depuis une messagerie). */
  conversationId?: string;
  agentId?: string;
  agentName?: string;
  createdAt: number | null;
  /** Un rappel : « Fait » sur son dernier passage, quand (reminders.ts). Hermes ne sait pas sauter un passage. */
  doneAt?: number;
};

type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps;

/** Le service tient les routines : il a le tableau de bord de Hermes et ses propres clés. */
export function routinesAvailable(): boolean {
  return dashboardAvailable() && devicesAvailable();
}

export function startRoutines(next: Deps): void {
  deps = next;
  if (!routinesAvailable() && !triggersAvailable()) return;
  const tick = () => {
    void restartIdle()
      .then(() => mirror())
      .catch((e: unknown) => console.error("Routines:", e))
      .finally(() => setTimeout(tick, POLL_MS).unref());
  };
  setTimeout(tick, Math.min(POLL_MS, 3000)).unref();
  void record("profile", "me")
    .then((r) => zoneOf(r?.data))
    .then(async (zone) => {
      if (zone) await setZone(zone);
    })
    .catch((e: unknown) => console.error("Routines time zone:", e));
}

// ---------------------------------------------------------------- Clés et formes

export function routineKey(profile: string, jobId: string): string {
  return `${profile || "default"}:${jobId}`;
}

export function parseKey(key: string): { profile: string; jobId: string } {
  const at = key.indexOf(":");
  if (at < 1 || !/^[A-Za-z0-9_-]{1,100}$/.test(key.slice(at + 1))) throw new HttpError(404, "This routine no longer exists.");
  const profile = key.slice(0, at);
  return { profile: profile === "default" ? "" : profile, jobId: key.slice(at + 1) };
}

function scheduleOf(raw: Job["schedule"]): Schedule | null {
  if (raw?.kind === "cron" && typeof raw.expr === "string") return { kind: "cron", expr: raw.expr };
  if (raw?.kind === "interval" && typeof raw.minutes === "number") return { kind: "interval", minutes: raw.minutes };
  if (raw?.kind === "once" && typeof raw.run_at === "string") return { kind: "once", at: raw.run_at };
  return null;
}

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) || null : null);

/** L'empreinte de ce qu'un changement peut défaire : la carte d'une réponse ne l'annule que si elle n'a pas bougé. */
export function revisionOf(job: Pick<Job, "name" | "prompt" | "schedule" | "enabled">): string {
  const shape = { name: job.name ?? "", prompt: job.prompt ?? "", schedule: scheduleOf(job.schedule), enabled: job.enabled !== false };
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 16);
}

/** La fiche d'une tâche, avec ce que le service en sait (sa conversation, son dernier résultat, ses passages manqués). */
/** Où arrive le résultat d'une routine : sa conversation, et l'agent qui la fait. */
type Where = { conversationId?: string; agentId?: string | null; agentName?: string | null };

export function routineOf(job: Job, zone: string | null, link: Where | undefined, state: RoutineState | undefined): Routine {
  const technical = Boolean(job.script || job.no_agent);
  const prompt = job.prompt ?? "";
  // Un agent qui crée un rappel écrit ce début lui-même (persona.ts de l'app) : ses apostrophes peuvent être typographiques.
  const head = [REMINDER, LEGACY_REMINDER].find((h) => prompt.replace(/’/g, "'").startsWith(h));
  const reminder = !technical && head ? prompt.slice(head.length).trim() : undefined;
  const completed = job.state === "completed" || (Boolean(job.repeat?.times) && (job.repeat?.completed ?? 0) >= (job.repeat?.times ?? 0) && !job.next_run_at);
  const lastRunAt = ms(job.last_run_at);
  // Le dernier résultat que le service a écrit, s'il parle bien du dernier passage ; sinon ce qu'en dit Hermes.
  const noted = state?.lastRunAt && state.lastRunAt === job.last_run_at ? (state.lastOutcome as Routine["lastOutcome"]) : null;
  const lastOutcome = job.last_status === "error" ? "failed" : (noted ?? (state?.missedCount ? "missed" : job.last_status ? "done" : null));
  return {
    jobId: job.id,
    name: job.name?.trim() || "Routine",
    ...(technical || reminder !== undefined ? {} : { prompt }),
    ...(reminder !== undefined ? { reminder } : {}),
    schedule: scheduleOf(job.schedule),
    timeZone: zone,
    state: completed ? "completed" : job.enabled === false || job.state === "paused" ? "paused" : "scheduled",
    technical,
    nextRunAt: completed ? null : ms(job.next_run_at),
    lastRunAt,
    lastOutcome,
    failureStreak: job.failure_streak ?? 0,
    missed: state?.missedCount && state.missedSince ? { count: state.missedCount, since: state.missedSince } : null,
    repeat: job.repeat?.times ? { times: job.repeat.times, completed: job.repeat.completed ?? 0 } : null,
    ...(link?.conversationId ? { conversationId: link.conversationId } : {}),
    ...(link?.agentId ? { agentId: link.agentId } : {}),
    ...(link?.agentName ? { agentName: link.agentName } : {}),
    createdAt: ms(job.created_at),
    ...(state?.doneAt ? { doneAt: state.doneAt } : {}),
  };
}

// ---------------------------------------------------------------- Le miroir

/** L'empreinte et la fiche de chaque routine déjà écrite : le miroir ne réécrit que ce qui change. */
const known = new Map<string, { hash: string; data: Routine }>();
let loaded = false;
let running: Promise<void> | null = null;

const hashOf = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

/** Relit les tâches et réécrit les fiches qui ont changé. Deux appels en même temps n'en font qu'un. */
export function mirror(): Promise<void> {
  running ??= mirrorNow().finally(() => (running = null));
  return running;
}

async function mirrorNow(): Promise<void> {
  if (!routinesAvailable() && !triggersAvailable()) return;
  if (!loaded) {
    for (const r of await routineRecords()) known.set(r.id, { hash: hashOf(r.data), data: r.data as unknown as Routine });
    loaded = true;
  }
  const now = Date.now();
  const changes: Change[] = [];
  const seen = new Set<string>();
  let failure: unknown = null;
  // Les fiches des tâches de Hermes ne partent que si le miroir les a relues : Hermes injoignable (ou son tableau de bord
  // pas réglé), elles restent telles quelles, et les routines sur événement suivent.
  const keepJobs = () => {
    for (const key of known.keys()) if (!isTriggerKey(key)) seen.add(key);
  };
  if (routinesAvailable()) {
    try {
      await mirrorJobs(now, changes, seen);
    } catch (e) {
      failure = e;
      keepJobs();
    }
  } else keepJobs();
  for (const { key, data } of await triggerFiches(now)) {
    seen.add(key);
    const hash = hashOf(data);
    if (known.get(key)?.hash === hash) continue;
    known.set(key, { hash, data: data as unknown as Routine });
    changes.push({ kind: "routine", id: key, data, at: now });
  }
  for (const key of [...known.keys()]) {
    if (seen.has(key)) continue;
    known.delete(key);
    changes.push({ kind: "routine", id: key, data: null, at: now });
    if (!isTriggerKey(key)) await dropRoutineState(key);
  }
  if (changes.length) {
    const rev = await deps.serialize(() => force(SERVICE_DEVICE, changes));
    deps.broadcast(rev);
  }
  if (failure) throw failure;
}

/** Les fiches des tâches de Hermes, de tous les profils. */
async function mirrorJobs(now: number, changes: Change[], seen: Set<string>): Promise<void> {
  const list = await cronJobs();
  const zones = new Map<string, string | null>();
  const links = new Map((await cronLinks()).map((l) => [routineKey(l.profile, l.jobId), l]));
  const states = await routineStates();
  for (const job of list) {
    const profile = job.is_default_profile ? "" : (job.profile_name ?? "");
    if (profile === RESERVED || !job.id) continue;
    const key = routineKey(profile, job.id);
    seen.add(key);
    if (!zones.has(profile)) zones.set(profile, await configuredZone(profile).catch(() => null));
    // Une tâche terminée n'est plus reliée (crons.ts) : sa fiche garde la conversation qu'elle avait.
    const link: Where | undefined = links.get(key) ?? known.get(key)?.data;
    let state = states.get(key);
    state = await checkMissed(key, routineOf(job, zones.get(profile) ?? null, link, state), links.get(key), state, now);
    const data = routineOf(job, zones.get(profile) ?? null, link, state);
    if (data.state === "completed" && (data.lastRunAt ?? 0) < now - DONE_KEPT_MS) {
      seen.delete(key);
      continue;
    }
    const hash = hashOf(data);
    if (known.get(key)?.hash === hash) continue;
    known.set(key, { hash, data });
    changes.push({ kind: "routine", id: key, data, at: now });
  }
}

/** Un miroir après un changement : celui qui tournait déjà a pu lire avant lui (les routines sur événement, triggers.ts). */
export async function remirror(): Promise<void> {
  if (running) await running.catch(() => {});
  await mirror();
}

/** La fiche telle que le miroir l'a écrite en dernier (`before` d'un changement d'agent). */
export function knownRoutine(key: string): Routine | undefined {
  return known.get(key)?.data;
}

// ---------------------------------------------------------------- Les passages manqués

/**
 * Une routine active dont le prochain passage a plus de 15 minutes de retard : Hermes ne l'a pas fait. Une ligne dans
 * sa conversation au début de la série, puis le compte suit ; un nouveau passage remet tout à zéro.
 */
async function checkMissed(key: string, r: Routine, link: CronLink | undefined, state: RoutineState | undefined, now: number): Promise<RoutineState | undefined> {
  if (state?.missedCount && r.lastRunAt && state.missedSince && r.lastRunAt > state.missedSince) {
    await saveRoutineState(key, { missedCount: 0, missedSince: null });
    return { ...state, missedCount: 0, missedSince: null };
  }
  if (r.state !== "scheduled" || !r.nextRunAt || now - r.nextRunAt < LATE_MS) return state;
  // Un intervalle court ne compte qu'après trois occurrences sans passage (trop de bruit sinon).
  if (r.schedule?.kind === "interval" && r.schedule.minutes < 60 && now - r.nextRunAt < 3 * r.schedule.minutes * 60_000) return state;
  const times = occurrences(r.schedule, r.timeZone, r.nextRunAt, now - LATE_MS);
  if (state?.missedSince === r.nextRunAt && state.missedCount === times.length) return state;
  const first = state?.missedSince !== r.nextRunAt;
  await saveRoutineState(key, { missedCount: times.length, missedSince: r.nextRunAt });
  if (first && link) {
    const conversation = (await record("conversation", link.conversationId))?.data as Record<string, unknown> | null | undefined;
    if (conversation) {
      await postReminder(link, conversation, {
        id: `routine-missed-${key.replace(/[^A-Za-z0-9_-]/g, "-")}-${r.nextRunAt}`,
        text: missedText(r.name, times, r.timeZone),
        outcome: "missed",
        notify: false,
      });
    }
  }
  return { key, lastRunAt: state?.lastRunAt ?? null, lastOutcome: state?.lastOutcome ?? null, missedCount: times.length, missedSince: r.nextRunAt, manualRunAt: state?.manualRunAt ?? null, doneAt: state?.doneAt ?? null };
}

/** Les occurrences d'un horaire de `from` à `to` (au plus 50). */
export function occurrences(schedule: Schedule | null, zone: string | null, from: number, to: number): number[] {
  if (!schedule || to < from) return [from];
  if (schedule.kind === "once") return [from];
  if (schedule.kind === "interval") {
    const step = schedule.minutes * 60_000;
    return Array.from({ length: Math.min(50, Math.floor((to - from) / step) + 1) }, (_, i) => from + i * step);
  }
  const found = [from];
  try {
    const cron = new Cron(schedule.expr, { timezone: zone ?? undefined, paused: true });
    let next = cron.nextRun(new Date(from));
    while (next && next.getTime() <= to && found.length < 50) {
      found.push(next.getTime());
      next = cron.nextRun(next);
    }
  } catch {
    /* expression que croner ne lit pas : une seule occurrence */
  }
  return found;
}

/** « Point du lundi n'a pas eu lieu lundi 27 et mardi 28 oct. (ton agent était à l'arrêt). » */
export function missedText(name: string, times: number[], zone: string | null): string {
  const day = (t: number) => new Intl.DateTimeFormat("en-US", { weekday: "long", day: "numeric", month: "short", timeZone: zone ?? undefined }).format(t);
  const days = [...new Set(times.map(day))];
  const when = days.length === 1 ? days[0] : days.length <= 3 ? `${days.slice(0, -1).join(", ")} and ${days.at(-1)}` : `${times.length} times since ${days[0]}`;
  return `“${name}” didn't run ${when} (your agent was stopped).`;
}

// ---------------------------------------------------------------- Le fuseau

/** Le fuseau de la fiche « me », s'il est valable. */
export function zoneOf(profile: unknown): string | null {
  const zone = (profile as { timeZone?: unknown } | null | undefined)?.timeZone;
  if (typeof zone !== "string" || !zone) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

/** Le fuseau de l'utilisateur, pour les heures qu'il donne. */
async function userZone(): Promise<string | null> {
  return zoneOf((await record("profile", "me"))?.data);
}

/**
 * Met le fuseau de l'utilisateur dans la configuration de Hermes, pour l'agent par défaut et chaque profil dédié : les
 * heures des routines (« chaque jour à 8 h ») sont alors les siennes. Ne fait rien là où il y est déjà.
 * Hermes ne lit son fuseau qu'au démarrage : le gateway de chaque profil changé redémarre, ce qui lance les tâches et
 * recale leur prochain passage sur la nouvelle heure. Pas n'importe quand (`restartIdle`).
 */
export async function setZone(zone: string): Promise<void> {
  if (!routinesAvailable()) return;
  let changed = false;
  for (const profile of ["", ...(await profileNames()).filter((p) => p !== RESERVED)]) {
    if ((await configuredZone(profile).catch(() => null)) === zone) continue;
    await setConfiguredZone(profile, zone);
    restarts.add(profile);
    changed = true;
  }
  if (!changed) return;
  await restartIdle();
  await mirror();
}

/** Les profils dont le fuseau a changé et dont le gateway n'a pas encore redémarré. */
const restarts = new Set<string>();
let restarting: Promise<void> | null = null;

/**
 * Redémarre le gateway des profils qui l'attendent, quand il ne fait rien : le redémarrage du tableau de bord coupe ce
 * qui tourne (une réponse, une tâche planifiée, une sous-tâche). Occupé, ou injoignable : on réessaie au tour suivant
 * du miroir (toutes les minutes). Une réponse qui commencerait entre la question et le redémarrage serait coupée : la
 * fenêtre est de quelques millisecondes. Les attentes ne survivent pas à un redémarrage du service.
 */
function restartIdle(): Promise<void> {
  restarting ??= (async () => {
    for (const profile of [...restarts]) {
      const name = profile || "default";
      try {
        if (await gatewayBusy(profile)) continue;
        await restartGateway(profile);
        restarts.delete(profile);
        console.log(`Time zone: gateway ${name} is restarting to read the new time zone.`);
      } catch (e) {
        console.error(`Time zone: gateway ${name} didn't restart (trying again in a minute).`, e);
      }
    }
  })().finally(() => (restarting = null));
  return restarting;
}

// ---------------------------------------------------------------- Les actions des apps

/** Ce qu'une app envoie pour créer ou modifier une routine. */
export type RoutineInput = {
  name?: string;
  /** La consigne d'une tâche, ou… */
  prompt?: string;
  /** …le message d'un rappel simple. */
  reminder?: string;
  schedule?: Schedule;
  /** La conversation où le résultat arrive, et l'agent qui le fait. */
  conversationId?: string;
  agentId?: string | null;
  /** Une routine sur événement (triggers.ts) : ce qui la lance, à la place de `schedule`. */
  trigger?: TriggerInput;
  /** Au plus tant de passages par heure (une routine sur événement). */
  perHour?: number;
  /** La consigne de l'agent, calculée par l'app (une routine sur événement : c'est le service qui la fait partir). */
  instructions?: string;
  /** La réponse de l'agent qui la crée (bloc orion-trigger), et le bloc : la carte, et pas deux routines pour un bloc. */
  messageId?: string;
  source?: string;
};

/**
 * Valide un horaire et le met dans la forme que Hermes lit. Une date sans décalage (« 2026-10-31T10:23 », l'heure
 * murale choisie dans l'app) part avec celui de `zone` : Hermes la lirait sinon dans le fuseau qu'il avait au démarrage.
 */
export function scheduleText(schedule: Schedule, zone: string | null = null): string {
  if (schedule.kind === "interval") {
    if (!Number.isInteger(schedule.minutes) || schedule.minutes < 5 || schedule.minutes > 7 * 24 * 60) throw new HttpError(400, "An interval from 5 minutes to 7 days.");
    return `every ${schedule.minutes}m`;
  }
  if (schedule.kind === "once") {
    const at = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?([+-]\d\d:\d\d|Z)?$/.exec(schedule.at);
    if (!at) throw new HttpError(400, "A date and a time.");
    return at[2] || !zone ? schedule.at : `${schedule.at}${offsetAt(schedule.at, zone)}`;
  }
  const fields = schedule.expr.trim().split(/\s+/);
  if (fields.length !== 5) throw new HttpError(400, "This schedule isn't valid.");
  try {
    new Cron(schedule.expr, { paused: true });
  } catch {
    throw new HttpError(400, "This schedule isn't valid.");
  }
  return fields.join(" ");
}

/** Le décalage de `zone` (« +01:00 ») à l'heure murale `at` (« 2026-10-31T10:23 »), changement d'heure compris. */
export function offsetAt(at: string, zone: string): string {
  const [y, mo, d, h, mi, sec = 0] = at.split(/[-T:]/).map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi, sec);
  const minutesAt = (t: number) => {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(t).find((p) => p.type === "timeZoneName")?.value;
    const m = /GMT([+-])(\d\d):(\d\d)/.exec(name ?? "");
    return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  };
  const minutes = minutesAt(wall - minutesAt(wall) * 60_000);
  const abs = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

function promptOf(input: RoutineInput): string | undefined {
  if (typeof input.reminder === "string") {
    const text = input.reminder.trim();
    if (!text || text.length > 2000) throw new HttpError(400, "Write the reminder's message (2,000 characters at most).");
    return `${REMINDER}\n\n${text}`;
  }
  if (typeof input.prompt === "string") {
    const text = input.prompt.trim();
    if (!text || text.length > 4000) throw new HttpError(400, "Write what the agent should do (4,000 characters at most).");
    return text;
  }
  return undefined;
}

async function jobOf(profile: string, jobId: string): Promise<Job> {
  try {
    const job = await cronJob(profile, jobId);
    if (!job?.id) throw new HttpError(404, "This routine no longer exists.");
    return job;
  } catch (e) {
    throw failure(e);
  }
}

/** Une erreur du tableau de bord, en mots simples (son détail reste dans le journal). */
function failure(e: unknown): Error {
  if (e instanceof HttpError) return e;
  if (e instanceof DashboardError) {
    console.error("Routines:", e.message, e.detail);
    if (e.status === 404) return new HttpError(404, "This routine no longer exists.");
    if (e.status === 400 || e.status === 422) return new HttpError(400, "Your agent didn't accept this change. Check the schedule.");
    return new HttpError(503, "Routines are temporarily unavailable.");
  }
  console.error("Routines:", e);
  return new HttpError(503, "Routines are temporarily unavailable.");
}

/** Une action sur les tâches de Hermes, avec ses erreurs en mots simples. */
async function call<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (e) {
    throw failure(e);
  }
}

/** La fiche à jour, tout de suite après une action, avec sa clé (l'identifiant de son enregistrement). */
async function fresh(key: string): Promise<(Routine & { key: string }) | null> {
  // Le miroir qui tournait déjà a pu lire la liste avant ce changement : on en relance un après lui.
  if (running) await running.catch(() => {});
  await mirror().catch((e: unknown) => console.error("Routines:", e));
  const data = known.get(key)?.data;
  return data ? { ...data, key } : null;
}

export async function createRoutine(input: RoutineInput): Promise<(Routine & { key: string }) | null> {
  if (input.trigger) {
    if (!triggersAvailable()) throw new HttpError(404, "Your server can't start a routine when something arrives yet.");
    return (await createTrigger({ ...input, prompt: promptOf(input) })) as unknown as Routine & { key: string };
  }
  if (!routinesAvailable()) throw new HttpError(404, "Routines aren't installed on this server.");
  const name = (input.name ?? "").trim();
  if (!name || name.length > 80) throw new HttpError(400, "Give the routine a name (80 characters at most).");
  const prompt = promptOf(input);
  if (!prompt) throw new HttpError(400, "Write what the agent should do.");
  if (!input.schedule) throw new HttpError(400, "Choose when.");
  if (!input.conversationId) throw new HttpError(400, "Choose the conversation where the result arrives.");
  const conversation = (await record("conversation", input.conversationId))?.data as Record<string, unknown> | null | undefined;
  if (!conversation) throw new HttpError(404, "This conversation no longer exists.");
  const agent = input.agentId ? ((await record("agent", input.agentId))?.data as { name?: string; engine?: { profile?: string } } | null | undefined) : undefined;
  if (input.agentId && !agent) throw new HttpError(404, "This agent no longer exists.");
  const profile = agent?.engine?.profile ?? "";
  const schedule = scheduleText(input.schedule, await userZone());
  const job = await call(() => createCronJob(profile, { name, prompt, schedule }));
  if (!job?.id) throw new HttpError(503, "Routines are temporarily unavailable.");
  await linkCron({
    profile,
    jobId: job.id,
    conversationId: input.conversationId,
    agentId: input.agentId ?? null,
    agentName: agent?.name ?? null,
    name,
    linkedAt: Date.now(),
    lastRunAt: null,
  });
  return fresh(routineKey(profile, job.id));
}

export async function updateRoutine(key: string, input: RoutineInput): Promise<(Routine & { key: string }) | null> {
  if (isTriggerKey(key)) {
    if (input.schedule) return switchKind(key, input);
    return (await updateTriggerRoutine(key, { ...input, prompt: promptOf(input) })) as unknown as Routine & { key: string };
  }
  if (input.trigger) return switchKind(key, input);
  const { profile, jobId } = parseKey(key);
  const job = await jobOf(profile, jobId);
  const technical = Boolean(job.script || job.no_agent);
  const updates: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name || name.length > 80) throw new HttpError(400, "Give the routine a name (80 characters at most).");
    updates.name = name;
  }
  const prompt = promptOf(input);
  if (prompt !== undefined) {
    if (technical) throw new HttpError(400, "This routine can't be edited from here: ask your agent.");
    updates.prompt = prompt;
  }
  if (input.schedule) updates.schedule = scheduleText(input.schedule, await userZone());
  if (Object.keys(updates).length) await call(() => updateCronJob(profile, jobId, updates));
  if (input.conversationId) await relink(profile, jobId, job, input.conversationId, input.agentId);
  return fresh(key);
}

/**
 * D'« À heure fixe » à « Quand quelque chose arrive », ou l'inverse : une routine de l'autre sorte, avec les mêmes nom,
 * consigne et conversation (et ce que l'app change en même temps), puis l'ancienne est supprimée. La clé change.
 */
async function switchKind(key: string, input: RoutineInput): Promise<(Routine & { key: string }) | null> {
  const before = knownRoutine(key);
  if (!before) throw new HttpError(404, "This routine no longer exists.");
  const prompt = promptOf(input) ?? (before.reminder !== undefined ? `${REMINDER}\n\n${before.reminder}` : before.prompt);
  const merged: RoutineInput = {
    name: input.name ?? before.name,
    prompt,
    conversationId: input.conversationId ?? before.conversationId,
    agentId: input.conversationId ? input.agentId : (before.agentId ?? null),
    ...(input.instructions ? { instructions: input.instructions } : {}),
    ...(input.perHour ? { perHour: input.perHour } : {}),
  };
  const created = input.trigger ? await createRoutine({ ...merged, trigger: input.trigger }) : await createRoutine({ ...merged, schedule: input.schedule });
  await deleteRoutine(key);
  return created;
}

/** Le résultat arrivera dans une autre conversation. */
async function relink(profile: string, jobId: string, job: Job, conversationId: string, agentId: string | null | undefined): Promise<void> {
  const conversation = (await record("conversation", conversationId))?.data;
  if (!conversation) throw new HttpError(404, "This conversation no longer exists.");
  const agent = agentId ? ((await record("agent", agentId))?.data as { name?: string } | null | undefined) : undefined;
  await unlinkCron(profile, jobId);
  await linkCron({ profile, jobId, conversationId, agentId: agentId ?? null, agentName: agent?.name ?? null, name: job.name ?? "Routine", linkedAt: Date.now(), lastRunAt: job.last_run_at ?? null });
}

export async function pauseRoutine(key: string): Promise<(Routine & { key: string }) | null> {
  if (isTriggerKey(key)) return (await pauseTrigger(key)) as unknown as Routine & { key: string };
  const { profile, jobId } = parseKey(key);
  await call(() => pauseCronJob(profile, jobId));
  return fresh(key);
}

export async function resumeRoutine(key: string): Promise<(Routine & { key: string }) | null> {
  if (isTriggerKey(key)) return (await resumeTrigger(key)) as unknown as Routine & { key: string };
  const { profile, jobId } = parseKey(key);
  await call(() => resumeCronJob(profile, jobId));
  return fresh(key);
}

/**
 * « Lancer maintenant » : le résultat arrive dans la conversation, ou « rien à signaler pour l'instant ». Pour une routine
 * sur événement, « Essayer » : avec le dernier mail qui correspond, ou le dernier appel (triggers.ts).
 */
export async function runRoutine(key: string): Promise<void> {
  if (isTriggerKey(key)) return tryTrigger(key);
  const { profile, jobId } = parseKey(key);
  const state = (await routineStates()).get(key);
  if (state?.manualRunAt && Date.now() - state.manualRunAt < RUN_AGAIN_MS) throw new HttpError(409, "It was just started: the result is coming in the conversation.");
  await saveRoutineState(key, { manualRunAt: Date.now() });
  await call(() => triggerCronJob(profile, jobId));
}

export async function deleteRoutine(key: string): Promise<void> {
  if (isTriggerKey(key)) return deleteTrigger(key);
  const { profile, jobId } = parseKey(key);
  await call(() => deleteCronJob(profile, jobId));
  await unlinkCron(profile, jobId);
  await fresh(key);
}

/** Les derniers passages : quand, et le début de ce qui a été dit. */
export async function routineRuns(key: string): Promise<{ id: string; at: number; excerpt: string }[]> {
  if (isTriggerKey(key)) return triggerRunsOf(key);
  const { profile, jobId } = parseKey(key);
  const runs = await call(() => cronJobRuns(profile, jobId));
  return runs
    .filter((r) => r.id && r.started_at && r.source !== "cron_output")
    .slice(0, 5)
    .map((r) => ({ id: r.id!, at: Math.round(r.started_at! * 1000), excerpt: (r.preview ?? "").replace(/\s+/g, " ").trim().slice(0, 200) }));
}

/**
 * Annuler, depuis la carte d'une réponse, ce que l'agent y a fait : supprimer la routine créée, ou remettre la version
 * d'avant une modification. Refusé si elle a changé depuis (409 `changed_since`).
 */
export async function undoRoutine(key: string, messageId: string): Promise<void> {
  const change = await routineChange(messageId, key);
  if (!change || change.action === "deleted") throw new HttpError(409, "This change can no longer be undone from here.");
  if (isTriggerKey(key)) {
    if (change.action !== "created") throw new HttpError(409, "This change can no longer be undone from here.");
    return undoTrigger(key, change.revision);
  }
  const { profile, jobId } = parseKey(key);
  const job = await jobOf(profile, jobId);
  if (revisionOf(job) !== change.revision) throw new HttpError(409, "It has changed since: I can no longer undo it from here.", "changed_since");
  if (change.action === "created") return deleteRoutine(key);
  const before = change.before as { name?: string; prompt?: string; schedule?: Schedule | null; enabled?: boolean } | null;
  if (!before) throw new HttpError(409, "This change can no longer be undone from here.");
  const updates: Record<string, unknown> = {};
  if (before.name !== undefined) updates.name = before.name;
  if (before.prompt !== undefined) updates.prompt = before.prompt;
  if (before.schedule) updates.schedule = scheduleText(before.schedule, await userZone());
  await call(() => updateCronJob(profile, jobId, updates));
  if (before.enabled === false && job.enabled !== false) await call(() => pauseCronJob(profile, jobId));
  if (before.enabled !== false && job.enabled === false) await call(() => resumeCronJob(profile, jobId));
  await fresh(key);
}

// ---------------------------------------------------------------- Ce qu'un agent fait dans une réponse (crons.ts)

export type AgentChange = { key: string; action: "created" | "updated" | "deleted"; name: string; revision: string };

/**
 * Note ce que l'agent vient de faire (`linkCrons`) et l'écrit sur sa réponse (la carte « Programmé »). Une seule fois
 * par réponse et par routine : un appel d'outil rejoué n'écrit pas deux cartes.
 */
export async function noteAgentChanges(
  conversationId: string,
  messageId: string,
  found: { key: string; action: AgentChange["action"]; job?: Job; name: string; revision?: string }[],
): Promise<void> {
  const added: AgentChange[] = [];
  for (const f of found) {
    const before = knownRoutine(f.key);
    const revision = f.revision ?? (f.job ? revisionOf(f.job) : "");
    const ok = await noteRoutineChange({
      messageId,
      key: f.key,
      action: f.action,
      revision,
      before: f.action === "updated" && before ? { name: before.name, prompt: before.reminder !== undefined ? `${REMINDER}\n\n${before.reminder}` : before.prompt, schedule: before.schedule, enabled: before.state !== "paused" } : null,
      at: Date.now(),
    });
    if (ok) added.push({ key: f.key, action: f.action, name: f.job?.name?.trim() || f.name || "Routine", revision });
  }
  if (added.length === 0) return;
  const rev = await deps.serialize(async () => {
    const stored = await record("message", messageId);
    const m = stored?.data as Record<string, unknown> | null | undefined;
    if (!m) return null;
    const list = Array.isArray(m.routines) ? (m.routines as AgentChange[]) : [];
    m.routines = [...list.filter((r) => !added.some((a) => a.key === r.key)), ...added];
    return force(SERVICE_DEVICE, [{ kind: "message", id: messageId, parent: conversationId, data: m, at: Date.now() }]);
  });
  if (rev !== null) deps.broadcast(rev);
  await mirror().catch((e: unknown) => console.error("Routines:", e));
}

/** Le dernier passage d'une routine : ce que le service en a écrit (crons.ts), pour la page et la carte. */
export async function noteOutcome(profile: string, jobId: string, lastRunAt: string, outcome: "done" | "quiet" | "failed"): Promise<{ previous: string | null; manual: boolean }> {
  const key = routineKey(profile, jobId);
  const state = (await routineStates()).get(key);
  const manual = Boolean(state?.manualRunAt && Date.parse(lastRunAt) - state.manualRunAt < 10 * 60_000 && Date.parse(lastRunAt) >= state.manualRunAt - 60_000);
  await saveRoutineState(key, { lastRunAt, lastOutcome: outcome, ...(manual ? { manualRunAt: null } : {}) });
  return { previous: state?.lastOutcome ?? null, manual };
}

// ---------------------------------------------------------------- Qui travaille en ce moment (ticket 7, trust.ts)

/** Une routine tourne sans doute si son passage date de moins de 10 minutes. */
const AT_WORK_MS = 10 * 60_000;

/**
 * Les routines reliées à un agent qui tournent sans doute en ce moment, d'après le miroir : leur passage était prévu à
 * l'instant, ou vient d'avoir lieu. Hermes ne dit pas qui appelle un outil : c'est de quoi appliquer leur niveau de
 * confiance. Rien de sûr : une routine sans agent n'y est pas, et l'appel passe alors comme avant.
 */
export function routinesAtWork(now: number): { key: string; agentId: string; conversationId?: string }[] {
  const out: { key: string; agentId: string; conversationId?: string }[] = [];
  for (const [key, { data }] of known) {
    if (!data.agentId || data.state === "paused") continue;
    const due = data.nextRunAt !== null && data.nextRunAt <= now + 30_000 && data.nextRunAt >= now - AT_WORK_MS;
    const ran = data.lastRunAt !== null && data.lastRunAt <= now && data.lastRunAt >= now - AT_WORK_MS;
    if (due || ran) out.push({ key, agentId: data.agentId, ...(data.conversationId ? { conversationId: data.conversationId } : {}) });
  }
  return out;
}
