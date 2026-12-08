/**
 * Le brief du matin (ticket 10, version courte) : chaque jour, une fiche `brief` (écrite par le service seul,
 * synchronisée) que la page « Aujourd'hui » des apps montre, et une notification à l'heure choisie quand elle a quelque
 * chose à dire. L'utilisateur l'allume dans ses réglages (fiche « me », `brief`) : rien n'est lu sans son accord.
 *
 * - **Lire sans faire travailler l'agent** : toutes les 30 minutes (`BRIEF_CHECK_MS`), le service lit les nouveaux mails
 *   de l'onglet Principale de chaque boîte Gmail (mail.ts) et les rendez-vous du jour de chaque Google Agenda
 *   (agenda.ts), par du code. Rien de neuf : rien d'autre ne se passe.
 * - **Ta journée** (meetings.ts) : un rendez-vous dans moins de 4 heures a sa préparation en quelques lignes, et un rappel
 *   part 10 minutes avant, une seule fois, sans IA.
 * - **Jev juge chaque nouveau mail** (jev.ts) : demande-t-il quelque chose à l'utilisateur, et pourquoi (une question, une
 *   échéance, une facture…). Un jugement typé, sans outil : un mail piégé ne peut que se faire mal classer. Un mail que
 *   Jev n'a pas pu juger revient à la lecture suivante (le curseur de sa boîte n'avance pas).
 * - **À toi de voir** : ce qui attend l'utilisateur ailleurs dans Orion (feux verts et questions des agents, envois
 *   retenus, routines en échec, attentes arrivées), les rendez-vous qui se chevauchent, un compte à reconnecter.
 * - **Promesses à suivre** : ce qu'un agent a promis sans le noter, trouvé la nuit (promises.ts), avec « Le suivre ».
 * - **En cours** : les attentes ouvertes de tous les agents (waits.ts), les plus proches d'abord. Elles ne suffisent pas
 *   à ouvrir la page ni à prévenir le matin : elles durent des semaines.
 * - **À tenir** : les promesses du cerveau (brain.ts, ticket #25) en retard ou à 2 jours de leur échéance, ce que
 *   l'utilisateur a promis et ce qu'on lui doit. « Fait » les sort du cerveau et d'ici (`rebuildIfOn`).
 * - **Cerveau** : les pages que les mails du jour ont mises à jour la nuit (brainMail.ts), avec « Voir ».
 * - **Brouillon prêt** (drafts.ts) : avec « Prépare les brouillons tout seul », un mail retenu qui attend une réponse a
 *   un brouillon sous lui, écrit en arrière-plan après la lecture ; « Jeter » l'efface (`discardDraft`).
 * - Ce qui est gardé (table `brief_state`) : les curseurs, les identifiants déjà jugés, et pour les mails retenus,
 *   l'expéditeur, le sujet et la raison, 3 jours. Rien de leur contenu dans le journal.
 * - L'interrupteur du serveur : `BRIEF=off` coupe la fonction (pas de « brief » dans /orion/v1/health).
 */
import { connectedAccounts, mailAvailable, searchAllMail, type Mail } from "./mail.ts";
import { meetingsBetween, type Meeting } from "./agenda.ts";
import { briefMeetings, LOOKAHEAD_MS, remindMeetings, type BriefMeeting } from "./meetings.ts";
import { askJev } from "./jev.ts";
import { devicesAvailable } from "./auth.ts";
import { briefState, dropBriefDraft, endedWaits, force, latest, openWaits, pendingAsks, promisesOf, record, recordsOf, routineRecords, saveBriefState, type Change } from "./db.ts";
import { notify, plain } from "./push.ts";
import { offsetAt, zoneOf } from "./routines.ts";
import { HttpError } from "./errors.ts";
import { duePromises, type BrainDue } from "./brain.ts";
import { learnedSince, type NightFact } from "./facts.ts";
import { brainNightFor, type BriefBrain } from "./brainMail.ts";
import { draftsWanted, firstNameOf, notePreview, readyDrafts, writeDrafts } from "./drafts.ts";

const SERVICE_DEVICE = "orion-sync";
const CHECK_MS = Number(process.env.BRIEF_CHECK_MS ?? 30 * 60_000);
const TICK_MS = Number(process.env.BRIEF_TICK_MS ?? 60_000);
/** « Mettre à jour » depuis l'app relit au plus toutes les 2 minutes. */
const REFRESH_MS = 2 * 60_000;
/** La première lecture remonte 12 heures, jamais plus de 24 (un serveur arrêté longtemps). */
const FIRST_LOOK_MS = 12 * 3600_000;
const MAX_LOOK_MS = 24 * 3600_000;
/** Gmail date ses mails à la seconde, et un mail peut arriver avec un peu de retard : on relit 10 minutes en arrière. */
const OVERLAP_MS = 10 * 60_000;
const MAIL_PER_READ = 25;
/** Page par page (`searchAllMail`) : au-delà de 25 nouveaux mails, les plus anciens n'étaient jamais jugés. */
const MAIL_PAGES = 4;
const MAIL_KEPT_MS = 3 * 86_400_000;
const MAIL_SHOWN = 8;
/** Au plus 5 mails retenus par lecture : un brief qui en montre vingt ne trie plus rien. */
const MAIL_PER_CHECK = 5;
const JUDGED_KEPT = 1000;
const IGNORED_MS = 14 * 86_400_000;
/** Jev : à partir de cette probabilité, le mail demande l'attention de l'utilisateur ; plus haut pour un expéditeur ignoré. */
export const IMPORTANT_FROM = 0.6;
export const IGNORED_FROM = 0.85;
/** Jev : à partir de cette probabilité, le mail attend une réponse écrite (pour son brouillon, drafts.ts). */
export const REPLY_FROM = 0.5;
const JUDGE_CONCURRENCY = 4;
/** Les feux verts et questions plus vieux que ça ne sont plus « à voir » : la conversation est passée à autre chose. */
const ASKS_MS = 3 * 86_400_000;
/** La notification du matin part dans les 3 heures après l'heure choisie, jamais plus tard (un serveur redémarré à 15 h). */
const MORNING_WINDOW_MIN = 180;
const BRIEFS_KEPT_DAYS = 7;
const ONGOING_SHOWN = 20;

export type BriefPrefs = { enabled: boolean; at: string; focus: string };

/** Une ligne de « À toi de voir » : ce qu'elle dit, et où l'app emmène l'utilisateur pour agir. */
export type BriefLine = {
  id: string;
  kind: "approval" | "question" | "send" | "routine" | "wait" | "clash" | "reconnect";
  text: string;
  detail?: string;
  open?: { conversationId?: string; routine?: string; apps?: string };
};
export type BriefMail = {
  id: string;
  account: string;
  messageId: string;
  threadId?: string;
  from: string;
  address: string;
  subject: string;
  why: string;
  at: number;
  link?: string;
  /** Gardés pour les brouillons (drafts.ts), jamais dans la fiche : la raison choisie par Jev, et s'il attend une réponse. */
  reason?: string;
  needsReply?: boolean;
  /** Dans la fiche seulement : le brouillon de réponse prêt (drafts.ts), du texte simple. */
  draft?: string;
};
export type BriefRoutine = { key: string; name: string; outcome: "done" | "quiet" | "failed" | "missed"; at: number; conversationId?: string };
/** Une attente ouverte (« En cours »), ou une promesse que la nuit propose de suivre : `until`, la date dite. */
export type BriefWait = { id: string; agent: string; agentId?: string; what: string; from?: string; until?: number; conversationId: string; title?: string };
/** La fiche `brief` d'un jour (identifiant : `2026-10-31`, dans le fuseau de l'utilisateur). */
export type Brief = {
  day: string;
  zone: string;
  updatedAt: number;
  checkedAt: number | null;
  /** La fiche a de quoi ouvrir la page toute seule et prévenir le matin. */
  worth: boolean;
  /** « 2 mails importants, 3 rendez-vous aujourd'hui » : des nombres, jamais un expéditeur (l'écran verrouillé). */
  summary: string;
  needsYou: BriefLine[];
  meetings: BriefMeeting[];
  mail: BriefMail[];
  routines: BriefRoutine[];
  /** Ce que les agents ont promis sans le noter : « Le suivre » en fait une attente (promises.ts). */
  promises: BriefWait[];
  /** Ce que les agents attendent ou reprendront à une date (waits.ts). */
  ongoing: BriefWait[];
  /** Les promesses du cerveau qui arrivent à échéance, ou en retard (brain.ts) : « Fait » les retire. */
  due: BrainDue[];
  /** Ce que le rêve de nuit a retenu dans la mémoire d'Orion (facts.ts) : « Retirer », « Annuler ». Jamais de notification. */
  learned?: NightFact[];
  /** Les pages du cerveau que les mails ont mises à jour cette nuit (brainMail.ts) : « Voir ». Jamais de notification. */
  brain?: BriefBrain;
  /** Combien de boîtes Gmail et d'agendas sont lus : 0 et 0, l'app propose de les connecter. */
  sources: { gmail: number; calendar: number };
};

type State = {
  cursors: Record<string, number>;
  judged: string[];
  mail: BriefMail[];
  dismissed: { id: string; address: string; at: number }[];
  meetings: Meeting[];
  meetingsDay: string | null;
  trouble: { app: string; account: string }[];
  sources: { gmail: number; calendar: number };
  checkedAt: number | null;
  notified: string | null;
  cleaned: string | null;
};

const EMPTY: State = { cursors: {}, judged: [], mail: [], dismissed: [], meetings: [], meetingsDay: null, trouble: [], sources: { gmail: 0, calendar: 0 }, checkedAt: null, notified: null, cleaned: null };

type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps;

export function briefAvailable(): boolean {
  return devicesAvailable() && mailAvailable() && (process.env.BRIEF ?? "on").trim().toLowerCase() !== "off";
}

/** Les réglages du brief, dans la fiche « me » : coupé tant que l'utilisateur n'a pas dit oui. */
export function prefsOf(profile: unknown): BriefPrefs {
  const b = (profile as { brief?: Record<string, unknown> } | null | undefined)?.brief ?? {};
  const at = typeof b.at === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(b.at) ? b.at : "08:00";
  return { enabled: b.enabled === true, at, focus: typeof b.focus === "string" ? b.focus.trim().slice(0, 300) : "" };
}

export function startBrief(next: Deps): void {
  deps = next;
  if (!briefAvailable()) return;
  const tick = () => {
    void step()
      .catch((e: unknown) => console.error("Brief :", e))
      .finally(() => setTimeout(tick, TICK_MS).unref());
  };
  setTimeout(tick, Math.min(TICK_MS, 20_000)).unref();
}

// ---------------------------------------------------------------- Le temps, à l'heure de l'utilisateur

/** Le jour (`2026-10-31`) et les minutes depuis minuit, dans le fuseau `zone`. */
export function wallClock(at: number, zone: string): { day: string; minutes: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** `2026-10-31` à `18:00`, dans le fuseau `zone`, en ms. */
export function wallTime(day: string, hhmm: string, zone: string): number {
  return Date.parse(`${day}T${hhmm}:00${offsetAt(`${day}T${hhmm}`, zone)}`);
}

export function shiftDay(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** « 14 h », « 9 h 30 », en espaces insécables : l'heure ne se coupe jamais en fin de ligne. */
export const hour = (at: number, zone: string) =>
  new Intl.DateTimeFormat("fr-FR", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(at).replace(":", "\u00a0h\u00a0").replace(/\u00a0h\u00a000$/, "\u00a0h");

// ---------------------------------------------------------------- L'état gardé

let cached: State | null = null;

async function load(): Promise<State> {
  if (!cached) cached = { ...EMPTY, ...((await briefState()) as Partial<State> | null) };
  return cached;
}

async function save(state: State): Promise<void> {
  cached = state;
  await saveBriefState(state);
}

async function context(): Promise<{ prefs: BriefPrefs; zone: string; address: "tu" | "vous"; drafts: boolean; name: string }> {
  const me = (await record("profile", "me"))?.data as { address?: unknown; name?: unknown } | null | undefined;
  return { prefs: prefsOf(me), zone: zoneOf(me) ?? "Europe/Paris", address: me?.address === "vous" ? "vous" : "tu", drafts: draftsWanted(me), name: firstNameOf(me?.name) };
}

// ---------------------------------------------------------------- Le pas de chaque minute

let lastRev = -1;
let lastBuild = 0;
/** Une lecture ratée (compte.orionspace.app injoignable) se retente 5 minutes plus tard, pas à chaque minute. */
let lastAttempt = 0;

async function step(now = Date.now()): Promise<void> {
  const { prefs, zone, drafts, name } = await context();
  if (!prefs.enabled) return;
  const state = await load();
  let changed = false;
  if (now - (state.checkedAt ?? 0) >= CHECK_MS && now - lastAttempt >= Math.min(CHECK_MS, 5 * 60_000)) {
    lastAttempt = now;
    await check(now).catch((e: unknown) => console.error("Brief : lecture ratée :", (e as Error).message));
    changed = true;
  }
  // Un rendez-vous dans 10 minutes : l'agenda relu s'il date un peu, puis un rappel, une seule fois (meetings.ts).
  const reminded = await remindMeetings(load, () => check(now), now, zone).catch((e: unknown) => {
    console.error("Brief : rappel de rendez-vous raté :", (e as Error).message);
    return false;
  });
  if (reminded) changed = true;
  // La fiche se refait quand quelque chose a changé dans la base (un feu vert, une routine), ou toutes les 10 minutes
  // (les rendez-vous passés sortent de « Ta journée »).
  const rev = await latest();
  if (changed || rev !== lastRev || now - lastBuild >= 10 * 60_000) {
    lastRev = rev;
    lastBuild = now;
    await rebuild(now);
  }
  if (drafts) draftInBackground(now, zone, name);
  await morning(prefs, zone, now);
}

let drafting: Promise<void> | null = null;
let lastDrafts = 0;
/** Les brouillons qui manquent sont cherchés au plus toutes les 5 minutes (une lecture en amène de nouveaux). */
const DRAFTS_EVERY_MS = Math.min(CHECK_MS, 5 * 60_000);

/** Les brouillons qui manquent (drafts.ts), en arrière-plan : une tâche de l'agent prend du temps, les rappels n'attendent pas. */
function draftInBackground(now: number, zone: string, name: string): void {
  if (drafting || now - lastDrafts < DRAFTS_EVERY_MS) return;
  lastDrafts = now;
  drafting = (async () => {
    const state = await load();
    const dismissed = new Set(state.dismissed.map((d) => d.id));
    const mails = state.mail.filter((m) => m.at > now - MAIL_KEPT_MS && !dismissed.has(m.id));
    if (await writeDrafts(mails, wallTime(wallClock(now, zone).day, "00:00", zone), name, zone)) await rebuild();
  })()
    .catch((e: unknown) => console.error("Brief : brouillons :", (e as Error).message))
    .finally(() => {
      drafting = null;
    });
}

// ---------------------------------------------------------------- Lire

let checking: Promise<void> | null = null;

/** Une lecture des mails et de l'agenda, une seule à la fois. */
export function check(now = Date.now()): Promise<void> {
  checking ??= read(now).finally(() => {
    checking = null;
  });
  return checking;
}

const addressOf = (from: string) => (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
const nameOf = (from: string) => {
  const name = /^\s*"?([^"<]*?)"?\s*</.exec(from)?.[1]?.trim();
  return (name || addressOf(from)).slice(0, 120);
};

/** Le lien vers le fil dans Gmail, dans la bonne boîte quand son nom est une adresse. */
export function gmailLink(account: string, id: string): string {
  const user = account.includes("@") ? `?authuser=${encodeURIComponent(account)}` : "";
  return `https://mail.google.com/mail/${user}#all/${encodeURIComponent(id)}`;
}

async function read(now: number): Promise<void> {
  const { prefs, zone, drafts } = await context();
  const state = { ...(await load()) };
  const accounts = await connectedAccounts();
  const gmail = accounts.filter((a) => a.toolkit === "gmail");
  const calendars = accounts.filter((a) => a.toolkit === "googlecalendar");
  const trouble: State["trouble"] = [...gmail, ...calendars].filter((a) => a.status !== "active").map((a) => ({ app: a.toolkit, account: a.name }));

  const judged = new Set(state.judged);
  const ignored = new Set(state.dismissed.filter((d) => d.at > now - IGNORED_MS).map((d) => d.address));
  const cursors = { ...state.cursors };
  const kept: BriefMail[] = [];
  for (const account of gmail.filter((a) => a.status === "active")) {
    const since = Math.max(cursors[account.name] ?? now - FIRST_LOOK_MS, now - MAX_LOOK_MS) - OVERLAP_MS;
    try {
      const { mails } = await searchAllMail(account.name, `in:inbox category:primary after:${Math.floor(since / 1000)}`, MAIL_PER_READ, MAIL_PAGES, "Orion Sync : le brief du matin lit les nouveaux mails.");
      const fresh = mails.filter((m) => m.at >= since && !judged.has(mailId(m)) && addressOf(m.from) !== account.name.toLowerCase());
      const verdicts = await judgeAll(fresh, prefs.focus, drafts);
      let complete = true;
      const important: { mail: Mail; p: number; why: string; reason?: string; needsReply?: boolean }[] = [];
      for (const [i, m] of fresh.entries()) {
        const v = verdicts[i];
        if (!v) {
          complete = false;
          continue;
        }
        judged.add(mailId(m));
        if (v.p >= (ignored.has(addressOf(m.from)) ? IGNORED_FROM : IMPORTANT_FROM)) important.push({ mail: m, ...v });
      }
      for (const { mail: m, why, reason, needsReply } of important.sort((a, b) => b.p - a.p).slice(0, MAIL_PER_CHECK)) {
        if (drafts) notePreview(mailId(m), m.preview);
        kept.push({
          id: mailId(m),
          account: account.name,
          messageId: m.id,
          ...(m.threadId ? { threadId: m.threadId } : {}),
          from: nameOf(m.from),
          address: addressOf(m.from),
          subject: m.subject.replace(/\s+/g, " ").trim().slice(0, 200) || "(sans sujet)",
          why,
          at: m.at,
          link: gmailLink(account.name, m.threadId ?? m.id),
          ...(reason ? { reason } : {}),
          ...(needsReply !== undefined ? { needsReply } : {}),
        });
      }
      // Le curseur n'avance que si chaque mail a été jugé : sinon, les mêmes reviennent à la lecture suivante.
      if (complete) cursors[account.name] = now;
    } catch (e) {
      console.error("Brief :", (e as Error).message);
      trouble.push({ app: "gmail", account: account.name });
    }
  }

  const { day } = wallClock(now, zone);
  const offsetOf = (d: string) => offsetAt(`${d}T00:00`, zone);
  let meetings: Meeting[] = [];
  let meetingsOk = true;
  for (const account of calendars.filter((a) => a.status === "active")) {
    try {
      // Jusqu'à minuit, et quelques heures de plus la nuit : le rappel d'un rendez-vous juste après minuit (meetings.ts).
      const to = Math.max(wallTime(shiftDay(day, 1), "00:00", zone), now + LOOKAHEAD_MS);
      meetings.push(...(await meetingsBetween(account.name, wallTime(day, "00:00", zone), to, zone, offsetOf)));
    } catch (e) {
      console.error("Brief :", (e as Error).message);
      trouble.push({ app: "googlecalendar", account: account.name });
      meetingsOk = false;
    }
  }
  // Un agenda illisible garde ce qu'on en savait aujourd'hui, plutôt qu'une journée vide.
  if (!meetingsOk && state.meetingsDay === day) meetings = [...meetings, ...state.meetings.filter((m) => trouble.some((t) => t.account === m.account))];

  const recent = [...kept, ...state.mail.filter((m) => !kept.some((k) => k.id === m.id))].filter((m) => m.at > now - MAIL_KEPT_MS);
  // L'état relu au moment d'écrire : un « Ignorer » pendant la lecture (quelques secondes) est gardé.
  const latest = await load();
  await save({
    ...latest,
    cursors,
    judged: [...judged].slice(-JUDGED_KEPT),
    mail: recent,
    dismissed: latest.dismissed.filter((d) => d.at > now - IGNORED_MS),
    meetings: dedupe(meetings),
    meetingsDay: day,
    trouble,
    sources: { gmail: gmail.filter((a) => a.status === "active").length, calendar: calendars.filter((a) => a.status === "active").length },
    checkedAt: now,
  });
}

const mailId = (m: Mail) => `gm:${m.account}:${m.id}`;

/** Le même rendez-vous dans deux agendas (une invitation reçue sur deux comptes) n'apparaît qu'une fois. */
function dedupe(meetings: Meeting[]): Meeting[] {
  const seen = new Set<string>();
  return meetings
    .sort((a, b) => a.start - b.start)
    .filter((m) => {
      const key = `${m.start}:${m.end}:${m.title.toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

// ---------------------------------------------------------------- Juger, avec Jev

/** Pourquoi un mail compte : le choix de Jev, puis la phrase que l'utilisateur lit. */
export const REASONS: Record<string, { criteria: string; why: string }> = {
  asks: { criteria: "a person or an organisation asks the user something, or waits for their reply or decision", why: "Une question ou une demande qui attend une réponse." },
  deadline: { criteria: "a deadline, or documents or information the user must send", why: "Une échéance, ou des pièces à envoyer." },
  payment: { criteria: "a bill to pay, a payment problem, a refund or money owed", why: "Une facture, un paiement ou un remboursement." },
  appointment: { criteria: "an appointment, a meeting or an event is set, moved or cancelled", why: "Un rendez-vous fixé, déplacé ou annulé." },
  problem: { criteria: "a problem with one of the user's accounts, orders, deliveries or services", why: "Un souci avec un compte, une commande ou une livraison." },
  official: { criteria: "an official letter: taxes, bank, insurance, school, health, administration, lawyer, accountant", why: "Un courrier officiel ou administratif." },
  personal: { criteria: "personal news from someone the user knows", why: "Des nouvelles de quelqu'un que tu connais." },
};

/** `reply` : Jev dit aussi si le mail attend une réponse écrite (pour son brouillon, seulement quand ils sont allumés). */
export function judgeQuestions(m: Pick<Mail, "from" | "subject" | "preview">, focus: string, reply = false): { state: unknown; questions: Record<string, unknown> } {
  return {
    state: { user_priorities: focus || null, email: { from: m.from, subject: m.subject, preview: m.preview.slice(0, 500) } },
    questions: {
      important: {
        type: "noul",
        instructions:
          "`email` just arrived in the user's inbox. Does it need the user's own attention today: a real person or an organisation asks them something or waits for their answer, " +
          "a deadline or documents to send, a bill or a payment, an appointment set, moved or cancelled, a problem with one of their accounts or orders, an official letter? " +
          "No for newsletters, promotions, ads, social network and app notifications, automatic receipts, shipping updates that need nothing, and anything they can safely ignore. " +
          "When `user_priorities` is given, it says what matters to the user: follow it.",
      },
      reason: {
        type: "choice",
        instructions: "Why does `email` matter to the user? Pick the closest reason.",
        criteria: Object.fromEntries(Object.entries(REASONS).map(([k, r]) => [k, r.criteria])),
      },
      ...(reply
        ? {
            reply: {
              type: "noul",
              instructions:
                "Does `email` wait for a written answer from the user by email: a question to answer, a request to confirm, accept or decide, or something to send back? " +
                "No when it only informs, or when what it asks is done elsewhere (paying on a website, clicking a link, signing in).",
            },
          }
        : {}),
    },
  };
}

type Verdict = { p: number; why: string; reason?: string; needsReply?: boolean };

/**
 * Le jugement d'un mail : sa probabilité de compter, la phrase qui dit pourquoi (et la raison choisie), et avec `reply`,
 * s'il attend une réponse écrite. null : Jev n'a pas répondu.
 */
export async function judge(m: Mail, focus: string, reply = false): Promise<Verdict | null> {
  try {
    const { state, questions } = judgeQuestions(m, focus, reply);
    const { answers } = await askJev(state, questions);
    const p = answers.important?.type === "noul" ? answers.important.noul : undefined;
    if (p === undefined) return null;
    const key = answers.reason?.type === "choice" && REASONS[answers.reason.choice] ? answers.reason.choice : undefined;
    const r = answers.reply?.type === "noul" ? answers.reply.noul : undefined;
    return { p, why: key ? REASONS[key].why : REASONS.asks.why, ...(key ? { reason: key } : {}), ...(r !== undefined ? { needsReply: r >= REPLY_FROM } : {}) };
  } catch (e) {
    console.error("Brief : Jev :", (e as Error).message);
    return null;
  }
}

async function judgeAll(mails: Mail[], focus: string, reply: boolean): Promise<(Verdict | null)[]> {
  const out: (Verdict | null)[] = new Array(mails.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < mails.length) {
      const i = next++;
      out[i] = await judge(mails[i], focus, reply);
    }
  };
  await Promise.all(Array.from({ length: Math.min(JUDGE_CONCURRENCY, mails.length) }, worker));
  return out;
}

// ---------------------------------------------------------------- La fiche du jour

const APPS: Record<string, string> = { gmail: "Gmail", googlecalendar: "Google Agenda" };

/** Les rendez-vous qui se chevauchent, deux à deux (les journées entières mises à part). */
export function clashes(meetings: Pick<Meeting, "id" | "start" | "end" | "allDay" | "title">[]): [typeof meetings[number], typeof meetings[number]][] {
  const timed = meetings.filter((m) => !m.allDay).sort((a, b) => a.start - b.start);
  const out: [typeof meetings[number], typeof meetings[number]][] = [];
  for (let i = 0; i < timed.length; i++) {
    for (let j = i + 1; j < timed.length && timed[j].start < timed[i].end; j++) out.push([timed[i], timed[j]]);
  }
  return out;
}

export function summaryOf(b: Pick<Brief, "needsYou" | "meetings" | "mail"> & { promises?: unknown[]; due?: unknown[] }): string {
  const parts: string[] = [];
  const n = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;
  if (b.needsYou.length) parts.push(n(b.needsYou.length, "chose à voir", "choses à voir"));
  if (b.promises?.length) parts.push(n(b.promises.length, "promesse à suivre", "promesses à suivre"));
  if (b.due?.length) parts.push(n(b.due.length, "promesse à tenir", "promesses à tenir"));
  if (b.mail.length) parts.push(n(b.mail.length, "mail important", "mails importants"));
  if (b.meetings.length) parts.push(`${n(b.meetings.length, "rendez-vous", "rendez-vous")} aujourd'hui`);
  return parts.join(", ");
}

/** La fiche du jour, d'après l'état gardé et ce qui attend dans la base. */
export async function compose(now = Date.now()): Promise<Brief> {
  const { zone } = await context();
  const state = await load();
  const { day } = wallClock(now, zone);
  const needsYou: BriefLine[] = [];

  const agents = new Map((await recordsOf("agent")).map((a) => [a.id, String(a.data.name ?? "")]));
  const titles = new Map((await recordsOf("conversation")).map((c) => [c.id, String(c.data.title ?? "")]));
  for (const m of await pendingAsks(now - ASKS_MS)) {
    const who = (typeof m.data.agentId === "string" && agents.get(m.data.agentId)) || "Orion";
    const title = titles.get(m.parent) || undefined;
    for (const a of (m.data.approvals as { id: string; state: string }[] | undefined) ?? []) {
      if (a.state === "pending") needsYou.push({ id: `ask:${m.id}:${a.id}`, kind: "approval", text: `${who} attend ton feu vert`, ...(title ? { detail: title } : {}), open: { conversationId: m.parent } });
    }
    for (const q of (m.data.questions as { id: string; state: string; question?: string }[] | undefined) ?? []) {
      if (q.state === "pending") needsYou.push({ id: `ask:${m.id}:${q.id}`, kind: "question", text: `${who} te pose une question`, detail: plain(q.question ?? "").slice(0, 200) || title, open: { conversationId: m.parent } });
    }
  }
  for (const s of await recordsOf("send")) {
    const d = s.data as { state?: string; createdAt?: number; conversationId?: string; previews?: { subject?: string; app?: string }[] };
    if ((d.state !== "pending" && d.state !== "late") || (d.createdAt ?? 0) < now - 86_400_000) continue;
    const p = d.previews?.[0];
    needsYou.push({ id: `send:${s.id}`, kind: "send", text: "Un envoi attend ton accord", ...(p?.subject || p?.app ? { detail: (p.subject || p.app)!.slice(0, 200) } : {}), ...(d.conversationId ? { open: { conversationId: d.conversationId } } : {}) });
  }

  // Les routines depuis la veille à 18 h : ce qui a tourné, et ce qui n'a pas abouti (« à voir »).
  const since = wallTime(shiftDay(day, -1), "18:00", zone);
  const routines: BriefRoutine[] = [];
  for (const r of await routineRecords()) {
    const d = r.data as { name?: string; lastRunAt?: number | null; lastOutcome?: BriefRoutine["outcome"] | null; missed?: { count: number; since: number } | null; conversationId?: string; state?: string };
    const name = String(d.name ?? "Routine");
    const where = d.conversationId ? { conversationId: d.conversationId } : {};
    if (d.lastRunAt && d.lastRunAt >= since && d.lastOutcome) {
      routines.push({ key: r.id, name, outcome: d.lastOutcome, at: d.lastRunAt, ...where });
      if (d.lastOutcome === "failed") needsYou.push({ id: `routine:${r.id}:${d.lastRunAt}`, kind: "routine", text: `${name} n'a pas abouti`, open: { routine: r.id } });
    }
    if (d.missed?.count && d.state === "scheduled") needsYou.push({ id: `routine:${r.id}:missed`, kind: "routine", text: `${name} n'a pas tourné`, open: { routine: r.id } });
    // Les routines sur événement (triggers.ts) : mise en pause toute seule (le disjoncteur), le plafond du jour atteint.
    const t = (r.data as { trigger?: { pausedReason?: string | null; pausedAt?: number | null; dayLimited?: boolean } }).trigger;
    if (t?.pausedReason === "loop") needsYou.push({ id: `routine:${r.id}:loop:${t.pausedAt ?? 0}`, kind: "routine", text: `${name} s'est mise en pause toute seule`, detail: "Elle partait trop souvent.", open: { routine: r.id } });
    if (t?.dayLimited && !needsYou.some((l) => l.id === `routines:day:${day}`)) {
      needsYou.push({ id: `routines:day:${day}`, kind: "routine", text: "Tes routines ont atteint leur plafond du jour", detail: "Les prochaines attendront demain matin.", open: { routine: r.id } });
    }
  }

  for (const w of await endedWaits(now - 86_400_000)) {
    const what = String((w.request as { wait?: { what?: string } }).wait?.what ?? "").slice(0, 200);
    needsYou.push({
      id: `wait:${w.id}`,
      kind: "wait",
      text: w.state === "arrived" ? "La réponse que tu attendais est arrivée" : "Toujours pas de réponse",
      ...(what ? { detail: what } : {}),
      open: { conversationId: w.conversationId },
    });
  }

  const midnight = wallTime(shiftDay(day, 1), "00:00", zone);
  const meetings = (state.meetingsDay === day ? state.meetings : []).filter((m) => m.end > now && m.start < midnight);
  for (const [a, b] of clashes(meetings)) {
    needsYou.push({ id: `clash:${a.id}:${b.id}`, kind: "clash", text: `Deux rendez-vous se chevauchent à\u00a0${hour(b.start, zone)}`, detail: `${a.title} et ${b.title}` });
  }
  for (const t of state.trouble) {
    needsYou.push({ id: `trouble:${t.app}:${t.account}`, kind: "reconnect", text: `Je n'arrive plus à lire ${APPS[t.app] ?? t.app}`, detail: t.account, open: { apps: t.app } });
  }

  const promises: BriefWait[] = (await promisesOf("proposed")).map((p) => ({
    id: p.id,
    agent: p.data.agentName,
    ...(p.data.agentId ? { agentId: p.data.agentId } : {}),
    what: p.data.what,
    ...(p.data.from ? { from: p.data.from } : {}),
    ...(p.data.until ? { until: untilAt(p.data.until, zone) } : {}),
    conversationId: p.conversationId,
    ...(titles.get(p.conversationId) ? { title: titles.get(p.conversationId) } : {}),
  }));
  const ongoing: BriefWait[] = (await openWaits())
    .sort((a, b) => a.untilAt - b.untilAt)
    .slice(0, ONGOING_SHOWN)
    .map((w) => {
      const req = w.request as { agent?: { name?: string }; wait?: { what?: string; from?: string } };
      return {
        id: w.id,
        agent: String(req.agent?.name ?? "Orion"),
        what: String(req.wait?.what ?? "").slice(0, 200),
        ...(req.wait?.from ? { from: req.wait.from } : {}),
        until: w.untilAt,
        conversationId: w.conversationId,
        ...(titles.get(w.conversationId) ? { title: titles.get(w.conversationId) } : {}),
      };
    });

  const dismissed = new Set(state.dismissed.map((d) => d.id));
  const kept = state.mail
    .filter((m) => m.at > now - MAIL_KEPT_MS && !dismissed.has(m.id))
    .sort((a, b) => b.at - a.at)
    .slice(0, MAIL_SHOWN);
  // La raison et « attend une réponse » restent au service ; le brouillon prêt vient avec le mail (drafts.ts).
  const drafts = await readyDrafts(kept.map((m) => m.id));
  const mail: BriefMail[] = kept.map(({ reason: _reason, needsReply: _reply, ...m }) => (drafts.has(m.id) ? { ...m, draft: drafts.get(m.id) } : m));
  // Les promesses du cerveau (brain.ts) : celles qui arrivent à échéance.
  const due = await duePromises(day);
  // Les rendez-vous proches ont leur préparation, et ceux dont le rappel est parti le disent (meetings.ts).
  // Ce que le rêve de nuit a retenu depuis la veille au soir (facts.ts) : n'ouvre pas la page, ne prévient pas.
  const learned = await learnedSince(since);
  // Les pages du cerveau que les mails du jour ont mises à jour cette nuit (brainMail.ts) : de même.
  const brain = await brainNightFor(since);
  const shown = { needsYou, meetings: await briefMeetings(meetings, mail, now, zone), mail, promises, due };
  return {
    day,
    zone,
    updatedAt: now,
    checkedAt: state.checkedAt,
    worth: needsYou.length + meetings.length + mail.length + promises.length + due.length > 0,
    summary: summaryOf(shown),
    ...shown,
    routines: routines.sort((a, b) => a.at - b.at),
    ongoing,
    ...(learned.length ? { learned } : {}),
    ...(brain ? { brain } : {}),
    sources: state.sources,
  };
}

/** « 2026-11-10 » ou « 2026-11-10T14:00 », à l'heure de l'utilisateur (9 h sans heure). */
function untilAt(until: string, zone: string): number | undefined {
  const m = /^(\d{4}-\d\d-\d\d)(?:T(\d\d:\d\d))?/.exec(until);
  if (!m) return undefined;
  const at = wallTime(m[1], m[2] ?? "09:00", zone);
  return Number.isFinite(at) ? at : undefined;
}

/** Écrit la fiche du jour si elle a changé (hors `updatedAt`), et retire celles d'il y a plus d'une semaine. */
export async function rebuild(now = Date.now()): Promise<Brief> {
  const brief = await compose(now);
  const before = (await record("brief", brief.day))?.data as Brief | null | undefined;
  const same = before && JSON.stringify({ ...before, updatedAt: 0 }) === JSON.stringify({ ...brief, updatedAt: 0 });
  const changes: Change[] = same ? [] : [{ kind: "brief", id: brief.day, data: brief, at: now }];
  if ((await load()).cleaned !== brief.day) {
    const oldest = shiftDay(brief.day, -BRIEFS_KEPT_DAYS);
    for (const r of await recordsOf("brief")) if (r.id < oldest) changes.push({ kind: "brief", id: r.id, data: null, at: now });
    await save({ ...(await load()), cleaned: brief.day });
  }
  if (changes.length) {
    const rev = await deps.serialize(() => force(SERVICE_DEVICE, changes));
    lastRev = rev;
    deps.broadcast(rev);
  }
  return same ? before! : brief;
}

// ---------------------------------------------------------------- La notification du matin

/** Le jour où prévenir maintenant (l'heure choisie passée depuis moins de 3 heures, pas encore prévenu), ou null. */
export function morningDue(at: string, notified: string | null, now: number, zone: string): string | null {
  const { day, minutes } = wallClock(now, zone);
  const [h, m] = at.split(":").map(Number);
  const due = h * 60 + m;
  return notified === day || minutes < due || minutes >= due + MORNING_WINDOW_MIN ? null : day;
}

async function morning(prefs: BriefPrefs, zone: string, now: number): Promise<void> {
  const state = await load();
  const day = morningDue(prefs.at, state.notified, now, zone);
  if (!day) return;
  // Une lecture fraîche avant de prévenir, si la dernière date de plus de 10 minutes. Ratée (compte.orionspace.app
  // injoignable), on prévient quand même avec ce qu'on sait : la journée, les rendez-vous.
  if (now - (state.checkedAt ?? 0) > 10 * 60_000) await check(now).catch((e: unknown) => console.error("Brief : lecture ratée avant le matin :", (e as Error).message));
  const brief = await rebuild(now);
  await save({ ...(await load()), notified: day });
  if (brief.worth) void notify({ id: `brief:${day}`, open: "brief", title: "Ton brief du jour", body: brief.summary });
}

// ---------------------------------------------------------------- Ce que demandent les apps

async function enabled(): Promise<void> {
  if (!(await context()).prefs.enabled) throw new HttpError(409, "Le brief du matin n'est pas activé.");
}

/** « Mettre à jour » : relit les mails et l'agenda (au plus toutes les 2 minutes), puis refait la fiche. */
export async function refreshBrief(now = Date.now()): Promise<Brief> {
  await enabled();
  if (now - ((await load()).checkedAt ?? 0) >= REFRESH_MS) await check(now);
  return rebuild(now);
}

/** « Ignorer » : le mail sort du brief, et son expéditeur compte moins pendant 14 jours. */
export async function dismissBrief(item: string, now = Date.now()): Promise<Brief> {
  await enabled();
  const state = await load();
  const mail = state.mail.find((m) => m.id === item);
  if (!mail) throw new HttpError(404, "Ce mail n'est plus dans le brief.");
  await save({ ...state, dismissed: [...state.dismissed.filter((d) => d.id !== item), { id: item, address: mail.address, at: now }] });
  return rebuild(now);
}

/** « Jeter » un brouillon (drafts.ts) : il s'efface, et ce mail n'en aura plus. */
export async function discardDraft(item: string, now = Date.now()): Promise<Brief> {
  await enabled();
  if ((await dropBriefDraft(item)) === "missing") throw new HttpError(404, "Ce brouillon n'est plus dans le brief.");
  return rebuild(now);
}

/**
 * Les mails que le brief a retenus depuis `since` (jugés importants par Jev), sauf ceux que l'utilisateur a ignorés :
 * ce que lit la nuit pour remplir le cerveau (brainMail.ts), sans relire la boîte.
 */
export async function keptMail(since: number): Promise<BriefMail[]> {
  const state = await load();
  const dismissed = new Set(state.dismissed.map((d) => d.id));
  return state.mail.filter((m) => m.at >= since && !dismissed.has(m.id)).sort((a, b) => a.at - b.at);
}

/** Le cerveau a changé (« Fait » sur une promesse) : la fiche du jour suit tout de suite, si le brief est allumé. */
export async function rebuildIfOn(now = Date.now()): Promise<void> {
  if (briefAvailable() && (await context()).prefs.enabled) await rebuild(now);
}

/** Pour les tests : l'état oublié, comme au démarrage. */
export function resetBriefCache(): void {
  cached = null;
  lastRev = -1;
  lastBuild = 0;
  lastAttempt = 0;
  lastDrafts = 0;
}

