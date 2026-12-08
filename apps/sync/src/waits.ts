/**
 * Les attentes (ticket 12, version courte) : un agent qui vient de faire quelque chose dont la réponse arrivera plus
 * tard par mail (une candidature, une réclamation) le dit d'un bloc ```orion-wait``` à la fin de sa réponse ; l'app le
 * confie au service (`POST /orion/v1/waits`), avec la consigne et la session de l'agent, comme ses sous-tâches. Le
 * service surveille les boîtes Gmail de l'utilisateur sans faire travailler l'agent (mail.ts), et le relance dans la
 * même conversation quand la réponse arrive, ou à la date limite si rien n'est venu (groups.ts, `followUp`), avec une
 * notification. Une attente sans expéditeur est un simple rendez-vous : l'agent reprend à la date dite.
 *
 * - **Chercher** : la lecture commune des boîtes avec les routines sur événement (mail.ts, `watchMail`) : une recherche
 *   par boîte pour toutes les attentes ouvertes et toutes les routines qui écoutent les mails, toutes les 30 minutes
 *   (`WAITS_CHECK_MS`, 10 quand une routine écoute), seulement quand il y en a ; les dates limites, chaque minute.
 * - **Reconnaître** : un mail de l'expéditeur attendu, arrivé après l'attente. Jev (jev.ts, `JEV_WAITS=on`) écarte ce
 *   qui n'est pas la réponse attendue (un accusé de réception automatique, une lettre d'information du même
 *   expéditeur) ; sans Jev, l'expéditeur suffit.
 * - **L'état** s'écrit sur la réponse de l'agent (`waits`), pour la ligne « J'attends… » des apps, et « Annuler ».
 * - **Pas de doublon** : une attente nouvelle remplace celles, plus anciennes, du même agent dans la même conversation
 *   qui attendent la même chose (le même expéditeur, ou la même chose dite pareil) : l'agent qui repose son attente
 *   en change la date ou la suite, il ne la double pas (`replaced`).
 * - **Ce qui est en cours** : la liste des attentes ouvertes de tous les agents va à la fin de la consigne de chaque
 *   run (guard.ts, `setOngoing`), pour qu'Orion sache où en sont les affaires de l'utilisateur, et dans le brief.
 * - **Les réponses du service** : un tour de groupe mené par le service, ou une relance (groups.ts), n'a pas d'app pour
 *   confier son bloc : le service le pose lui-même (`noticeServiceWaits`, fonction « waits-led »), et l'arrivée relance
 *   le membre dans le groupe.
 */
import { askJev, jevMode } from "./jev.ts";
import { addWait, endWait, force, openWaits, openWaitsIn, record, sawMail, waitById, waitsOfMessage, type WaitRow } from "./db.ts";
import { devicesAvailable } from "./auth.ts";
import { HttpError } from "./errors.ts";
import { followUp, type Member } from "./groups.ts";
import { ONGOING_HEAD, setOngoing } from "./guard.ts";
import { keyOf } from "./lessons.ts";
import { fromSender, mailAvailable, senderOf, watchMailFor, type Mail } from "./mail.ts";
import { offsetAt, zoneOf } from "./routines.ts";
import { MASTER } from "./trust.ts";

const SERVICE_DEVICE = "orion-sync";
const CHECK_MS = Number(process.env.WAITS_CHECK_MS ?? 30 * 60_000);
const TICK_MS = Number(process.env.WAITS_TICK_MS ?? 60_000);
const MAX_DAYS = 90;
const DEFAULT_DAYS = 21;
/** Jev juge le mail : à partir de cette probabilité, c'est la réponse attendue. */
const ANSWER_FROM = 0.5;
/** Au plus 15 lignes « en cours » dans la consigne : les plus proches d'abord. */
const ONGOING_SHOWN = 15;

type Named = { id: string; name: string };
/** Ce que l'agent a écrit dans son bloc ```orion-wait```. */
export type WaitInput = { what: string; from?: string; until?: string; then: string };
export type WaitRequest = {
  id: string;
  conversationId: string;
  messageId: string;
  kind: "direct" | "group";
  title: string;
  sessionId: string;
  agent: { id?: string; name: string; instructions: string; profile?: string };
  names?: Named[];
  wait: WaitInput;
};
/** Ce que les apps montrent, sur la réponse de l'agent. */
export type WaitState = {
  id: string;
  what: string;
  from?: string;
  until: number;
  state: WaitRow["state"];
  endedAt?: number;
  mail?: { from: string; subject: string; at: number };
};

type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps;

export function waitsAvailable(): boolean {
  return devicesAvailable() && mailAvailable() && (process.env.WAITS ?? "on").trim().toLowerCase() !== "off";
}

export function startWaits(next: Deps): void {
  deps = next;
  if (!waitsAvailable()) return;
  // Les mails : la lecture commune avec les routines (mail.ts) ; les dates limites, ici, chaque minute.
  watchMailFor("waits", mailWatcher);
  const tick = () => {
    void check()
      .catch((e: unknown) => console.error("Attentes :", e))
      .finally(() => setTimeout(tick, TICK_MS).unref());
  };
  setTimeout(tick, Math.min(TICK_MS, 10_000)).unref();
  void refreshOngoing();
}

// ---------------------------------------------------------------- Ce que l'app confie

/** L'expéditeur et sa comparaison vivent dans mail.ts, avec la lecture commune des boîtes (ticket 49). */
export { fromSender, senderOf };

/** La date limite : « 2026-11-26 » (à 9 h, à l'heure de l'utilisateur) ou « 2026-11-26T14:30 ». Sans date : dans 3 semaines. */
export function untilOf(until: string | undefined, zone: string, now: number): number {
  if (!until) return now + DEFAULT_DAYS * 86_400_000;
  const m = /^(\d{4}-\d\d-\d\d)(?:T(\d\d:\d\d))?/.exec(until.trim());
  if (!m) throw new HttpError(400, "Une date limite comme 2026-11-26.");
  const wall = `${m[1]}T${m[2] ?? "09:00"}`;
  const at = Date.parse(`${wall}:00${offsetAt(wall, zone)}`);
  if (!Number.isFinite(at) || at < now + 60_000) throw new HttpError(400, "La date limite est déjà passée.");
  if (at > now + MAX_DAYS * 86_400_000) throw new HttpError(400, `Une attente dure ${MAX_DAYS} jours au plus.`);
  return at;
}

/**
 * Les boîtes des grands fournisseurs : « jean@gmail.com » et « paul@gmail.com » sont deux personnes, alors que
 * « rh@hexa.com » et « hexa.io » sont la même organisation.
 */
const PUBLIC_MAIL = new Set(["gmail", "googlemail", "outlook", "hotmail", "live", "msn", "yahoo", "icloud", "me", "mac", "proton", "protonmail", "pm", "aol", "gmx", "yandex", "zoho", "orange", "wanadoo", "free", "laposte", "sfr", "neuf", "bbox"]);
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "gouv", "ac", "edu"]);

/** De qui vient la réponse : l'organisation (« basikon » pour basikon.com et rh@basikon.io), ou l'adresse d'une personne. */
export function senderKey(from: string | undefined): string | undefined {
  if (!from) return undefined;
  const at = from.lastIndexOf("@");
  const labels = from.slice(at + 1).split(".");
  const org = labels.length >= 3 && labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? labels.at(-3)! : labels.at(-2)!;
  return at > 0 && PUBLIC_MAIL.has(org) ? from : org;
}

/** Deux attentes de la même chose : le même expéditeur, ou, sans expéditeur, la même chose dite pareil. */
export function sameWait(a: WaitInput, b: WaitInput): boolean {
  if (keyOf(a.what) === keyOf(b.what)) return true;
  const ka = senderKey(a.from);
  return ka !== undefined && ka === senderKey(b.from);
}

export async function registerWait(req: WaitRequest, now = Date.now()): Promise<WaitState[]> {
  const what = req.wait.what.trim().slice(0, 200);
  const then = req.wait.then.trim().slice(0, 1000);
  if (!what || !then) throw new HttpError(400, "Dis ce que l'agent attend, et ce qu'il fera ensuite.");
  const from = req.wait.from === undefined || req.wait.from === "" ? undefined : senderOf(req.wait.from);
  if (req.wait.from && !from) throw new HttpError(400, "L'expéditeur attendu : un domaine ou une adresse.");
  if (!from && !req.wait.until) throw new HttpError(400, "Sans expéditeur, il faut une date.");
  const zone = zoneOf((await record("profile", "me"))?.data) ?? "Europe/Paris";
  const untilAt = untilOf(req.wait.until, zone, now);
  const request = { ...req, wait: { what, then, ...(from ? { from } : {}), ...(req.wait.until ? { until: req.wait.until } : {}) } };
  if (await addWait({ id: req.id, conversationId: req.conversationId, messageId: req.messageId, request, createdAt: now, untilAt })) {
    await replaceOlder(request, now);
    void refreshOngoing();
  }
  return show(req.conversationId, req.messageId);
}

/** L'agent repose une attente qu'il avait déjà dans cette conversation : la nouvelle remplace l'ancienne. */
async function replaceOlder(req: WaitRequest, now: number): Promise<void> {
  const agent = req.agent.id ?? req.agent.name;
  for (const w of await openWaitsIn(req.conversationId)) {
    const old = w.request as WaitRequest;
    if (w.messageId === req.messageId || w.createdAt > now || (old.agent.id ?? old.agent.name) !== agent || !sameWait(old.wait, req.wait)) continue;
    if (await endWait(w.id, "replaced")) await show(w.conversationId, w.messageId);
  }
}

// ---------------------------------------------------------------- Les réponses que le service écrit lui-même

/** Les blocs ```orion-wait``` d'une réponse, dans l'ordre : la même lecture que l'app (apps/desktop/src/shared/waits.ts). */
export function waitBlocks(text: string): WaitInput[] {
  const found: WaitInput[] = [];
  for (const match of text.matchAll(/```orion-wait\s*\n([\s\S]*?)```/g)) {
    try {
      const raw = JSON.parse(match[1]) as Record<string, unknown>;
      const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : undefined);
      const what = str(raw.what, 400);
      const then = str(raw.then, 2000);
      const from = str(raw.from, 200);
      const until = str(raw.until, 40);
      if (what && then) found.push({ what, then, ...(from ? { from } : {}), ...(until ? { until } : {}) });
    } catch {
      /* un bloc mal formé : ignoré, comme dans l'app */
    }
  }
  return found;
}

/** Où la réponse a été écrite, et par qui : de quoi relancer l'agent au même endroit. */
export type ServiceReplyPlace = { conversationId: string; kind: "direct" | "group"; title: string; sessionId: string; member: Member; names: Named[] };

/**
 * Une réponse que le service a menée lui-même (un tour de groupe, ou une relance : groups.ts, `groupReply` et `resume`) :
 * aucune app ne confie ses blocs ```orion-wait```, alors le service les pose lui-même, avec la consigne qu'il a déjà
 * pour ce membre. À l'arrivée, `wake` le relance au même endroit (dans le groupe, avec ce qui s'y est dit depuis). Les
 * identifiants sont ceux que donnerait l'app (`<réponse>:<n>`) : la même attente confiée deux fois n'en fait qu'une.
 * Une attente refusée (date passée, expéditeur illisible) va dans les logs du service, la réponse reste telle quelle.
 */
export async function noticeServiceWaits(reply: { id: string; text: string }, place: ServiceReplyPlace): Promise<void> {
  if (!deps || !waitsAvailable()) return;
  const { member } = place;
  for (const [i, wait] of waitBlocks(reply.text).entries()) {
    try {
      await registerWait({
        id: `${reply.id}:${i}`,
        conversationId: place.conversationId,
        messageId: reply.id,
        kind: place.kind,
        title: place.title,
        sessionId: place.sessionId,
        agent: { ...(member.id ? { id: member.id } : {}), name: member.name || "Orion", instructions: member.instructions, ...(member.profile ? { profile: member.profile } : {}) },
        names: place.names.map(({ id, name }) => ({ id, name })),
        wait,
      });
    } catch (e) {
      console.error(`Attente de la réponse ${reply.id} :`, (e as Error).message);
    }
  }
}

export async function cancelWait(id: string): Promise<WaitState[]> {
  const row = await waitById(id);
  if (!row) throw new HttpError(404, "Cette attente n'existe plus.");
  await endWait(id, "cancelled");
  void refreshOngoing();
  return show(row.conversationId, row.messageId);
}

// ---------------------------------------------------------------- Ce qui est en cours

const shortDay = (at: number, zone: string) => new Intl.DateTimeFormat("fr-FR", { timeZone: zone, day: "numeric", month: "short" }).format(at);

/**
 * Ce que chaque run reçoit à la fin de sa consigne : les attentes ouvertes de tous les agents, les plus proches
 * d'abord. Vide quand il n'y en a pas. `titles` : le titre de chaque conversation.
 */
export function ongoingNote(open: WaitRow[], titles: Map<string, string>, zone: string): string {
  if (open.length === 0) return "";
  const sorted = [...open].sort((a, b) => a.untilAt - b.untilAt);
  const lines = sorted.slice(0, ONGOING_SHOWN).map((w) => {
    const { agent, wait } = w.request as WaitRequest;
    const title = titles.get(w.conversationId);
    const where = title ? ` · conversation « ${title.slice(0, 80)} »` : "";
    return wait.from
      ? `- ${agent.name} attend ${wait.what} · un mail de ${wait.from} · jusqu'au ${shortDay(w.untilAt, zone)}${where}`
      : `- ${agent.name} reprend le ${shortDay(w.untilAt, zone)} : ${wait.what}${where}`;
  });
  if (sorted.length > ONGOING_SHOWN) lines.push(`- et ${sorted.length - ONGOING_SHOWN} autres.`);
  return [
    `${ONGOING_HEAD} : ce que ses agents (toi compris) attendent ou ont promis de reprendre. Le service relance l'agent dans sa conversation quand la réponse arrive, ou à la date dite. Sers-t'en quand l'utilisateur te demande où en sont ses affaires.`,
    "Ne repose pas de bloc orion-wait pour une chose de cette liste : pour en changer la date ou la suite, écris-en un nouveau dans la même conversation, il remplace l'ancien.",
    ...lines,
  ].join("\n");
}

/** Refait la liste « en cours » de la consigne, après chaque changement. */
export async function refreshOngoing(): Promise<void> {
  try {
    const open = await openWaits();
    const ids = new Set(open.map((w) => w.conversationId));
    const titles = new Map<string, string>();
    for (const id of ids) {
      const title = ((await record("conversation", id))?.data as { title?: unknown } | null | undefined)?.title;
      if (typeof title === "string" && title.trim()) titles.set(id, title.trim());
    }
    const zone = zoneOf((await record("profile", "me"))?.data) ?? "Europe/Paris";
    setOngoing(ongoingNote(open, titles, zone));
  } catch (e) {
    console.error("Attentes : la liste en cours n'a pas pu se refaire :", (e as Error).message);
  }
}

/** L'état des attentes d'une réponse, écrit sur elle (`waits`) pour les apps. */
async function show(conversationId: string, messageId: string): Promise<WaitState[]> {
  const states = (await waitsOfMessage(messageId)).map((w): WaitState => {
    const wait = (w.request as WaitRequest).wait;
    const mail = w.mail as Mail | null;
    return {
      id: w.id,
      what: wait.what,
      ...(wait.from ? { from: wait.from } : {}),
      until: w.untilAt,
      state: w.state,
      ...(w.endedAt ? { endedAt: w.endedAt } : {}),
      ...(mail ? { mail: { from: mail.from, subject: mail.subject, at: mail.at } } : {}),
    };
  });
  const rev = await deps.serialize(async () => {
    const m = (await record("message", messageId))?.data as Record<string, unknown> | null | undefined;
    if (!m) return null;
    m.waits = states;
    return force(SERVICE_DEVICE, [{ kind: "message", id: messageId, parent: conversationId, data: m, at: Date.now() }]);
  });
  if (rev !== null) deps.broadcast(rev);
  return states;
}

// ---------------------------------------------------------------- Surveiller

async function check(now = Date.now()): Promise<void> {
  for (const w of await openWaits()) {
    if (w.untilAt <= now && (await endWait(w.id, "expired"))) await wake(w, "expired");
  }
}

/** Les attentes d'un mail encore ouvertes. */
async function mailWaits(now = Date.now()): Promise<WaitRow[]> {
  return (await openWaits()).filter((w) => (w.request as WaitRequest).wait.from && w.untilAt > now);
}

/**
 * Ce que les attentes demandent à la lecture commune des boîtes (mail.ts, `watchMail`) : un mail de chaque expéditeur
 * attendu, depuis la plus ancienne, toutes les 30 minutes (10 quand une routine écoute aussi les mails).
 */
const mailWatcher = {
  wants: async () => {
    const waits = await mailWaits();
    if (waits.length === 0) return null;
    const senders = [...new Set(waits.map((w) => (w.request as WaitRequest).wait.from!))];
    return { terms: senders.map((s) => `from:${s}`), since: Math.min(...waits.map((w) => w.createdAt)), every: CHECK_MS };
  },
  seen: async (mails: Mail[]) => checkMail(await mailWaits(), mails),
};

/**
 * Un mail reçu à l'adresse d'un agent (courrier.ts, ticket 50), dont l'expéditeur est vérifié : il réveille l'attente de
 * cet agent qui l'espérait, avec la même comparaison d'expéditeur que pour Gmail, tout de suite au lieu de 30 minutes
 * plus tard. Les attentes des autres agents ne le voient pas : ce n'est pas leur courrier.
 */
export async function agentMailArrived(agentId: string, m: Mail): Promise<void> {
  if (!deps || !waitsAvailable()) return;
  const mine = (await mailWaits()).filter((w) => ((w.request as WaitRequest).agent.id || MASTER) === agentId);
  await checkMail(mine, [m]);
}

async function checkMail(waits: WaitRow[], mails: Mail[]): Promise<void> {
  if (waits.length === 0) return;
  for (const w of waits) {
    const req = w.request as WaitRequest;
    const fresh = mails.filter((m) => !w.seen.includes(m.id) && fromSender(m, req.wait.from!, w.createdAt));
    if (fresh.length === 0) continue;
    await sawMail(w.id, fresh.map((m) => m.id));
    for (const m of fresh) {
      if (!(await isAnswer(req.wait.what, m))) continue;
      if (await endWait(w.id, "arrived", m)) await wake(w, "arrived", m);
      break;
    }
  }
}

/** Jev : ce mail est-il la réponse attendue, pas un accusé de réception automatique ou une lettre d'information ? */
export async function isAnswer(what: string, m: Mail): Promise<boolean> {
  if (jevMode("waits") === "off") return true;
  try {
    const asked = await askJev(
      { awaited: what, email: { from: m.from, subject: m.subject, preview: m.preview } },
      {
        answer: {
          type: "noul",
          instructions:
            "The user is waiting for `awaited`. Is `email` that: an answer, a decision or a real update about it, written by a person or the organisation? " +
            "No for an automatic receipt confirmation (« nous avons bien reçu »), a newsletter, an ad, or a message about something else from the same sender.",
        },
      },
    );
    const p = asked.answers.answer?.type === "noul" ? asked.answers.answer.noul : 1;
    return p >= ANSWER_FROM;
  } catch {
    return true;
  }
}

// ---------------------------------------------------------------- Relancer l'agent

const day = (at: number, zone: string) => new Intl.DateTimeFormat("fr-FR", { timeZone: zone, weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(at);

/** Ce que l'agent reçoit pour reprendre. */
export function wakeText(req: WaitRequest, outcome: "arrived" | "expired", createdAt: number, zone: string, m?: Mail): string {
  const { what, then, from } = req.wait;
  if (outcome === "arrived" && m) {
    return [
      `[Orion] Ce que tu attendais est arrivé : ${what}.`,
      `Un mail de ${m.from}, reçu ${day(m.at, zone)}, dans la boîte ${m.account} : « ${m.subject} »`,
      m.preview ? `Début : ${m.preview}` : "",
      `Ce que tu avais prévu : ${then}`,
      "Lis-le en entier si besoin, puis donne la suite à l'utilisateur.",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (!from) return [`[Orion] C'est le moment prévu : ${what}.`, `Ce que tu avais prévu : ${then}`].join("\n");
  return [
    `[Orion] Date limite atteinte : ${what} n'est pas arrivé (attendu depuis ${day(createdAt, zone)}).`,
    `Ce que tu avais prévu dans ce cas : ${then}`,
    "Dis-le à l'utilisateur en une ou deux phrases et propose la suite.",
  ].join("\n");
}

async function wake(w: WaitRow, outcome: "arrived" | "expired", m?: Mail): Promise<void> {
  const req = w.request as WaitRequest;
  void refreshOngoing();
  await show(w.conversationId, w.messageId);
  const zone = zoneOf((await record("profile", "me"))?.data) ?? "Europe/Paris";
  const member: Member = { id: req.agent.id ?? "", name: req.agent.name, role: "", instructions: req.agent.instructions, profile: req.agent.profile };
  followUp(undefined, {
    conversationId: req.conversationId,
    kind: req.kind,
    title: req.title,
    member,
    sessionId: req.sessionId,
    names: req.names ?? [],
    since: Date.now(),
    input: wakeText(req, outcome, w.createdAt, zone, m),
    relaunch: "wait",
    started: () => {},
  });
}
