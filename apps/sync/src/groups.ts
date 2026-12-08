/**
 * Les tours de parole des groupes, menés par le service plutôt que par chaque appareil : le même déroulé sur le Mac
 * et l'iPhone, qui l'affichent par la synchro. Hermes reste le moteur de chaque agent.
 *
 * Après un message de l'utilisateur dans un groupe :
 * 1. Qui participe : les agents @mentionnés (ou l'auteur du message auquel il répond) ; sinon, en mode libre, une
 *    courte tâche note la pertinence de chaque membre, et seuls ceux qui dépassent le seuil participent, au plus 4.
 *    Personne si le message n'appelle pas de réponse (« ok », « merci »). En mode « mentions » : Orion seul.
 * 2. Concertation : à plusieurs, chacun donne en privé son apport au mieux placé, en voyant ceux d'avant
 *    (ou PASS). L'utilisateur la voit repliée sous la réponse (`deliberation`).
 * 3. Réponse : le mieux placé répond seul, au nom du groupe, avec ce que les autres ont apporté.
 * Tout s'écrit dans la base comme les modifications d'un appareil (`SERVICE_DEVICE`), au fil de l'eau.
 * « Réessayer » sur une réponse qui n'a pas abouti (`retry`) : le tour recommence pour le même message, et la nouvelle
 * réponse s'écrit dans la même bulle.
 * Les clés de Hermes et des profils sont celles que garde le service (`keyFor`, auth.ts). Celles qu'envoie encore une
 * app d'avant les comptes ne servent qu'en secours : en mémoire le temps du tour, jamais écrites.
 *
 * Un agent qui lance des sous-tâches en arrière-plan (delegate_task) les voit suivies par delegations.ts ; à leur
 * retour, il reprend la main ici (`followUp`), dans un groupe comme dans une conversation directe, à la suite des tours.
 */
import { randomUUID } from "node:crypto";
import { answeredIn, deadline, readable, register, type AnsweredBy, type Outcome } from "./actions.ts";
import { keyFor } from "./auth.ts";
import { relayed } from "./engines.ts";
import { afterTurn, cancelBusyIn, startBusy } from "./busy.ts";
import { directive, heldIntro, namedIn, rememberHeld, stateOf, type GroupState } from "./holds.ts";
import { isCronTool, linkCrons } from "./crons.ts";
import { force, messagesOf, record, recordsOf, unfinished, write, type Change } from "./db.ts";
import { memoryAfter, memoryBefore, photoOf } from "./memoryJournal.ts";
import { launchedIn, watchDelegation, type Delegation } from "./delegations.ts";
import { AgentError, Hermes, HERMES_URL, type HermesEvent, type HermesRun, type RunInput } from "./hermes/api.ts";
import { jevMode, jevTriage, noteJev, type Decision, type TriageLine } from "./jev.ts";
import { ackReaction, autoReactionNote, reactionNote, withAgentReaction, type Reaction } from "./reactions.ts";
import { notify, plain } from "./push.ts";
import { log } from "./journal.ts";
import { noticeServiceWaits } from "./waits.ts";
import { commandWord, decide as trustDecide, MASTER as TRUST_MASTER, ruleText, trustAvailable, type Decision as TrustDecision } from "./trust.ts";

/** L'« appareil » sous lequel le service écrit. */
export const SERVICE_DEVICE = "orion-sync";

/** Pertinence minimale (0 à 1) pour participer. */
const THRESHOLD = 0.6;
const MAX_SPEAKERS = 4;
/** Messages au plus dans ce qu'on envoie à un agent qui découvre la conversation. */
const TRANSCRIPT_LIMIT = 30;
/** Messages récents montrés pour juger de la pertinence. */
const CONTEXT = 6;
const TRIAGE_WAIT_MS = 30_000;
const POLL_MS = 2500;
/** Pendant une réponse, une écriture au plus toutes les 700 ms. */
const FLUSH_MS = 700;
/** Images d'un tour, en caractères base64 (Hermes refuse les requêtes de plus de 10 Mo). */
const IMAGE_BUDGET = 7_000_000;
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);

type Usage = { input?: number; output?: number; cacheRead?: number };
/** `unknown` : la réponse s'est arrêtée avant que l'étape dise son résultat. */
type Tool = { id: string; tool: string; preview?: string; status: "running" | "done" | "error" | "unknown"; durationS?: number };
type Approval = {
  id: string;
  requestId?: string;
  generation?: number;
  detail: string;
  choices?: string[];
  state: "pending" | "sending" | "answered" | "failed";
  answer?: string;
  error?: string;
  /** Réglée depuis l'écran verrouillé d'un iPhone ou d'un iPad (actions.ts), et lequel. */
  via?: "lockscreen";
  deviceName?: string;
  /** Réglée par le service (ticket 7) : le niveau de l'agent ou une autorisation, et ce que la ligne en dit. */
  by?: "trust" | "grant";
  rule?: string;
  label?: string;
};
/** Ce que le service écrit sur une approbation qu'il règle lui-même (ticket 7, trust.ts). */
type TrustBy = { by: "trust" | "grant"; rule: string; label: string };
/** Question de l'agent (outil clarify de Hermes) : apps/desktop/src/shared/types.ts, Question. */
type Question = {
  id: string;
  requestId?: string;
  generation?: number;
  question: string;
  choices: string[];
  multiple?: boolean;
  state: "pending" | "sending" | "answered" | "failed" | "closed";
  answer?: string;
  error?: string;
  via?: "lockscreen";
  deviceName?: string;
};
type Contribution = { agentId: string; text: string; status: "running" | "done" | "passed" | "error" };
type Status = "running" | "done" | "error" | "stopped" | "passed";

/** Un message d'Orion (apps/desktop/src/shared/types.ts, ChatMessage), pour ce qui sert ici. */
export type Message = {
  id: string;
  role: "user" | "assistant";
  agentId?: string;
  text: string;
  createdAt: number;
  runId?: string;
  profile?: string;
  status?: Status;
  interim?: string;
  tools?: Tool[];
  approvals?: Approval[];
  questions?: Question[];
  error?: string;
  usage?: Usage;
  durationMs?: number;
  attachments?: { name: string }[];
  delivery?: "steered" | "queued";
  triage?: { state: "choosing" } | { state: "done"; agentIds: string[]; why?: string; lead?: string };
  replyTo?: { messageId: string; agentId?: string; excerpt: string };
  deliberation?: Contribution[];
  onServer?: boolean;
  delegations?: Delegation[];
  /** Écrit par le service : le résultat d'une tâche planifiée de l'agent (crons.ts), ou d'une routine sur événement (triggers.ts). */
  reminder?: { jobId: string; name: string; key?: string; outcome?: string };
  /** Un passage d'une routine sur événement : la ligne au-dessus (« Un mail de … est arrivé »), triggers.ts. */
  fired?: { kind: string; text: string; count: number };
  /** Un moteur de secours a fait la réponse (engines.ts). */
  relayed?: true;
  /** Tous les moteurs étaient saturés : le tour repart tout seul (busy.ts, ticket 21). */
  busy?: { since: number; attempt: number; next?: number; device?: string; end?: "gaveUp" | "cancelled" };
  /**
   * « stop @Léa », « reprends @Léa », « stop » : ce que le message a fait, au lieu d'aller aux agents (holds.ts).
   * `kept` : le message répond à un membre en pause, il lui est gardé pour son retour (les autres destinataires
   * répondent) ; `first` : la première fois de cette pause, l'app explique comment le faire revenir.
   */
  hold?: { action: "held" | "released" | "stopped" | "kept"; agentIds: string[]; first?: true };
  /** Une réponse que le service a relancée seul (`resume`) : personne ne vient de la demander (review.ts, ticket 42). */
  relaunch?: Relaunch;
  /** Les réactions posées sans rien écrire (reactions.ts) : celle de l'utilisateur sur une réponse, celle d'un agent sur un message. */
  reactions?: Reaction[];
};

/** Ce qui relance l'agent : une attente qui aboutit, ses sous-tâches revenues, une mission. */
export type Relaunch = "wait" | "delegation" | "mission" | "other";

/**
 * Un membre du tour, avec sa consigne (calculée par l'app) et son profil dédié s'il en a un. `key` : la clé de ce
 * profil, qu'envoie encore une app d'avant les comptes (en secours, si le service ne l'a pas). Les membres d'un autre
 * groupe mentionné y viennent en invités.
 */
export type Member = { id: string; name: string; role: string; master?: boolean; profile?: string; key?: string; instructions: string };

/** Un agent par son nom, pour dire qui a écrit quoi. */
type Named = { id: string; name: string };

export type Conversation = {
  id: string;
  title: string;
  sessionId: string;
  sessions?: Record<string, string>;
  mode?: "round" | "mentions";
  maxTurns?: number;
  updatedAt: number;
  [key: string]: unknown;
};

export type TurnRequest = {
  /** La conversation sans ses messages, telle que l'app l'a. */
  conversation: Conversation;
  /** Le message de l'utilisateur, tel que l'app l'a publié. */
  user: Message;
  members: Member[];
  /** Les autres agents de l'utilisateur : ceux qui sont venus en invités ont parlé dans le groupe, on les nomme. */
  others?: Named[];
  /** Les membres à qui le message s'adresse (@mentions, ou l'auteur du message auquel il répond). */
  addressed: string[];
  /** Images (data URL) et textes des pièces jointes du message. */
  payload: { images: string[]; documents: string[] };
  /** « Réessayer » : la réponse en échec (ou interrompue) que ce tour remplace, sous le même identifiant. */
  retry?: string;
};

type Turn = TurnRequest & { token?: string };
type Payload = TurnRequest["payload"];

/**
 * Les sous-tâches d'un agent sont revenues (delegations.ts) : il reprend la main dans la conversation, seul, pour donner
 * la suite qu'il avait annoncée. Dans une conversation directe aussi : c'est alors le service qui mène cette réponse.
 */
export type FollowUp = {
  conversationId: string;
  kind: "direct" | "group";
  title: string;
  /** L'agent (`id` vide : l'assistant d'une conversation libre). */
  member: Member;
  sessionId: string;
  names: Named[];
  /** Quand les résultats sont arrivés : une réponse de l'agent depuis les a déjà eus (Hermes les joint au message suivant). */
  since: number;
  /** Ce que l'agent reçoit pour reprendre, à la place du retour des sous-tâches (une attente qui aboutit, waits.ts). */
  input?: string;
  /** Sa réponse vient d'être créée. */
  started: (replyId: string) => void;
  /**
   * Sa réponse est finie (null : il n'a pas été relancé, la conversation a été supprimée). Une mission s'y fie.
   * `shown` : la réponse a été écrite dans la conversation (toujours, sauf un passage retenu, `hold`).
   */
  ended?: (reply: Message | null, shown: boolean) => void;
  /** Pas de notification à la fin : le travail d'une mission, dont le compte rendu, lui, en aura une. */
  quietly?: boolean;
  /** Fusionné dans la réponse créée : un passage de routine y porte `reminder` et `fired` (triggers.ts). */
  mark?: Partial<Message>;
  /**
   * Un passage de routine sur événement (triggers.ts) : il part dans sa propre session, sans le fil de la conversation
   * ni ce que l'agent y a dit depuis. Sa réponse n'est écrite qu'à la fin, ou dès qu'elle a besoin de l'utilisateur (un
   * feu vert, une question). À la fin, un texte [SILENT] (rien à dire) n'écrit rien et ne prévient pas ; un échec qui
   * n'a rien montré n'écrit rien non plus : `ended` le reçoit (`shown` false) et le dit à sa façon.
   */
  hold?: boolean;
  /** Ce qui le relance, noté sur sa réponse (`relaunch`) : un envoi de cette réponse ne part jamais sans fenêtre. */
  relaunch?: Relaunch;
  /** Le membre revient de sa pause (« reprends @Léa », « Reprendre ») : il répond aux messages qui l'attendaient. */
  held?: true;
};

/** Un passage qui n'a rien à dire : [SILENT] en première ou en dernière ligne, ou rien du tout (comme answerOf, crons.ts). */
export function isSilent(text: string): boolean {
  const lines = text.trim().split("\n");
  return !text.trim() || [lines[0], lines.at(-1)].some((l) => l?.trim() === "[SILENT]");
}

type Current = { member: Member; client: Hermes; runId: string; reply: Message; flush: () => Promise<void>; stop: () => void };
/** `interrupted` : arrêté parce que le service s'arrête, pas par l'utilisateur. */
type Job = {
  conversationId: string;
  cancelled: boolean;
  interrupted?: boolean;
  waiting: Turn[];
  followUps: (FollowUp & { token?: string })[];
  current?: Current;
};

type Deps = {
  hermesUrl: string;
  /** Les écritures passent l'une après l'autre (`server.ts`), puis sont annoncées aux appareils. */
  serialize: <T>(task: () => Promise<T>) => Promise<T>;
  broadcast: (rev: number) => void;
};

let deps: Deps;
const jobs = new Map<string, Job>();

const RESTARTED = "Le service du serveur a redémarré pendant la réponse : réessaie.";
/** Hermes ne connaît plus le run : il a redémarré sans le garder, ou le run est fini depuis plus d'une heure. */
export const FORGOTTEN = "Interrompu : l'agent de ton serveur a redémarré et a perdu cette réponse. Réessaie.";
/** `run.interrupted` : Hermes s'est arrêté ou a redémarré pendant la réponse. Un Stop, lui, donne `run.cancelled`. */
export const INTERRUPTED = "Interrompu : l'agent de ton serveur a redémarré pendant la réponse. Réessaie.";

/**
 * Au démarrage : les pauses des groupes sont relues (elles survivent à un redémarrage), et ce qu'un arrêt du service a
 * laissé en cours est marqué comme interrompu.
 */
export async function startGroups(next: Deps): Promise<void> {
  deps = next;
  for (const { id, data } of await recordsOf("groupState")) states.set(id, stateOf(data));
  const changes: Change[] = [];
  for (const { id, parent, data } of await unfinished(SERVICE_DEVICE)) {
    const m = data as Message;
    if (m.status === "running") {
      m.status = "error";
      m.error = RESTARTED;
      settle(m, "error");
    }
    if (m.deliberation) {
      m.deliberation = m.deliberation.filter((c) => c.status !== "running" || c.text);
      for (const c of m.deliberation) if (c.status === "running") c.status = "done";
    }
    if (m.triage?.state === "choosing") delete m.triage;
    delete m.delivery;
    changes.push({ kind: "message", id, parent, data: m, at: Date.now() });
  }
  if (changes.length) await save(changes);
  // Les tours saturés repartent tout seuls (busy.ts), y compris ceux qu'un redémarrage a coupés.
  startBusy({ retry: startTurn, save: (conversationId, message) => saveMessages(conversationId, [message]) });
}

export function busyGroups(): number {
  return jobs.size;
}

/**
 * Un message de l'utilisateur dans un groupe : il est écrit tout de suite, le groupe répond en arrière-plan. Renvoie
 * false si la réponse à remplacer (`retry`) ne peut pas l'être.
 */
export async function startTurn(token: string | undefined, request: TurnRequest): Promise<boolean> {
  const id = request.conversation.id;
  if (request.retry && !(await replaceable(id, request.retry))) return false;
  // Un nouveau message passe avant les tours saturés qui attendaient : ils ne repartiront pas (busy.ts).
  if (!request.retry) await cancelBusyIn(id);
  remember(request);
  // Un tour arrêté qui finit de s'arrêter ne prend plus de messages : celui-ci repart d'un tour neuf.
  const job = jobs.get(id)?.cancelled ? undefined : jobs.get(id);
  const effect: HoldEffect = request.retry ? { answer: true, changed: false } : holdOf(id, request);
  const hold = effect.hold;
  if (hold) request.user.hold = hold;
  if (!effect.answer) delete request.user.delivery;
  else if (job) request.user.delivery = "queued";
  const { messages: _messages, ...meta } = request.conversation;
  // La conversation d'abord : un appareil qui ne la connaît pas encore laisserait passer le message.
  await save([{ kind: "conversation", id, data: meta, at: request.conversation.updatedAt }], false);
  await saveMessages(id, [request.user]);
  if (effect.changed) await saveState(id);
  // La bulle relancée repart tout de suite, vide et en cours : un redémarrage du service la marquerait interrompue.
  if (request.retry) await saveMessages(id, [retrying(request)]);
  if (!effect.answer) {
    // La consigne ne va pas aux agents : elle s'applique tout de suite, au tour en cours s'il y en a un.
    if (hold?.action === "stopped" && job) await halt(job);
    if (hold?.action === "held") for (const agentId of hold.agentIds) interrupt(id, agentId);
    if (hold?.action === "released") answerHeld(token, rosterOf(request), hold.agentIds);
    return true;
  }
  // Le tour lu plus haut a pu finir pendant ces écritures (sa file vidée, il est parti) : le message irait dans un tour
  // mort et resterait « en file » pour toujours. On reprend celui qui tourne maintenant, ou un neuf.
  const live = jobs.get(id);
  if (live && !live.cancelled) {
    live.waiting.push({ ...request, token });
    return true;
  }
  launch({ conversationId: id, cancelled: false, waiting: [{ ...request, token }], followUps: [] });
  return true;
}

// ---------------------------------------------------------------- « stop @Léa » (holds.ts)

/**
 * Les pauses de chaque groupe : qui est en pause (jamais choisi), et les messages qui l'attendent. Relues au démarrage,
 * écrites dans la base à chaque changement (fiche `groupState`, que les appareils reçoivent pour le bandeau).
 */
const states = new Map<string, GroupState>();

function stateIn(conversationId: string): GroupState {
  let state = states.get(conversationId);
  if (!state) states.set(conversationId, (state = { holds: {}, heldMessages: {} }));
  return state;
}

function isHeld(conversationId: string, agentId: string): boolean {
  const holds = states.get(conversationId)?.holds;
  return holds !== undefined && Object.hasOwn(holds, agentId);
}

/** La fiche des pauses du groupe, pour les appareils et pour le prochain démarrage du service. */
async function saveState(conversationId: string): Promise<void> {
  if (await deleted(conversationId)) return;
  const data = structuredClone(stateIn(conversationId));
  await save([{ kind: "groupState", id: conversationId, parent: conversationId, data, at: Date.now() }]);
}

/**
 * Les membres du dernier tour de chaque groupe, avec leur consigne (calculée par l'app), sans les clés : de quoi faire
 * répondre un membre que « Reprendre » fait revenir. En mémoire : après un redémarrage, il répondra à son prochain tour.
 */
type Roster = { conversation: Conversation; members: Member[]; names: Named[] };
const rosters = new Map<string, Roster>();

function rosterOf(request: TurnRequest): Roster {
  const { messages: _messages, ...conversation } = request.conversation;
  return { conversation, members: request.members, names: [...request.members, ...(request.others ?? [])] };
}

function remember(request: TurnRequest): void {
  const roster = rosterOf(request);
  rosters.set(request.conversation.id, { ...roster, members: roster.members.map(({ key: _key, ...m }) => m) });
}

/**
 * Ce que fait le message de l'utilisateur sur les pauses. `answer` : il va aux agents (sinon il est écrit, et c'est
 * tout) ; `changed` : la fiche des pauses est à réécrire.
 */
type HoldEffect = { hold?: Message["hold"]; answer: boolean; changed: boolean };

/**
 * Une consigne : mettre en pause, faire revenir, ou tout arrêter. Une consigne de reprise qui ne vise personne en pause
 * est un message ordinaire (« continue @Marc »). Dans un message ordinaire, un membre en pause mentionné par son nom
 * revient (il répond) ; une réponse à son message lui est gardée pour son retour, et n'attend que lui si elle ne
 * s'adresse à personne d'autre.
 */
function holdOf(conversationId: string, request: TurnRequest): HoldEffect {
  const state = stateIn(conversationId);
  const held = (agentId: string) => Object.hasOwn(state.holds, agentId);
  const known = new Set(request.members.map((m) => m.id));
  const text = request.user.text ?? "";
  const d = directive(text, request.addressed.filter((a) => known.has(a)));
  if (d?.stopAll) return { hold: { action: "stopped", agentIds: [] }, answer: false, changed: false };
  if (d?.hold.length) {
    const at = Date.now();
    for (const a of d.hold) state.holds[a] ??= { at };
    return { hold: { action: "held", agentIds: d.hold }, answer: false, changed: true };
  }
  const back = d ? (d.releaseAll ? Object.keys(state.holds) : d.release.filter(held)) : [];
  if (back.length) {
    for (const a of back) delete state.holds[a];
    return { hold: { action: "released", agentIds: back }, answer: false, changed: true };
  }
  let changed = false;
  for (const m of request.members) {
    if (!held(m.id) || !request.addressed.includes(m.id) || !namedIn(text, m.name)) continue;
    delete state.holds[m.id];
    changed = true;
  }
  const author = request.user.replyTo?.agentId;
  if (!author || !known.has(author) || !held(author)) return { answer: true, changed };
  rememberHeld(state, author, request.user.id);
  const first = !state.holds[author].noted;
  state.holds[author].noted = true;
  const others = request.addressed.some((a) => a !== author && known.has(a) && !held(a));
  return { hold: { action: "kept", agentIds: [author], ...(first ? { first: true as const } : {}) }, answer: others, changed: true };
}

/** Le membre mis en pause travaille en ce moment : seul son run s'arrête, le tour continue sans lui (groupReply). */
function interrupt(conversationId: string, agentId: string): void {
  const job = jobs.get(conversationId);
  if (job?.current && job.current.member.id === agentId) job.current.stop();
}

/** Ceux qui reviennent de leur pause répondent aux messages qui les attendaient, chacun à son tour. */
function answerHeld(token: string | undefined, roster: Roster, agentIds: string[]): void {
  const { conversation } = roster;
  for (const agentId of agentIds) {
    const member = roster.members.find((m) => m.id === agentId);
    if (!member || !states.get(conversation.id)?.heldMessages[agentId]?.length) continue;
    followUp(token, {
      conversationId: conversation.id,
      kind: "group",
      title: conversation.title,
      member,
      sessionId: sessionFor(conversation, member),
      names: roster.names,
      since: Date.now(),
      input: `À toi, ${member.name} : tu reviens de ta pause. Réponds à ces messages, en une seule réponse.`,
      started: () => {},
      held: true,
    });
  }
}

/**
 * Les messages gardés pour un membre pendant sa pause, qu'il reçoit maintenant, avant la suite de la conversation (puis
 * la liste se vide). Vide s'il n'y en a pas.
 */
async function takeHeld(conversationId: string, agentId: string, history: Message[]): Promise<string> {
  const state = states.get(conversationId);
  const ids = state?.heldMessages[agentId];
  if (!state || !ids?.length) return "";
  delete state.heldMessages[agentId];
  await saveState(conversationId);
  return heldIntro(ids.map((id) => history.find((m) => m.id === id)?.text ?? "").filter((t) => t.trim()));
}

/**
 * « Arrêter Léa » et « Reprendre » (POST /orion/v1/groups/hold) : comme « stop @Léa » et « reprends @Léa », sans
 * message dans la conversation. false : ce membre n'est pas dans ce groupe.
 */
export async function holdMember(token: string | undefined, conversationId: string, agentId: string, held: boolean): Promise<boolean> {
  const stored = (await record("conversation", conversationId))?.data as { kind?: unknown; agentIds?: unknown } | null | undefined;
  const roster = rosters.get(conversationId);
  // Les membres, et les invités d'un autre groupe venus au dernier tour.
  const members = [...(Array.isArray(stored?.agentIds) ? stored.agentIds : []), ...(roster?.members.map((m) => m.id) ?? [])];
  if (stored?.kind !== "group" || !members.includes(agentId)) return false;
  const state = stateIn(conversationId);
  if (held) {
    if (!isHeld(conversationId, agentId)) {
      state.holds[agentId] = { at: Date.now() };
      await saveState(conversationId);
    }
    interrupt(conversationId, agentId);
  } else if (isHeld(conversationId, agentId)) {
    delete state.holds[agentId];
    await saveState(conversationId);
    if (roster) answerHeld(token, roster, [agentId]);
  }
  return true;
}

/**
 * Une réponse que « Réessayer » peut remplacer : une réponse finie de cette conversation, ou une que la base n'a pas
 * encore (l'appareil l'a créée quand il n'a pas pu joindre le service).
 */
async function replaceable(conversationId: string, messageId: string): Promise<boolean> {
  const mine = (await messagesOf(conversationId)).find((m) => m.id === messageId);
  if (mine) return mine.data.role === "assistant" && mine.data.status !== "running";
  return (await record("message", messageId)) === undefined;
}

/** La bulle d'une relance en attendant sa réponse, juste après le message de l'utilisateur. */
function retrying(request: TurnRequest): Message {
  const createdAt = Math.max(Date.now(), request.user.createdAt + 1);
  return { id: request.retry!, role: "assistant", text: "", createdAt, status: "running", tools: [], approvals: [], onServer: true };
}

/** Les sous-tâches d'un agent sont revenues : il reprend la main, après le tour en cours s'il y en a un. */
export function followUp(token: string | undefined, request: FollowUp): void {
  const id = request.conversationId;
  const job = jobs.get(id)?.cancelled ? undefined : jobs.get(id);
  if (job) job.followUps.push({ ...request, token });
  else launch({ conversationId: id, cancelled: false, waiting: [], followUps: [{ ...request, token }] });
}

function launch(job: Job): void {
  const id = job.conversationId;
  jobs.set(id, job);
  void drive(job)
    .catch((e: unknown) => console.error(`Conversation ${id} :`, e))
    .finally(() => {
      if (jobs.get(id) !== job) return;
      // Arrivé juste après la dernière vérification de `drive` : le même tour continue, au lieu de le perdre.
      if (!job.cancelled && (job.waiting.length > 0 || job.followUps.length > 0)) return launch(job);
      jobs.delete(id);
    });
}

/** Bouton Stop : le run en cours s'arrête, et les messages en attente ne seront pas traités. */
export async function stopTurn(conversationId: string): Promise<boolean> {
  const job = jobs.get(conversationId);
  if (!job) return false;
  await halt(job);
  return true;
}

/**
 * Arrêt du service : les tours en cours vont au bout (ceux qui attendaient aussi), au plus `ms`. Au-delà, ceux qui
 * restent s'arrêtent, leurs runs Hermes compris, et leur réponse est marquée interrompue. Renvoie false dans ce cas.
 */
export async function drainGroups(ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (jobs.size > 0 && Date.now() < deadline) await sleep(250);
  if (jobs.size === 0) return true;
  await interruptGroups();
  return false;
}

/** Arrêt immédiat du service : les tours en cours s'arrêtent, marqués interrompus (au plus 5 s pour l'écrire). */
export async function interruptGroups(): Promise<void> {
  for (const job of jobs.values()) {
    job.interrupted = true;
    await halt(job);
  }
  const deadline = Date.now() + 5000;
  while (jobs.size > 0 && Date.now() < deadline) await sleep(100);
}

async function halt(job: Job): Promise<void> {
  job.cancelled = true;
  job.current?.stop();
  // Les relances en file (une attente, un compte rendu de mission, un passage de routine) ne partiront pas : chacune
  // l'apprend, sinon une routine restait « en cours » 90 minutes et une mission attendait pour toujours.
  for (const f of job.followUps.splice(0)) f.ended?.(null, false);
  const dropped = job.waiting.splice(0);
  const waiting = dropped.map((t) => t.user);
  for (const m of waiting) delete m.delivery;
  // Une relance qui attendait son tour : sa bulle dit « Arrêté ».
  const retries = dropped.filter((t) => t.retry).map((t): Message => ({ ...retrying(t), status: "stopped" }));
  if (waiting.length) await saveMessages(job.conversationId, [...waiting, ...retries]);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Réponse à une approbation demandée pendant un tour mené ici : c'est le service qui la transmet à Hermes. */
export async function approveTurn(conversationId: string, messageId: string, approvalId: string, choice: string, by?: AnsweredBy | TrustBy, device?: string): Promise<boolean> {
  const current = jobs.get(conversationId)?.current;
  const approval = current?.reply.id === messageId ? current.reply.approvals?.find((a) => a.id === approvalId) : undefined;
  if (!current || !approval || approval.state !== "pending") return false;
  approval.state = "sending";
  await current.flush();
  try {
    await current.client.approve(current.runId, approval.requestId, approval.generation, choice);
    approval.state = "answered";
    approval.answer = choice;
    if (by) Object.assign(approval, by);
  } catch (e) {
    approval.state = "failed";
    approval.error = e instanceof Error ? e.message : String(e);
  }
  await current.flush();
  // Le journal (ticket 7) : une réponse d'un appareil ; celles du service y vont avec leur règle (trustApproval).
  if (approval.state === "answered" && !(by && "by" in by) && trustAvailable()) {
    const word = commandWord(approval.detail);
    void log({
      agentId: current.member.id || TRUST_MASTER,
      agentName: current.member.name,
      conversationId,
      area: "agent",
      action: "command",
      summary: `${choice === "deny" ? "voulait faire" : "a fait"} une action sur son ordinateur${word ? ` (« ${word} »)` : ""}`,
      decision: choice === "deny" ? "denied" : "approved",
      rule: "card",
      ...((by && "deviceName" in by ? by.deviceName : device) ? { device: by && "deviceName" in by ? by.deviceName : device } : {}),
    });
  }
  return true;
}

/** Les approbations déjà passées par les niveaux de confiance (ticket 7) : une seule décision chacune. */
const trusting = new WeakSet<Approval>();

/**
 * Une approbation que le niveau du membre (ou de la conversation) ou une autorisation règle : le service répond `once`
 * à Hermes, l'approbation dit « Autorisé seul », une ligne au journal. Faux s'il faut demander à l'utilisateur.
 */
async function trustApproval(conversationId: string, reply: Message, approval: Approval, speaker: Member): Promise<boolean> {
  if (!approval.requestId || approval.generation === undefined) return false;
  const agentId = speaker.id || TRUST_MASTER;
  let decision: TrustDecision;
  try {
    decision = await trustDecide("agent.approval", { agentId, conversationId, messageId: reply.id, via: "reply" }, { command: approval.detail });
  } catch (e) {
    console.error("Niveau de confiance :", e);
    return false;
  }
  if (decision.verdict !== "allow") return false;
  const by: TrustBy = { by: decision.grant ? "grant" : "trust", rule: decision.rule, label: decision.grant ? decision.grant.label : ruleText(decision) };
  const taken = await approveTurn(conversationId, reply.id, approval.id, "once", by);
  if (!taken || approval.state !== "answered") return false;
  const word = commandWord(approval.detail);
  void log({
    agentId,
    agentName: speaker.name,
    conversationId,
    area: "agent",
    action: "command",
    summary: `a fait une action sur son ordinateur${word ? ` (« ${word} »)` : ""}`,
    decision: "auto",
    rule: decision.rule,
    ...(decision.grant ? { detail: { ruleLabel: decision.grant.label } } : {}),
  });
  return true;
}

/**
 * Réponse à une question de l'agent pendant un tour mené ici (un texte, ou plusieurs choix). Si elle n'attendait plus
 * (délai passé), elle se clôt.
 */
export async function answerTurn(conversationId: string, messageId: string, questionId: string, answer: string | string[], by?: AnsweredBy): Promise<boolean> {
  const current = jobs.get(conversationId)?.current;
  const question = current?.reply.id === messageId ? current.reply.questions?.find((q) => q.id === questionId) : undefined;
  if (!current || !question || (question.state !== "pending" && question.state !== "failed")) return false;
  question.state = "sending";
  delete question.error;
  await current.flush();
  try {
    if (!question.requestId || question.generation === undefined) throw new Error("Cette question n'attend plus de réponse.");
    // Plusieurs choix : un tableau JSON de libellés, comme ailleurs dans Hermes.
    const wire = Array.isArray(answer) ? JSON.stringify(answer) : answer;
    const taken = await current.client.clarify(current.runId, question.requestId, question.generation, wire);
    question.state = taken ? "answered" : "closed";
    if (taken) question.answer = (Array.isArray(answer) ? answer : [answer]).map(choiceLabel).join(", ");
    if (taken && by) Object.assign(question, by);
  } catch (e) {
    question.state = "failed";
    question.error = e instanceof Error ? e.message : String(e);
  }
  await current.flush();
  return true;
}

// ---------------------------------------------------------------- Écrire

async function save(changes: Change[], owned = true): Promise<void> {
  const rev = await deps.serialize(async () => (owned ? force(SERVICE_DEVICE, changes) : (await write(SERVICE_DEVICE, changes)).rev));
  deps.broadcast(rev);
}

/**
 * Ce que d'autres modules écrivent sur une réponse (la carte « Programmé » de routines.ts, les attentes, les missions,
 * les sous-tâches, les réactions), que la copie gardée ici n'a pas : chaque réécriture entière l'effaçait, et la carte
 * disparaissait avec son « Annuler » pendant que le rédacteur écrivait encore.
 */
const KEPT_FROM_STORED = ["routines", "waits", "missions", "delegations", "reactions"] as const;

async function saveMessages(conversationId: string, messages: Message[]): Promise<void> {
  const at = Date.now();
  const rev = await deps.serialize(async () => {
    const changes: Change[] = [];
    for (const m of messages) {
      const data = structuredClone(m) as Record<string, unknown>;
      if (m.role === "assistant") {
        const stored = (await record("message", m.id))?.data as Record<string, unknown> | null | undefined;
        for (const key of KEPT_FROM_STORED) if (stored?.[key] !== undefined && data[key] === undefined) data[key] = stored[key];
      }
      changes.push({ kind: "message", id: m.id, parent: conversationId, data, at });
    }
    return force(SERVICE_DEVICE, changes);
  });
  deps.broadcast(rev);
}

/** La conversation remonte en tête de liste sur chaque appareil. */
async function touch(conversationId: string): Promise<void> {
  const stored = await record("conversation", conversationId);
  if (!stored?.data) return;
  const data = { ...(stored.data as Record<string, unknown>), updatedAt: Date.now() };
  await save([{ kind: "conversation", id: conversationId, data, at: Date.now() }]);
}

async function deleted(conversationId: string): Promise<boolean> {
  const stored = await record("conversation", conversationId);
  return stored !== undefined && stored.data === null;
}

/**
 * Écritures d'une réponse en cours : regroupées, une à la fois, dans l'ordre. `before` passe avant chaque écriture
 * (prévenir d'un feu vert ou d'une question qui vient d'arriver).
 */
function writer(job: Job, reply: Message, before: () => void = () => {}): { soon: () => void; flush: () => Promise<void> } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  let chain: Promise<void> = Promise.resolve();
  const run = (): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    last = Date.now();
    chain = chain
      .then(async () => {
        // La conversation a été supprimée sur un appareil : on s'arrête là, sans la faire revivre.
        if (await deleted(job.conversationId)) {
          job.cancelled = true;
          job.current?.stop();
          return;
        }
        before();
        await saveMessages(job.conversationId, [reply]);
      })
      .catch((e: unknown) => console.error(`Groupe ${job.conversationId} :`, e));
    return chain;
  };
  return {
    soon: () => {
      if (!timer) timer = setTimeout(run, Math.max(0, FLUSH_MS - (Date.now() - last)));
    },
    flush: run,
  };
}

// ---------------------------------------------------------------- Un tour

async function drive(job: Job): Promise<void> {
  while ((job.waiting.length > 0 || job.followUps.length > 0) && !job.cancelled) {
    // Une suite promise passe d'abord ; les messages arrivés pendant le tour précédent sont traités ensemble.
    if (job.followUps.length > 0) await resume(job, job.followUps.shift()!);
    else await round(job, job.waiting.splice(0));
  }
}

/**
 * Un tour. Une relance qui s'arrête sans réponse referme sa bulle : elle disparaît si personne n'avait à répondre,
 * sinon elle dit « Arrêté » (Stop pendant le choix des participants) ou l'erreur.
 */
async function round(job: Job, batch: Turn[]): Promise<void> {
  const retry = batch.find((t) => t.retry);
  const outcome = { answered: false, nobody: false };
  const close = async (status: Status, error?: string) => {
    if (retry && !outcome.answered) await saveMessages(retry.conversation.id, [{ ...retrying(retry), status, ...(error ? { error } : {}) }]);
  };
  try {
    await groupReply(job, batch, outcome);
  } catch (e) {
    await close("error", e instanceof Error ? e.message : String(e));
    throw e;
  }
  await close(outcome.nobody ? "passed" : "stopped");
}

/** Qui participe, la concertation, puis la réponse. `outcome` : la réponse a été écrite, ou personne n'avait à répondre. */
async function groupReply(job: Job, batch: Turn[], outcome: { answered: boolean; nobody: boolean }): Promise<void> {
  const last = batch[batch.length - 1];
  const { conversation, members, token } = last;
  const known: Named[] = [...members, ...(last.others ?? [])];
  const users = batch.map((t) => t.user);
  const user = last.user;
  const retried = batch.find((t) => t.retry)?.retry;
  const payloads = new Map<string, Payload>(batch.map((t) => [t.user.id, t.payload]));
  const usage: Usage = {};
  for (const m of users) delete m.delivery;
  if (members.length === 0) throw new Error("Ce groupe n'a plus de membres.");

  // 1. Qui participe : jamais un membre en pause (« stop @Léa »).
  const cap = Math.max(1, Math.min(MAX_SPEAKERS, conversation.maxTurns ?? 6));
  // Les pauses telles qu'elles sont à chaque instant : « stop @Léa » pendant le tour compte tout de suite.
  const held = { has: (agentId: string) => isHeld(conversation.id, agentId) };
  const byId = (id: string) => members.find((m) => m.id === id && !held.has(m.id));
  const master = members.find((m) => m.master) ?? members[0];
  const tagged = [...new Set(batch.flatMap((t) => t.addressed))].map(byId).filter((m): m is Member => Boolean(m));
  let chosen: Member[];
  let lead: Member | undefined;
  if (tagged.length > 0) {
    chosen = tagged.slice(0, cap);
  } else if ((conversation.mode ?? "round") !== "round" || members.length === 1) {
    chosen = held.has(master.id) ? [] : [master];
  } else {
    user.triage = { state: "choosing" };
    await saveMessages(conversation.id, users);
    const history = await historyOf(conversation.id);
    const text = users.map((m) => m.text).filter(Boolean).join("\n\n");
    const recent = history.filter((m) => m.id !== retried && !users.some((u) => u.id === m.id));
    const available = members.filter((m) => !held.has(m.id));
    const decision = available.length ? await decide(token, available, recent, text, usage, cap, { conversationId: conversation.id, messageId: user.id }) : { ids: [] };
    if (job.cancelled) {
      delete user.triage;
      await saveMessages(conversation.id, users);
      return;
    }
    chosen = decision ? decision.ids.map(byId).filter((m): m is Member => Boolean(m)).slice(0, cap) : held.has(master.id) ? available.slice(0, 1) : [master];
    lead = decision?.lead ? chosen.find((m) => m.id === decision.lead) : undefined;
    user.triage = {
      state: "done",
      agentIds: chosen.map((m) => m.id),
      ...(decision?.why ? { why: decision.why } : {}),
      ...(chosen.length > 1 ? { lead: (lead ?? chosen[0]).id } : {}),
    };
    // Personne n'a besoin de répondre (« ok », « merci ») : l'agent maître y réagit, pour dire que le groupe l'a lu.
    if (decision && decision.ids.length === 0 && available.length > 0) withAgentReaction(user, ackReaction(user.text), master.id);
  }
  await saveMessages(conversation.id, users);
  if (chosen.length === 0) {
    outcome.nobody = true;
    return;
  }
  lead ??= chosen[0];
  const helpers = chosen.filter((m) => m !== lead);

  // 2. et 3. La réponse, et avant elle la concertation.
  const history = await historyOf(conversation.id);
  const newest = Math.max(0, ...history.map((m) => m.createdAt), ...users.map((m) => m.createdAt));
  // Une relance s'écrit dans la bulle qu'elle remplace : en cours, elle ne compte plus dans ce que chacun a vu.
  const reply: Message = {
    id: retried ?? randomUUID(),
    role: "assistant",
    agentId: lead.id,
    ...(lead.profile ? { profile: lead.profile } : {}),
    text: "",
    // Après le message de l'utilisateur, même si l'horloge de son appareil avance sur celle du serveur.
    createdAt: Math.max(Date.now(), newest + 1),
    status: "running",
    tools: [],
    approvals: [],
    onServer: true,
    ...(helpers.length ? { deliberation: [] } : {}),
  };
  const started = Date.now();
  // Qui travaille en ce moment : c'est lui qui attend un feu vert ou pose une question.
  let speaker = lead;
  const out = writer(job, reply, () => alertPending(reply, speaker, conversation.id, conversation.title));
  await out.flush();
  outcome.answered = true;
  /** Les sous-tâches lancées en arrière-plan pendant ce tour, et par qui. */
  const launched: Launch[] = [];

  for (const helper of helpers) {
    if (job.cancelled) break;
    // Mis en pause pendant le tour (« stop @Léa ») : il n'apporte rien, les autres continuent.
    if (held.has(helper.id)) continue;
    const entry: Contribution = { agentId: helper.id, text: "", status: "running" };
    reply.deliberation!.push(entry);
    reply.interim = `${helper.name} apporte son point de vue à ${lead.name}…`;
    speaker = helper;
    await out.flush();
    const seen = await historyOf(conversation.id);
    const input = withIntro(await takeHeld(conversation.id, helper.id, seen), helperInput(conversation, helper, lead, chosen, seen, reply.deliberation!, known, payloads));
    const result = await play(job, helper, token, reply, out, input, sessionFor(conversation, helper), {
      label: helper.name,
      text: (text) => {
        entry.text = text;
        out.soon();
      },
    });
    launched.push(...(await launches(helper, token, sessionFor(conversation, helper), result)));
    schedule(conversation.id, helper, token, sessionFor(conversation, helper), result, reply.id);
    add(usage, result.usage);
    // Mis en pause pendant son apport : il disparaît de la concertation, le tour continue sans lui.
    if (result.status === "stopped" && held.has(helper.id)) {
      reply.deliberation!.splice(reply.deliberation!.indexOf(entry), 1);
      continue;
    }
    // Arrêté ailleurs (depuis Hermes, ou par l'app sans le service) : tout le tour s'arrête.
    if (result.status === "stopped") job.cancelled = true;
    entry.text = stripSpeakerName(result.text, helper.name);
    entry.status = result.status === "done" ? (isPass(entry.text) ? "passed" : "done") : "error";
    if (entry.status === "passed") entry.text = "";
    // Arrêté en plein apport : ce qu'il avait commencé reste lisible, sinon il disparaît de la concertation.
    if (result.status === "stopped") {
      if (entry.text) entry.status = "done";
      else reply.deliberation!.splice(reply.deliberation!.indexOf(entry), 1);
    }
  }

  // Le rédacteur mis en pause pendant la concertation : Orion rédige à sa place, sinon la réponse s'arrête là.
  if (held.has(lead.id) && !held.has(master.id) && master.id !== lead.id) {
    lead = master;
    reply.agentId = lead.id;
  }
  if (!job.cancelled && held.has(lead.id)) reply.status = "stopped";
  else if (!job.cancelled) {
    reply.interim = undefined;
    reply.profile = lead.profile;
    speaker = lead;
    const contributions = (reply.deliberation ?? []).filter((c) => c.status === "done" && c.text);
    const seen = await historyOf(conversation.id);
    const input = withIntro(await takeHeld(conversation.id, lead.id, seen), leadInput(conversation, lead, seen, contributions, known, payloads));
    const result = await play(job, lead, token, reply, out, input, sessionFor(conversation, lead), {
      text: (text) => {
        reply.text = text;
        reply.interim = undefined;
        out.soon();
      },
    });
    launched.push(...(await launches(lead, token, sessionFor(conversation, lead), result)));
    schedule(conversation.id, lead, token, sessionFor(conversation, lead), result, reply.id);
    add(usage, result.usage);
    reply.text = stripSpeakerName(result.text, lead.name);
    reply.status = result.status === "done" && isPass(reply.text) ? "passed" : result.status;
    if (result.error) reply.error = result.error;
    if (reply.status === "done" && (await relayed(await clientFor(lead, token), sessionFor(conversation, lead), lead.profile))) reply.relayed = true;
  }
  if (job.cancelled && reply.status === "running") reply.status = "stopped";
  // Le service s'arrête : la réponse inachevée le dit, comme après un arrêt brutal.
  if (job.interrupted && reply.status !== "done" && reply.status !== "passed") {
    reply.status = "error";
    reply.error = RESTARTED;
  }
  if (lead.profile) reply.profile = lead.profile;
  else delete reply.profile;
  // Tous les moteurs saturés (ticket 21) : le tour repartira tout seul, sauf si d'autres messages attendent (busy.ts).
  if (!job.interrupted) await afterTurn(last, reply, job.waiting.length > 0);
  if (Object.keys(usage).length) reply.usage = usage;
  reply.durationMs = Date.now() - started;
  settle(reply, reply.status ?? "error");
  for (const c of reply.deliberation ?? []) if (c.status === "running") c.status = "error";
  if (launched.length) reply.delegations = [...(reply.delegations ?? []), ...launched.map((l) => l.delegation)];
  await out.flush();
  // Ce qu'il attend (bloc orion-wait) : aucune app ne le confie pour une réponse du service, le service le pose (waits.ts).
  if (reply.status === "done") await noticeServiceWaits(reply, { conversationId: conversation.id, kind: "group", title: conversation.title, sessionId: sessionFor(conversation, lead), member: lead, names: known });
  track(token, launched, { conversationId: conversation.id, messageId: reply.id, kind: "group", title: conversation.title, names: known });
  if (!(await deleted(conversation.id))) await touch(conversation.id);
  if (reply.status === "done" && reply.text) {
    void notify({ id: reply.id, conversationId: conversation.id, title: lead.name, subtitle: conversation.title, body: plain(reply.text) });
  }
}

// ---------------------------------------------------------------- La suite, au retour des sous-tâches

/** Ce qu'on rappelle à l'agent qui reprend la main : ses résultats sont arrivés juste avant. */
const TASKS_BACK =
  "(Les sous-tâches que tu as lancées en arrière-plan sont terminées : leurs résultats viennent d'arriver, juste avant ce message. Appuie-toi dessus, sans relancer les mêmes recherches.)";

/** La relance vient du service : une réponse menée par un appareil au même moment attend d'abord sa fin (au plus 15 min). */
const QUIET_MS = 15 * 60_000;

async function resume(job: Job, f: FollowUp & { token?: string }): Promise<void> {
  if (!(await quiet(job, f.conversationId))) return f.ended?.(null, false);
  const history = await historyOf(f.conversationId);
  const member = f.member;
  // L'agent a répondu depuis le retour des résultats : Hermes les lui a donnés avec ce message-là. Un passage de
  // routine (`hold`), lui, part dans sa propre session : ce qui s'est dit ici depuis ne le remplace pas. Une attente qui
  // aboutit ou le compte rendu d'une mission non plus : leur texte (`input`) n'existe qu'ici, il serait perdu.
  const answered =
    !f.hold &&
    f.relaunch !== "wait" &&
    f.relaunch !== "mission" &&
    history.some((m) => m.role === "assistant" && !m.reminder && m.createdAt > f.since && ((m.agentId ?? "") === member.id || m.deliberation?.some((c) => c.agentId === member.id)));
  if (answered || (await deleted(f.conversationId))) return f.ended?.(null, false);
  // De retour de sa pause : les messages qui l'attendaient (déjà reçus à un tour entre-temps, ou de nouveau en pause : rien).
  if (f.held && isHeld(f.conversationId, member.id)) return f.ended?.(null, false);
  const intro = f.held ? await takeHeld(f.conversationId, member.id, history) : "";
  if (f.held && !intro) return f.ended?.(null, false);

  const group = f.kind === "group";
  const newest = Math.max(0, ...history.map((m) => m.createdAt));
  const reply: Message = {
    id: randomUUID(),
    role: "assistant",
    ...(member.id ? { agentId: member.id } : {}),
    ...(member.profile ? { profile: member.profile } : {}),
    text: "",
    createdAt: Math.max(Date.now(), newest + 1),
    status: "running",
    tools: [],
    approvals: [],
    onServer: true,
    relaunch: f.relaunch ?? "other",
    ...f.mark,
  };
  const started = Date.now();
  const subtitle = group ? f.title : undefined;
  const written = writer(job, reply, () => alertPending(reply, member, f.conversationId, subtitle));
  // Un passage retenu ne s'écrit qu'une fois montré : à la fin, ou dès qu'il attend l'utilisateur.
  let shown = !f.hold;
  const show = () => {
    if (shown) return true;
    const waiting = reply.approvals?.some((a) => a.state === "pending") || reply.questions?.some((q) => q.state === "pending");
    if (waiting) shown = true;
    return shown;
  };
  const out = {
    soon: () => void (show() && written.soon()),
    flush: () => (show() ? written.flush() : Promise.resolve()),
  };
  await out.flush();
  f.started(reply.id);

  const closing =
    f.input ?? (group ? `${TASKS_BACK}\n\nÀ toi, ${member.name} : donne au groupe la suite que tu avais annoncée.` : `${TASKS_BACK}\n\nDonne maintenant la suite que tu avais annoncée.`);
  const conversation = { id: f.conversationId, title: f.title, sessionId: f.sessionId, updatedAt: Date.now() };
  const body = group && !f.hold ? `${transcript(conversation, member, history, f.names, new Map()).body}\n\n${closing}` : closing;
  const text = intro ? `${intro}\n\n${body}` : body;
  const result = await play(job, member, f.token, reply, out, { text }, f.sessionId, {
    text: (text) => {
      reply.text = text;
      out.soon();
    },
  });
  const launched = await launches(member, f.token, f.sessionId, result);
  schedule(f.conversationId, member, f.token, f.sessionId, result, reply.id);
  reply.text = stripSpeakerName(result.text, member.name);
  reply.status = result.status;
  if (result.error) reply.error = result.error;
  if (job.interrupted && reply.status !== "done") {
    reply.status = "error";
    reply.error = RESTARTED;
  }
  if (result.usage) reply.usage = result.usage;
  reply.durationMs = Date.now() - started;
  settle(reply, reply.status ?? "error");
  if (launched.length) reply.delegations = launched.map((l) => l.delegation);
  if (f.hold) {
    const silent = reply.status === "done" && isSilent(reply.text);
    if (silent) reply.text = "";
    // Rien à dire, ou un échec que rien n'a montré : rien ne s'écrit, `ended` le dit à sa façon.
    if (!shown && (silent || reply.status !== "done")) return f.ended?.(reply, false);
    if (!shown) {
      // Écrit à la fin : sous ce qui s'est dit pendant le passage.
      const newest = Math.max(0, ...(await historyOf(f.conversationId)).map((m) => m.createdAt));
      reply.createdAt = Math.max(Date.now(), newest + 1);
      shown = true;
    }
  }
  await out.flush();
  // Une relance qui attend de nouveau (bloc orion-wait) : le service la pose, sauf pour un passage de routine ou le
  // travail d'une mission, qui ne sont pas des réponses à l'utilisateur (waits.ts).
  if (reply.status === "done" && !f.hold && !f.quietly) await noticeServiceWaits(reply, { conversationId: f.conversationId, kind: f.kind, title: f.title, sessionId: f.sessionId, member, names: f.names });
  track(f.token, launched, { conversationId: f.conversationId, messageId: reply.id, kind: f.kind, title: f.title, names: f.names });
  if (!(await deleted(f.conversationId))) await touch(f.conversationId);
  if (reply.status === "done" && reply.text && !f.quietly) {
    void notify({ id: reply.id, conversationId: f.conversationId, title: member.name || "Orion", subtitle, body: plain(reply.text) });
  }
  f.ended?.(reply, true);
}

/** Attend qu'aucune réponse ne soit en cours dans la conversation. false : le tour a été arrêté entre-temps. */
async function quiet(job: Job, conversationId: string): Promise<boolean> {
  const deadline = Date.now() + QUIET_MS;
  while (Date.now() < deadline) {
    if (job.cancelled) return false;
    const busy = (await messagesOf(conversationId)).some(({ data }) => data.status === "running");
    if (!busy) return true;
    await sleep(2000);
  }
  return !job.cancelled;
}

type Launch = { member: Member; delegation: Delegation };

/** Les sous-tâches que le membre vient de lancer en arrière-plan (delegate_task), d'après sa session. */
async function launches(member: Member, token: string | undefined, sessionId: string, result: Played): Promise<Launch[]> {
  if (!result.delegated) return [];
  try {
    const rows = await (await clientFor(member, token)).sessionMessages(sessionId, 60);
    return launchedIn(rows, (result.since ?? Date.now()) - 5000).map((d) => ({
      member,
      delegation: {
        ...d,
        ...(member.id ? { agentId: member.id } : {}),
        sessionId,
        ...(member.profile ? { profile: member.profile } : {}),
        state: "running",
      },
    }));
  } catch (e) {
    console.error(`Sous-tâches de ${member.name} :`, e);
    return [];
  }
}

/** Les tâches planifiées que le membre vient de créer reviendront dans la conversation (crons.ts) ; `messageId` : la réponse. */
function schedule(conversationId: string, member: Member, token: string | undefined, sessionId: string, result: Played, messageId: string): void {
  if (!result.scheduled) return;
  const since = result.since ?? Date.now();
  void linkCrons({ conversationId, agentId: member.id || undefined, agentName: member.name, profile: member.profile, sessionId, token, key: member.key, since, messageId });
}

/** Le service suit ces sous-tâches (delegations.ts), une fois la réponse qui les porte écrite. */
function track(token: string | undefined, launched: Launch[], where: { conversationId: string; messageId: string; kind: "direct" | "group"; title: string; names: Named[] }): void {
  for (const { member, delegation } of launched) {
    watchDelegation(token, {
      ...where,
      agent: { ...(member.id ? { id: member.id } : {}), name: member.name, instructions: member.instructions, profile: member.profile, key: member.key },
      delegation,
    });
  }
}

/**
 * Prévient (push.ts) d'un feu vert attendu ou d'une question, une fois chacun, avec les boutons de la notification
 * (actions.ts) quand Hermes nomme la demande : le service y répond comme à un appareil (`approveTurn`, `answerTurn`).
 */
function alertPending(reply: Message, speaker: Member, conversationId: string, subtitle?: string): void {
  const base = { conversationId, subtitle };
  for (const a of reply.approvals ?? []) {
    if (a.state !== "pending") continue;
    // Les niveaux de confiance (ticket 7) : le service la règle d'abord lui-même si le niveau le permet ; sinon, on prévient.
    if (trustAvailable() && !trusting.has(a)) {
      trusting.add(a);
      void trustApproval(conversationId, reply, a, speaker).then((done) => {
        if (!done) alertPending(reply, speaker, conversationId, subtitle);
      });
      continue;
    }
    const id = `${reply.id}:${a.id}`;
    const phrase = phrases.get(a);
    const buttons =
      a.requestId && a.generation !== undefined
        ? register({
            kind: "approval",
            alertId: id,
            conversationId,
            title: speaker.name,
            subtitle,
            expiresAt: deadlines.get(a),
            approvable: phrase !== undefined,
            target: { messageId: reply.id, requestId: a.requestId, generation: a.generation },
            answer: async (choice, by) => {
              if (choice.action !== "approve" && choice.action !== "deny") return "gone";
              const taken = await approveTurn(conversationId, reply.id, a.id, choice.action === "approve" ? "once" : "deny", by);
              return settled(taken, a.state, a.error, reply.id, a.requestId!);
            },
          })
        : {};
    void notify({ ...base, id, title: `${speaker.name} attend ton feu vert`, body: phrase ?? "Ouvre Orion pour voir ce qu'il veut faire.", ...buttons });
  }
  for (const q of reply.questions ?? []) {
    if (q.state !== "pending") continue;
    const id = `${reply.id}:${q.id}`;
    const buttons =
      q.requestId && q.generation !== undefined
        ? register({
            kind: "question",
            alertId: id,
            conversationId,
            title: speaker.name,
            subtitle,
            ...(!q.multiple && q.choices.length >= 1 && q.choices.length <= 3 ? { choices: q.choices } : {}),
            target: { messageId: reply.id, requestId: q.requestId, generation: q.generation },
            answer: async (choice, by) => {
              if (choice.action !== "choice" && choice.action !== "reply") return "gone";
              const taken = await answerTurn(conversationId, reply.id, q.id, choice.action === "choice" ? choice.label : choice.text, by);
              return settled(taken, q.state, q.error, reply.id, q.requestId!);
            },
          })
        : {};
    void notify({ ...base, id, title: `${speaker.name} te pose une question`, body: plain(q.question), ...buttons });
  }
}

/** Ce qu'a donné une réponse depuis une notification à un tour mené ici (son état, une fois écrit). */
async function settled(taken: boolean, state: string, error: string | undefined, messageId: string, requestId: string): Promise<Outcome> {
  if (taken && state === "answered") return "done";
  // Hermes l'a refusée (erreur, injoignable) : elle n'est pas passée, le bouton reste possible.
  if (taken && state === "failed") throw new Error(error ?? "Réponse refusée par Hermes.");
  return (await answeredIn(messageId, requestId)) ? "elsewhere" : "gone";
}

// ---------------------------------------------------------------- Qui participe


const TRIAGE_INSTRUCTIONS =
  "Tu répartis la parole dans un groupe d'agents. Tu ne réponds jamais toi-même à l'utilisateur et tu n'utilises aucun outil : " +
  "tu renvoies seulement l'objet JSON demandé, sur une ligne, sans texte autour.";

/**
 * Qui participe, selon l'interrupteur de Jev (`JEV_TRIAGE`, jev.ts) : la tâche habituelle seule (`off`), la tâche
 * habituelle avec Jev à côté pour comparer (`shadow`), ou Jev, avec la tâche habituelle en repli quand il n'est pas sûr
 * ou ne répond pas (`on`).
 */
async function decide(
  token: string | undefined,
  members: Member[],
  recent: Message[],
  text: string,
  usage: Usage,
  cap: number,
  where: { conversationId: string; messageId: string },
): Promise<Decision | null> {
  const mode = jevMode("triage");
  if (mode === "off") return triage(token, members, recent, text, usage);
  const lines = triageLines(members, recent);
  const timed = async () => {
    const started = Date.now();
    const decision = await triage(token, members, recent, text, usage);
    return { decision, ms: Date.now() - started };
  };
  const byJev = jevTriage(members, lines, text, cap).then(
    (r) => ({ decision: r.decision, asked: r.asked, error: undefined as string | undefined }),
    (e: unknown) => ({ decision: null, asked: undefined, error: e instanceof Error ? e.message : String(e) }),
  );
  if (mode === "shadow") {
    const [reference, jev] = await Promise.all([timed(), byJev]);
    noteJev("triage", where, jev, reference, "reference");
    return reference.decision;
  }
  const jev = await byJev;
  if (jev.decision) {
    noteJev("triage", where, jev, null, "jev");
    return jev.decision;
  }
  const reference = await timed();
  noteJev("triage", where, jev, reference, "reference");
  return reference.decision;
}

/** La fin de la conversation, telle que la tâche de triage et Jev la lisent. */
export function triageLines(members: Member[], recent: Message[]): TriageLine[] {
  const name = (id?: string) => members.find((m) => m.id === id)?.name ?? "un agent";
  return recent
    .filter((m) => m.text && m.status !== "passed" && m.status !== "running")
    .slice(-CONTEXT)
    .map((m) => ({ from: m.role === "user" ? "Utilisateur" : name(m.agentId), text: m.text.replace(/\s+/g, " ").slice(0, 300) }));
}

/**
 * Note la pertinence de chaque membre pour ce message. `ids` : ceux qui dépassent le seuil, du plus au moins
 * pertinent (vide : le message n'appelle pas de réponse). null : pas de décision (erreur, délai) ; Orion répond seul.
 */
export async function triage(token: string | undefined, members: Member[], recent: Message[], text: string, usage: Usage): Promise<Decision | null> {
  const session = `orion-tri-${randomUUID().slice(0, 8)}`;
  let client: Hermes | undefined;
  try {
    client = await clientFor({}, token);
    const run = await client.createRun({ text: triagePrompt(members, recent, text) }, session, randomUUID(), TRIAGE_INSTRUCTIONS);
    if (!run.run_id) return null;
    const deadline = Date.now() + TRIAGE_WAIT_MS;
    for (;;) {
      await new Promise((r) => setTimeout(r, 700));
      const state = await client.getRun(run.run_id);
      if (state.status && TERMINAL.has(state.status)) {
        add(usage, usageOf(state.usage));
        return state.status === "completed" ? parseDecision(state.output, members) : null;
      }
      if (state.pending_controls?.length || Date.now() > deadline) {
        await client.stop(run.run_id);
        return null;
      }
    }
  } catch {
    return null;
  } finally {
    const used = client;
    if (used) setTimeout(() => void used.deleteSession(session), 3000);
  }
}

function triagePrompt(members: Member[], recent: Message[], text: string): string {
  const lines = triageLines(members, recent).map((l) => `${l.from} : ${l.text}`);
  return [
    "Membres du groupe (id : nom, rôle) :",
    ...members.map((m) => `- ${m.id} : ${m.name}, ${m.master ? "agent maître, coordonne et sait tout faire" : m.role || "sans rôle précis"}`),
    "",
    lines.length ? `Fin de la conversation :\n${lines.join("\n")}\n` : "",
    `Nouveau message de l'utilisateur : « ${text.slice(0, 1500)} »`,
    "",
    "Pour chaque membre, note de 0 à 1 à quel point il est utile qu'il participe à la réponse à CE message :",
    "- 0,9 ou plus : c'est exactement son rôle ; 0,6 : il apporte quelque chose de propre que les autres n'apporteraient pas ; moins de 0,6 : rien de plus que les autres.",
    "- Une question simple, une salutation, une précision, une suite de la conversation : un seul membre à 0,6 ou plus (le plus concerné par son rôle, ou celui qui vient de parler).",
    "- Plusieurs membres à 0,6 ou plus seulement quand le message touche vraiment plusieurs rôles, ou quand l'utilisateur demande l'avis de chacun.",
    "- L'agent maître : haut seulement s'il faut coordonner, trancher, ou si aucun rôle ne correspond.",
    '- "reply": false seulement si le message n\'appelle aucune réponse (un « ok » ou un « merci » après une réponse, une note pour plus tard) ; sinon true.',
    '- "lead" : parmi ceux à 0,6 ou plus, le mieux placé pour rédiger la réponse unique du groupe.',
    'Réponds uniquement : {"reply": true, "scores": {"id": 0.8, "id2": 0.1}, "lead": "id", "why": "une phrase courte"}',
  ].join("\n");
}

function parseDecision(output: unknown, members: Member[]): Decision | null {
  const text = typeof output === "string" ? output : JSON.stringify(output ?? "");
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) return null;
  try {
    const data = JSON.parse(match[0]) as { reply?: unknown; scores?: unknown; lead?: unknown; why?: unknown };
    const why = typeof data.why === "string" ? data.why.slice(0, 200) : undefined;
    if (data.reply === false) return { ids: [], why };
    const scores = (data.scores && typeof data.scores === "object" ? data.scores : {}) as Record<string, unknown>;
    const ranked = members
      .map((m) => ({ id: m.id, score: typeof scores[m.id] === "number" ? (scores[m.id] as number) : 0 }))
      .sort((a, b) => b.score - a.score);
    let ids = ranked.filter((r) => r.score >= THRESHOLD).map((r) => r.id);
    // Personne au-dessus du seuil alors qu'il faut répondre : le plus pertinent répond.
    if (ids.length === 0 && ranked[0]?.score > 0) ids = [ranked[0].id];
    if (ids.length === 0) return null;
    const lead = typeof data.lead === "string" && ids.includes(data.lead) ? data.lead : undefined;
    return { ids, lead, why };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- Ce que chacun reçoit

async function historyOf(conversationId: string): Promise<Message[]> {
  return (await messagesOf(conversationId)).map(({ id, data }) => ({ ...(data as Message), id }));
}

/** Comme sur les appareils : chaque membre d'un groupe a sa session (son propre fil). */
function sessionFor(conversation: Conversation, member: Member): string {
  return conversation.sessions?.[member.id] ?? `${conversation.sessionId}-${member.id}`;
}

/**
 * Ce que le membre n'a pas encore vu : ce qui suit sa dernière réponse, ou la réponse du groupe à laquelle il a
 * contribué (il n'en connaît que son apport). Les messages de l'utilisateur et les réponses abouties des autres, et
 * les rappels de ses tâches planifiées : écrits à son nom par le service, sa session ne les a pas vus.
 */
function unseen(history: Message[], member: Member): Message[] {
  let start = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.role !== "assistant" || m.status === "running" || m.reminder) continue;
    if (m.agentId === member.id) {
      start = i + 1;
      break;
    }
    if (m.deliberation?.some((c) => c.agentId === member.id)) {
      start = i;
      break;
    }
  }
  return history.slice(start).filter((m) => m.role === "user" || (m.status === "done" && (m.agentId !== member.id || m.reminder)));
}

/** Les nouveaux messages, chacun précédé de son auteur, avec les pièces jointes du tour. */
function transcript(conversation: Conversation, member: Member, history: Message[], members: Named[], payloads: Map<string, Payload>): { body: string; images: string[] } {
  const all = unseen(history, member);
  const messages = all.slice(-TRANSCRIPT_LIMIT);
  const omitted = all.length - messages.length;
  const name = (id?: string) => members.find((m) => m.id === id)?.name ?? "Un agent";
  const lines = messages.map((m) => {
    // Un « merci » auquel un agent a réagi au lieu de répondre : on n'y revient pas (reactions.ts).
    const reacted = autoReactionNote(m, member.id);
    return `${m.role === "user" ? "L'utilisateur" : name(m.agentId)}${m.reminder ? ` (rappel programmé « ${m.reminder.name} »)` : ""} : ${withReply(m, member, members)}${attachmentNote(m, payloads)}${reacted ? `\n${reacted}` : ""}`;
  });
  const documents = messages.flatMap((m) => payloads.get(m.id)?.documents ?? []);
  // Les réactions de l'utilisateur sur ses réponses depuis la dernière : une ligne, pas une réponse.
  const reactions = reactionNote(history, member.id);
  const body = [`[Groupe « ${conversation.title} »]`, omitted > 0 ? `(${omitted} messages plus anciens non repris)` : "", reactions, ...lines, ...documents];
  return { body: body.filter(Boolean).join("\n"), images: imagesOf(messages, payloads) };
}

function helperInput(
  conversation: Conversation,
  helper: Member,
  lead: Member,
  chosen: Member[],
  history: Message[],
  deliberation: Contribution[],
  members: Named[],
  payloads: Map<string, Payload>,
): RunInput {
  const { body, images } = transcript(conversation, helper, history, members, payloads);
  const name = (id: string) => members.find((m) => m.id === id)?.name ?? "Un agent";
  const said = deliberation.filter((c) => c.agentId !== helper.id && c.status === "done" && c.text).map((c) => `- ${name(c.agentId)} : ${c.text}`);
  const closing = [
    `Concertation avant de répondre à l'utilisateur (il ne la voit pas). Participent : ${chosen.map((m) => m.name).join(", ")}. C'est ${lead.name} qui rédigera la réponse unique du groupe.`,
    said.length ? `Déjà dit dans la concertation :\n${said.join("\n")}` : "",
    `À toi, ${helper.name} : donne à ${lead.name} ce que ton rôle apporte pour cette réponse (faits, chiffres, vérifications, réserves), en quelques lignes, sans t'adresser à l'utilisateur et sans répéter ce qui est déjà dit. Si tu n'as rien d'utile à ajouter, réponds exactement PASS.`,
  ];
  return { text: `${body}\n\n${closing.filter(Boolean).join("\n\n")}`, images };
}

/** Les messages gardés pendant une pause (`takeHeld`), avant tout le reste. */
function withIntro(intro: string, input: RunInput): RunInput {
  return intro ? { ...input, text: `${intro}\n\n${input.text}` } : input;
}

function leadInput(conversation: Conversation, lead: Member, history: Message[], contributions: Contribution[], members: Named[], payloads: Map<string, Payload>): RunInput {
  const { body, images } = transcript(conversation, lead, history, members, payloads);
  const name = (id: string) => members.find((m) => m.id === id)?.name ?? "Un agent";
  const closing = contributions.length
    ? [
        `Concertation du groupe (l'utilisateur ne l'a pas vue) :\n${contributions.map((c) => `- ${name(c.agentId)} : ${c.text}`).join("\n")}`,
        `À toi, ${lead.name} : réponds à l'utilisateur au nom du groupe, en une seule réponse. Intègre ce qui est utile dans ces apports (dis qui a apporté quoi quand c'est utile), sans les recopier ni répéter ce qui a déjà été dit.`,
      ].join("\n\n")
    : `À toi, ${lead.name} : réponds à l'utilisateur.`;
  return { text: `${body}\n\n${closing}`, images };
}

/** Le texte d'un message de l'utilisateur, précédé du passage auquel il répond (en citation). */
function withReply(m: Message, member: Member, members: Named[]): string {
  if (!m.replyTo) return m.text;
  const author = m.replyTo.agentId;
  const whose = author === member.id ? "à ton message" : author ? `au message de ${members.find((a) => a.id === author)?.name ?? "un agent"}` : "à ce message";
  const quote = m.replyTo.excerpt
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `(En réponse ${whose} :)\n${quote}\n\n${m.text}`;
}

/** Images des messages, les plus récentes d'abord, dans la limite de Hermes. */
function imagesOf(messages: Message[], payloads: Map<string, Payload>): string[] {
  const picked: string[] = [];
  let size = 0;
  for (const m of [...messages].reverse()) {
    for (const url of payloads.get(m.id)?.images ?? []) {
      if (size + url.length > IMAGE_BUDGET) return picked.reverse();
      size += url.length;
      picked.push(url);
    }
  }
  return picked.reverse();
}

function attachmentNote(m: Message, payloads: Map<string, Payload>): string {
  if (!m.attachments?.length || payloads.has(m.id)) return "";
  return ` [pièces jointes : ${m.attachments.map((a) => a.name).join(", ")}]`;
}

// ---------------------------------------------------------------- Un run

/**
 * `delegated` : le membre a lancé des sous-tâches en arrière-plan pendant ce run, commencé à `since` ; `scheduled` : il
 * a créé (ou modifié) une tâche planifiée.
 */
type Played = { status: "done" | "error" | "stopped"; text: string; usage?: Usage; error?: string; delegated?: boolean; scheduled?: boolean; since?: number };
type Hooks = { label?: string; text: (text: string) => void };

/** Un client de Hermes pour ce membre, avec la clé que garde le service (celles de la requête en secours). */
async function clientFor(member: Pick<Member, "profile" | "key">, token: string | undefined): Promise<Hermes> {
  // Sans le service (scripts/jev-eval.ts), l'adresse de l'environnement.
  return new Hermes(deps?.hermesUrl ?? HERMES_URL, await keyFor(member.profile, member.profile ? member.key : token), member.profile);
}

/**
 * Fait travailler un membre et suit son run jusqu'au bout. Ses étapes et ses approbations s'affichent dans la réponse
 * (`reply.runId` et `reply.profile` suivent le run en cours : l'app peut l'arrêter). Son texte va à `hooks.text`.
 */
async function play(job: Job, member: Member, token: string | undefined, reply: Message, out: { soon: () => void; flush: () => Promise<void> }, input: RunInput, sessionId: string, hooks: Hooks): Promise<Played> {
  let client: Hermes;
  let runId: string;
  const since = Date.now();
  const before = reply.tools?.length ?? 0;
  // La mémoire de Hermes juste avant le run : à la fin, ce qui a changé entre dans l'historique (memoryJournal.ts).
  const photo = photoOf(member.profile ?? "");
  try {
    client = await clientFor(member, token);
    const run = await client.createRun(input, sessionId, randomUUID(), member.instructions);
    if (!run.run_id) throw new Error("Ton agent n'a pas pu commencer. Réessaie dans un instant.");
    runId = run.run_id;
  } catch (e) {
    return { status: "error", text: "", error: e instanceof Error ? e.message : String(e) };
  }
  memoryBefore(runId, member.profile ?? "", photo);
  reply.runId = runId;
  if (member.profile) reply.profile = member.profile;
  else delete reply.profile;
  out.soon();

  const abort = new AbortController();
  let text = "";
  let result: Played | undefined;
  /** Questions vues dans l'état du run : disparues ensuite, elles n'attendent plus. */
  const seen = new Set<string>();
  let wake: () => void = () => {};
  const finished = new Promise<void>((resolve) => (wake = resolve));
  const end = (played: Played) => {
    if (result) return;
    result = played;
    wake();
  };
  job.current = {
    member,
    client,
    runId,
    reply,
    flush: out.flush,
    stop: () => {
      void client.stop(runId);
      // Hermes confirme d'habitude tout de suite ; sinon, on n'attend pas plus de 3 s.
      setTimeout(() => end({ status: "stopped", text }), 3000);
    },
  };
  if (job.cancelled) job.current.stop();

  const onEvent = (e: HermesEvent) => {
    if (result) return;
    const played = applyEvent(reply, e, hooks.label);
    if (e.event === "message.delta" && typeof e.delta === "string") {
      text += e.delta;
      hooks.text(text);
    }
    if (played) end({ ...played, text: played.text || text });
    out.soon();
  };

  const stream = (async () => {
    for await (const e of client.events(runId, abort.signal)) {
      onEvent(e);
      if (result) break;
    }
  })().catch(() => {
    /* coupure du flux : le suivi par état prend le relais */
  });

  try {
    let unknown = 0;
    while (!result) {
      await Promise.race([finished, new Promise((r) => setTimeout(r, POLL_MS))]);
      if (result) break;
      let run: HermesRun;
      try {
        run = await client.getRun(runId);
      } catch (e) {
        // Inconnu deux fois de suite : Hermes l'a perdu, le tour ne l'attend pas pour toujours. Une autre erreur : on réessaie.
        if (e instanceof AgentError && e.status === 404 && ++unknown >= 2) onEvent({ event: "run.failed", error: FORGOTTEN });
        continue;
      }
      unknown = 0;
      if (applyPendingControls(reply, run, seen)) out.soon();
      if (run.status && TERMINAL.has(run.status)) {
        await Promise.race([stream, new Promise((r) => setTimeout(r, 1500))]);
        if (!result) onEvent({ event: `run.${run.status}`, output: run.output, usage: run.usage, error: run.error });
      }
    }
  } finally {
    abort.abort();
    if (job.current?.runId === runId) job.current = undefined;
  }
  void memoryAfter(runId, result?.status, { conversationId: job.conversationId, messageId: reply.id, agentId: member.id });
  // Les étapes de ce membre sont finies, même si Hermes ne l'a pas dit pour chacune, et ses questions n'attendent plus.
  for (const tool of reply.tools ?? []) if (tool.status === "running") tool.status = result!.status === "done" ? "done" : "unknown";
  for (const question of reply.questions ?? []) if (question.state === "pending") question.state = "closed";
  const tools = (reply.tools ?? []).slice(before);
  const delegated = tools.some((t) => t.tool === "delegate_task");
  // Un outil peut passer par tool_call (chargé à la demande) : sa session dit ensuite lequel.
  return { ...result!, delegated, scheduled: tools.some((t) => isCronTool(t.tool) || t.tool === "tool_call"), since };
}

/** Applique un événement Hermes à la réponse. Renvoie le résultat quand le run est terminé. */
function applyEvent(reply: Message, e: HermesEvent, label?: string): Played | undefined {
  const tools = (reply.tools ??= []);
  switch (e.event) {
    case "message.interim":
      // Pendant la concertation, la petite phrase dit qui travaille.
      if (typeof e.text === "string") reply.interim = label ? `${label} : ${e.text}` : e.text;
      return;
    case "tool.started":
      tools.push({ id: randomUUID(), tool: String(e.tool ?? "outil"), preview: str(e.preview), status: "running" });
      return;
    case "tool.completed": {
      const tool = tools.findLast((t) => t.status === "running" && t.tool === String(e.tool)) ?? tools.findLast((t) => t.status === "running");
      if (tool) {
        tool.status = e.error ? "error" : "done";
        tool.durationS = typeof e.duration === "number" ? e.duration : undefined;
      }
      return;
    }
    case "subagent.start":
      tools.push({ id: randomUUID(), tool: "sous-agent", preview: str(e.goal ?? e.task ?? e.summary), status: "running" });
      return;
    case "subagent.complete": {
      const sub = tools.findLast((t) => t.tool === "sous-agent" && t.status === "running");
      if (sub) sub.status = "done";
      return;
    }
    case "run.completed":
      return { status: "done", text: typeof e.output === "string" ? e.output : "", usage: usageOf(e.usage) };
    case "run.failed":
      return { status: "error", text: "", error: str(e.error) ?? "La tâche a échoué." };
    case "run.cancelled":
      return { status: "stopped", text: "" };
    case "run.interrupted":
      return { status: "error", text: "", error: INTERRUPTED };
    case "clarify.request":
      addQuestion(reply, e);
      return;
    default:
      // `*.settled` : Hermes a réglé la demande (délai passé). `approval.responded` : notre réponse.
      if (e.event.endsWith(".settled")) closeQuestion(reply, str(e.prompt_id));
      else if (e.event.includes("approval") && !e.event.endsWith(".responded")) addApproval(reply, e);
      return;
  }
}

/** Approbations et questions en attente dans l'état du run. Une question vue puis disparue n'attend plus : on la clôt. */
function applyPendingControls(reply: Message, run: HermesRun, seen: Set<string>): boolean {
  const controls = run.pending_controls ?? [];
  let changed = false;
  for (const control of controls) changed = (control.kind === "clarify" ? addQuestion(reply, control) : addApproval(reply, control)) || changed;
  const waiting = new Set(controls.map((c) => str(c.prompt_id)));
  for (const question of reply.questions ?? []) {
    if (!question.requestId) continue;
    if (waiting.has(question.requestId)) seen.add(question.requestId);
    else if (seen.has(question.requestId)) changed = closeQuestion(reply, question.requestId) || changed;
  }
  return changed;
}

const APPROVAL_CHOICES = ["once", "session", "always", "deny"];

/** Ajoute une demande d'approbation si elle n'est pas déjà connue. */
function addApproval(reply: Message, raw: Record<string, unknown>): boolean {
  const requestId = str(raw.prompt_id ?? raw.request_id ?? raw.id);
  const generation = typeof raw.execution_generation === "number" ? raw.execution_generation : undefined;
  const approvals = (reply.approvals ??= []);
  if (approvals.some((a) => a.requestId === requestId && a.generation === generation)) return false;
  const detail = str(raw.command ?? raw.preview ?? raw.description ?? raw.message ?? raw.question ?? raw.tool) ?? JSON.stringify(raw, null, 2);
  // Hermes ne propose pas toujours « pour toute la conversation » : un choix absent de sa liste serait refusé.
  const choices = Array.isArray(raw.choices) ? raw.choices.filter((c): c is string => APPROVAL_CHOICES.includes(c)) : [];
  const approval: Approval = { id: randomUUID(), requestId, generation, detail, ...(choices.length ? { choices } : {}), state: "pending" };
  approvals.push(approval);
  // Pour la notification (alertPending) : ce qu'il veut faire en mots simples, si Hermes le dit en entier.
  const phrase = readable(raw);
  if (phrase) phrases.set(approval, phrase);
  deadlines.set(approval, deadline(raw));
  return true;
}

/** La phrase lisible et la date limite de chaque approbation, gardées hors du message (elles ne se synchronisent pas). */
const phrases = new WeakMap<Approval, string>();
const deadlines = new WeakMap<Approval, number>();

/** Ajoute une question de l'agent (outil clarify) si elle n'est pas déjà connue. */
function addQuestion(reply: Message, raw: Record<string, unknown>): boolean {
  const requestId = str(raw.prompt_id ?? raw.request_id);
  const questions = (reply.questions ??= []);
  if (!requestId || questions.some((q) => q.requestId === requestId)) return false;
  const choices = Array.isArray(raw.choices) ? raw.choices.filter((c): c is string => typeof c === "string" && c.trim() !== "") : [];
  questions.push({
    id: randomUUID(),
    requestId,
    generation: typeof raw.execution_generation === "number" ? raw.execution_generation : undefined,
    question: questionText(str(raw.question) ?? ""),
    choices,
    ...(raw.multi_select === true && choices.length > 1 ? { multiple: true } : {}),
    state: "pending",
  });
  return true;
}

/** La question n'attend plus de réponse. */
function closeQuestion(reply: Message, requestId: string | undefined): boolean {
  const question = reply.questions?.find((q) => q.requestId === requestId && q.state === "pending");
  if (!question) return false;
  question.state = "closed";
  return true;
}

/** Question sans la dernière ligne que Hermes ajoute pour les messageries (« Reply "skip" to skip this question. »). */
function questionText(text: string): string {
  return text.replace(/\n[^\n]*["“”«»„「']\s*skip\s*["“”«»„」'][^\n]*$/i, "").trim();
}

/** Libellé d'un choix, sans la marque « (Recommended) » que Hermes ajoute au premier. */
function choiceLabel(choice: string): string {
  return choice.replace(/\s*\(Recommended\)\s*$/i, "").trim();
}

/** La réponse est finie : une étape qui n'a pas dit son résultat n'a pas échoué pour autant, elle est « sans résultat ». */
function settle(m: Message, status: Status): void {
  m.status = status;
  delete m.interim;
  for (const tool of m.tools ?? []) if (tool.status === "running") tool.status = status === "done" || status === "passed" ? "done" : "unknown";
}

function usageOf(raw: unknown): Usage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, number>;
  return { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_tokens };
}

/** Les coûts de tout le tour (choix, concertation, réponse) vont sur la réponse. */
function add(total: Usage, part: Usage | undefined): void {
  if (!part) return;
  for (const key of ["input", "output", "cacheRead"] as const) {
    if (typeof part[key] === "number") total[key] = (total[key] ?? 0) + part[key];
  }
}

function str(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function isPass(text: string): boolean {
  return /^\W*pass\W*$/i.test(text.trim());
}

/** Retire « Prénom : » en tête d'une réponse (l'app affiche déjà le nom), comme apps/desktop/src/shared/text.ts. */
function stripSpeakerName(text: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`^\\s*(\\*\\*)?${escaped}(\\*\\*)?\\s*[:：]\\s*`, "i"), "");
}
