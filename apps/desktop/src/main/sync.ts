/**
 * Synchronisation entre tes appareils (Mac, iPhone, iPad), par le service Orion de ton serveur (`apps/sync`).
 *
 * Chaque appareil garde ses fichiers (userData) et les tient à jour avec le serveur :
 * - ce qui change ici part au serveur : agents, conversations et leurs messages, mémoires des agents, profil ;
 * - ce qui change ailleurs est annoncé par un flux SSE, puis appliqué ici comme une modification locale.
 * Le service est servi avec Hermes (`<adresse>/orion/v1`) et accepte la même clé. Sans lui, rien ne se passe.
 * S'il annonce la fonction « groups », c'est lui qui mène les tours de parole des groupes (`groups.ts`).
 *
 * Règles :
 * - une donnée est un enregistrement (sorte, identifiant) ; en cas de conflit, la modification la plus récente gagne ;
 * - seules les différences partent : `sync.json` garde l'empreinte de chaque donnée telle que le serveur l'a ;
 * - une suppression ne part que si l'utilisateur a supprimé (`changes.ts`), jamais parce qu'une donnée manque ici ;
 * - restent sur l'appareil : la clé de l'appareil, le thème, la taille du texte, les notifications.
 */
import { app } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent, BrainPage, Brief, ChatMessage, Conversation, HeldSend, Lesson, Preferences, Routine, RoutineIdea, Skill, SyncStatus, UserDocument } from "../shared/types";
import type { ServiceAnswer } from "../shared/types";
import { dropAgent, listAgents, putAgent } from "./agents";
import { allAgentMemories, putAgentMemory, type Entries } from "./agentMemory";
import { onChanged, takeRemovals, type RecordKind } from "./changes";
import { allConversations, dropConversation, putConversation, putMessage } from "./conversations";
import { getConversation, scheduleSave } from "./conversations";
import { isServiceAnswer } from "../shared/answers";
import { clearDocuments, dropDocument, putDocument } from "./documents";
import { clearSkills, dropSkill, putSkill } from "./skills";
import { clearLessons, dropLesson, putLesson } from "./lessons";
import { clearRoutines, dropIdea, dropRoutine, putIdea, putRoutine } from "./routines";
import { clearSends, dropSend, putSend } from "./sends";
import { clearBriefs, dropBrief, putBrief } from "./brief";
import { clearBrain, dropBrainPage, putBrainPage } from "./brain";
import { getPreferences, setPreferences } from "./preferences";
import { isRunning } from "./runs";
import { answeredByService } from "./runs";
import { resolveSettings } from "./settings";
import { readSse } from "./sse";
import { Backoff, OPEN_MS, Silence, TICK_MS } from "./watchdog";
import { dropViewRecord, dropViewsOf, putViewRecord, viewRecords } from "./views";
import { pinRecords, putPinRecord } from "./library";
import { pinsToSend } from "../shared/library";
import { putMemoryNote } from "./memory";
import { clearRules, putRuleRecord, ruleRecords } from "./sendRules";
import { rulesToSend } from "../shared/sendRules";
import { clearTrust, dropRequest, grantRecords, putGrantRecord, putRequest } from "./trust";
import { grantsToSend } from "../shared/trust";
import type { AccessRequest } from "../shared/types";
import { clearGroupStates, putGroupState } from "./holds";
import { clearAgentMail, putAgentMail, putMailAddress, wellFormedAgentMail, wellFormedMailAddress } from "./agentMail";
import { isGroupState } from "../shared/holds";

/** Une donnée d'ici. `at` : sa date de modification, quand elle en a une (agents, conversations). */
type Local = { kind: RecordKind; id: string; parent?: string; data: object; at?: number };
/**
 * Une donnée du serveur (`data: null` : supprimée). Les documents, seul le service les écrit : ils ne repartent jamais d'ici.
 * De même les adresses des agents et leurs mails (`mailAddress`, `agentMail`, ticket #50).
 */
type Remote = { kind: RecordKind | "document" | "routine" | "routineIdea" | "send" | "brief" | "skill" | "lesson" | "answer" | "brainPage" | "memoryNote" | "access" | "groupState" | "mailAddress" | "agentMail"; id: string; parent: string | null; data: object | null; at: number; rev: number; device: string };
type Change = { kind: RecordKind; id: string; parent?: string; data: object | null; at: number };

type State = {
  device: string;
  /** Le serveur avec lequel ces empreintes ont été échangées : un autre serveur repart de zéro. */
  server: string;
  /** Dernière révision reçue. */
  cursor: number;
  /** Empreinte de chaque donnée telle que le serveur l'a. */
  sent: Record<string, string>;
  /** Suppressions faites ici, pas encore envoyées. */
  removals: { kind: RecordKind; id: string }[];
  /** Réponses en cours sur un autre appareil : c'est lui qui les suit. */
  elsewhere: string[];
  /** Les sortes de fiches que l'app savait lire à sa dernière réception (absent : une app d'avant 0.2.47). */
  kinds?: string[];
};

export type SyncUpdate = {
  agents: boolean;
  conversations: boolean;
  preferences: boolean;
  documents: boolean;
  /** La bibliothèque des savoir-faire (`skill`), que seul le service écrit, comme les documents. */
  skills: boolean;
  /** Les fiches des routines (`routine`), que seul le service écrit, comme les documents. */
  routines: boolean;
  /** Les vues dans la conversation (views.ts). */
  views: boolean;
  /** `led` : réponse menée par le service du serveur (tour de groupe) ; `before` : son état ici avant. */
  messages: { conversationId: string; message: ChatMessage; after: string | null; led: boolean; before?: ChatMessage["status"] }[];
};

export type SyncDeps = {
  /** Des données modifiées ailleurs viennent d'être appliquées ici : l'interface se met à jour. */
  applied: (update: SyncUpdate) => void;
  status: (status: SyncStatus) => void;
};

/** L'« appareil » sous lequel le service du serveur écrit les tours de groupe qu'il mène (apps/sync/src/groups.ts). */
const SERVICE_DEVICE = "orion-sync";
/** L'ordre d'application et d'envoi : une conversation avant ses messages. */
const ORDER: Remote["kind"][] = ["profile", "agent", "agentMemory", "conversation", "message", "view", "viewItem", "document", "routine", "routineIdea", "send", "brief", "skill", "lesson", "libraryPin", "brainPage", "memoryNote", "sendRule", "grant", "access", "groupState", "mailAddress", "agentMail"];
const BATCH_BYTES = 3_000_000;
const BATCH_COUNT = 400;

const file = () => join(app.getPath("userData"), "sync.json");

let deps: SyncDeps = { applied: () => {}, status: () => {} };
let state: State;
let status: SyncStatus = { state: "off" };
/** Ce que le service sait faire en plus de la synchro (`features` de /health). */
let features: string[] = [];
/** Appelés chaque fois que le service est joint et que ce qu'il sait faire est (re)lu (push.ts s'y enregistre). */
const ready = new Set<() => void>();
let lastEmit = 0;
let target: { url: string; token: string } | null = null;
let stream: AbortController | null = null;
let queue: Promise<void> = Promise.resolve();
let pushTimer: ReturnType<typeof setTimeout> | undefined;
let firstDirty: number | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
/** Le dernier signe du service sur le flux, et le délai avant de s'y reconnecter (watchdog.ts). */
const silence = new Silence();
const backoff = new Backoff();
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
/** Le flux se tait depuis plus de 40 s : la bande « Connexion à ton serveur perdue » (ChatView). */
let lost = false;
/**
 * Messages qui ne partent pas encore au serveur : la réponse dont le run est en train de partir pour un message de
 * l'utilisateur (`holdBack`) ; s'il n'y a pas de réseau, elle disparaît et le message attend (outbox.ts).
 */
const unpublished = new Set<string>();
let firstSynced: () => void = () => {};
const firstSync = new Promise<void>((resolve) => (firstSynced = resolve));

// ---------------------------------------------------------------- Démarrage et état

/**
 * La première synchro après le lancement est faite, ou impossible (pas de service, serveur injoignable) : ce que le
 * service a écrit pendant que l'app était fermée (la fin d'une réponse, watch.ts) est arrivé.
 */
export function firstSyncDone(): Promise<void> {
  return firstSync;
}

export function startSync(next: SyncDeps): void {
  deps = next;
  state = loadState();
  backupOnce();
  onChanged(() => {
    const removals = takeRemovals();
    if (removals.length) {
      state.removals.push(...removals);
      saveState();
    }
    schedulePush();
  });
  void connect().finally(firstSynced);
  // Filet : si le flux s'est tu sans qu'on le voie, on va voir quand même.
  setInterval(() => target && status.state !== "absent" && void run(pull), 5 * 60_000);
  setInterval(watch, TICK_MS);
}

/** L'adresse ou le jeton du serveur a changé. */
export function restartSync(): void {
  stream?.abort();
  stream = null;
  target = null;
  void connect();
}

/**
 * Retour au premier plan (la fenêtre reprend le focus, l'app iOS revient) : on rattrape tout de suite. Service absent
 * ou en erreur : on revérifie (il vient peut-être d'être installé).
 */
export function syncOnFocus(): void {
  if (!target || status.state === "absent" || status.state === "error") void connect();
  else {
    void run(exchange);
    // Un flux qui se tait depuis 20 s est peut-être mort sans le dire (le Mac sortait de veille) : on le rouvre.
    if (!stream || silence.quiet() > 20_000) listen();
    else void refreshFeatures();
  }
}

export function syncStatus(): SyncStatus {
  return view();
}

export async function syncNow(): Promise<SyncStatus> {
  if (!target || status.state === "absent" || status.state === "error") await connect();
  else await run(exchange);
  return view();
}

/** Le service du serveur mène les tours de parole des groupes : l'app lui confie chaque message de groupe. */
export function groupsOnServer(): boolean {
  return target !== null && features.includes("groups");
}

/** Le service du serveur montre l'écran des agents (`screen.ts`). */
/** Le service sait faire `feature` (« watch », « push »…), d'après son dernier /health. */
export function serviceHas(feature: string): boolean {
  return target !== null && features.includes(feature);
}

/** L'identifiant de cet appareil auprès du service. */
export function deviceId(): string | null {
  return state?.device ?? null;
}

export function onServiceReady(listener: () => void): void {
  ready.add(listener);
}

function announce(): void {
  for (const listener of ready) listener();
}

export function screenOnServer(): boolean {
  return target !== null && features.includes("screen");
}

/** L'adresse du serveur où répond le service (sans `/` final), s'il est configuré. */
export function serviceUrl(): string | null {
  return target?.url ?? null;
}

/** Requête au service (tours de groupe, écran), avec la clé du serveur. Sans `body` : une lecture (GET). */
export function callService<T>(path: string, body?: unknown): Promise<T> {
  return call<T>(path, body);
}

/** Ce qu'il faut pour qu'un autre que fetch lise au service (iOS télécharge lui-même un gros document) : adresse et clé. */
export type ServiceRequest = { url: string; headers: Record<string, string> };

export function serviceRequest(path: string): ServiceRequest {
  if (!target) throw new Error("Serveur non configuré.");
  return { url: `${target.url}/orion/v1${path}`, headers: { Authorization: `Bearer ${target.token}` } };
}

/** Requête brute au service (un fichier à télécharger ou à envoyer), avec la clé du serveur. */
export async function fetchService(path: string, init: RequestInit = {}): Promise<Response> {
  if (!target) throw new Error("Serveur non configuré.");
  const headers = { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${target.token}` };
  return fetch(`${target.url}/orion/v1${path}`, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(180_000) });
}

/**
 * Le service écrit lui-même ce message (puis y ajoute qui répond) : cet appareil ne le lui renvoie pas, sinon sa
 * version sans la suite l'emporterait. `release` : le service ne l'a finalement pas reçu, il repart par la synchro.
 */
export function claim(message: ChatMessage): void {
  state.sent[`message:${message.id}`] = hash(message);
  saveState();
}

export function release(message: ChatMessage): void {
  delete state.sent[`message:${message.id}`];
  saveState();
  schedulePush();
}

/** La réponse ne part pas au serveur tant que son run n'est pas parti (orchestrator.ts) : sans réseau, elle s'efface. */
export function holdBack(messageId: string): void {
  unpublished.add(messageId);
}

export function letGo(messageId: string): void {
  if (unpublished.delete(messageId)) schedulePush();
}

/** Les derniers messages que le service a écrits (en mémoire) : un tour de groupe qu'il a accepté écrit le message. */
const fromService = new Set<string>();

function noteFromService(messageId: string): void {
  fromService.add(messageId);
  if (fromService.size > 500) fromService.delete(fromService.values().next().value!);
}

/**
 * Le service a déjà écrit ce message : il a accepté son tour, même si sa réponse s'est perdue en route (groups.ts). Le
 * message ne va pas dans la boîte d'envoi : il ne repartirait pas une seconde fois.
 */
export function writtenByService(messageId: string): boolean {
  return fromService.has(messageId);
}

/** Ne part pas (encore) au serveur : un message qui attend dans la boîte d'envoi (outbox.ts), ou une réponse retenue. */
function staysHere(rec: Local): boolean {
  return rec.kind === "message" && (unpublished.has(rec.id) || Boolean((rec.data as ChatMessage).outbox));
}

/** Réponse en cours sur un autre appareil : ce n'est pas à celui-ci de la reprendre. */
export function runsElsewhere(messageId: string): boolean {
  return state?.elsewhere.includes(messageId) ?? false;
}

function loadState(): State {
  try {
    const saved = JSON.parse(readFileSync(file(), "utf8")) as Partial<State>;
    if (saved.device) {
      return { device: saved.device, server: saved.server ?? "", cursor: saved.cursor ?? 0, sent: saved.sent ?? {}, removals: saved.removals ?? [], elsewhere: saved.elsewhere ?? [], ...(saved.kinds ? { kinds: saved.kinds } : {}) };
    }
  } catch {
    /* premier lancement */
  }
  return { device: randomUUID(), server: "", cursor: 0, sent: {}, removals: [], elsewhere: [], kinds: [...ORDER] };
}

/** Les fichiers d'avant la toute première synchro de cet appareil, gardés une fois pour toutes (`*.avant-synchro.json`). */
function backupOnce(): void {
  for (const name of ["agents", "conversations", "agent-memory", "preferences"]) {
    const source = join(app.getPath("userData"), `${name}.json`);
    const copy = join(app.getPath("userData"), `${name}.avant-synchro.json`);
    if (existsSync(copy) || !existsSync(source)) continue;
    writeFileSync(copy, readFileSync(source, "utf8"), { mode: 0o600 });
  }
}

function saveState(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  renameSync(tmp, file());
}

function setStatus(next: SyncStatus): void {
  const changedState = next.state !== status.state || (next.state === "error" && status.state === "error" && next.error !== status.error);
  status = next;
  // « Synchronisé » se met à jour au plus toutes les 30 s : pendant une réponse, les envois se succèdent.
  if (changedState || Date.now() - lastEmit > 30_000) {
    lastEmit = Date.now();
    deps.status(view());
  }
}

/** L'état, avec le dernier signe du service et la connexion perdue, quand le service est là. */
function view(): SyncStatus {
  if (status.state !== "ok" && status.state !== "error") return status;
  return { ...status, ...(silence.heard ? { heard: silence.heard } : {}), ...(lost ? { lost: true as const } : {}) };
}

function setLost(next: boolean): void {
  if (next === lost) return;
  lost = next;
  lastEmit = Date.now();
  deps.status(view());
}

// ---------------------------------------------------------------- Connexion au service

async function connect(): Promise<void> {
  clearTimeout(retryTimer);
  const { url, token } = resolveSettings();
  if (!url || !token) {
    target = null;
    features = [];
    setStatus({ state: "off" });
    return;
  }
  target = { url: url.replace(/\/+$/, ""), token };
  try {
    const res = await fetch(`${target.url}/orion/v1/health`, { signal: AbortSignal.timeout(15_000) });
    const health = (await res.json().catch(() => null)) as Health | null;
    features = featuresOf(health);
    if (!res.ok || health?.service !== "orion-sync") {
      features = [];
      setStatus({ state: "absent" });
      retryTimer = setTimeout(() => void connect(), 10 * 60_000);
      return;
    }
  } catch (e) {
    setStatus({ state: "error", error: describe(e) });
    retryTimer = setTimeout(() => void connect(), 60_000);
    return;
  }
  if (state.server !== target.url) {
    state = { ...state, server: target.url, cursor: 0, sent: {}, elsewhere: [] };
    saveState();
    // Les documents et les routines sont ceux d'un serveur : ceux de l'autre ne sont plus là.
    clearDocuments();
    clearSkills();
    clearLessons();
    clearRoutines();
    clearBriefs();
    clearSends();
    clearBrain();
    clearRules();
    clearTrust();
    clearGroupStates();
    clearAgentMail();
  }
  await run(exchange);
  listen();
  announce();
}

type Health = { service?: string; features?: unknown };

function featuresOf(health: Health | null): string[] {
  return Array.isArray(health?.features) ? health.features.filter((f): f is string => typeof f === "string") : [];
}

/** Le service a pu être mis à jour (il redémarre, le flux se reconnecte) : on relit ce qu'il sait faire. */
async function refreshFeatures(): Promise<void> {
  if (!target) return;
  try {
    const res = await fetch(`${target.url}/orion/v1/health`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return;
    features = featuresOf((await res.json()) as Health);
    announce();
  } catch {
    /* injoignable : on garde ce qu'on savait */
  }
}

/**
 * Le flux des changements : à chaque révision nouvelle, on va chercher la suite. Le chien de garde (`watch`) le rouvre
 * quand il se tait plus de 40 s ; fini ou en échec, il se rouvre après un délai qui double, de 0,5 à 10 s.
 */
function listen(): void {
  stream?.abort();
  clearTimeout(reconnectTimer);
  if (!target) return;
  void refreshFeatures();
  const abort = new AbortController();
  stream = abort;
  silence.arm();
  const { url, token } = target;
  let first = true;
  const heard = () => {
    silence.beat();
    setLost(false);
    if (!first) return;
    // La connexion est bonne : la prochaine coupure repart de 0,5 s, et on rattrape ce qui a pu manquer pendant le trou.
    first = false;
    backoff.reset();
    void run(exchange);
  };
  void (async () => {
    // Une réponse qui ne vient pas : la connexion ne se fera pas.
    const opening = setTimeout(() => abort.abort(), OPEN_MS);
    const res = await fetch(`${url}/orion/v1/events`, { headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" }, signal: abort.signal }).finally(() => clearTimeout(opening));
    if (!res.ok || !res.body) throw new Error(`Le serveur a répondu ${res.status}.`);
    for await (const event of readSse(res.body, heard)) {
      heard();
      const rev = (JSON.parse(event.data) as { rev?: unknown }).rev;
      if (typeof rev === "number" && rev > state.cursor) void run(pull);
    }
  })()
    .catch(() => {})
    .finally(() => {
      if (stream !== abort) return;
      stream = null;
      // Coupé par le chien de garde : on se reconnecte tout de suite ; sinon, après le délai.
      const delay = abort.signal.reason === SILENT ? 0 : backoff.next();
      reconnectTimer = setTimeout(() => stream === null && target && listen(), delay);
    });
}

const SILENT = "silence";

/** Toutes les 5 s : un flux muet depuis plus de 40 s est tenu pour mort, et rouvert. */
function watch(): void {
  if (!target || status.state === "off" || status.state === "absent") {
    setLost(false);
    return;
  }
  const look = silence.look();
  // Réveil (veille du Mac, app iOS suspendue) : la connexion est sans doute morte en route.
  if (look === "woke") return status.state === "error" ? void connect() : listen();
  setLost(silence.lost());
  if (look === "silent" && stream) stream.abort(SILENT);
}

/** Une opération à la fois : l'état (curseur, empreintes) n'est jamais modifié par deux à la fois. */
function run(task: () => Promise<void>): Promise<void> {
  queue = queue.then(task).then(
    () => setStatus({ state: "ok", at: Date.now() }),
    (e: unknown) => {
      console.error(`Synchro : ${(e as Error)?.stack ?? String(e)}`);
      setStatus({ state: "error", error: describe(e) });
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => void connect(), 60_000);
    },
  );
  return queue;
}

async function exchange(): Promise<void> {
  await pull();
  await push();
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  if (!target) throw new Error("Serveur non configuré.");
  const res = await fetch(`${target.url}/orion/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${target.token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let message = `Le service de synchro a répondu ${res.status}.`;
    try {
      message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
    } catch {
      /* corps non JSON */
    }
    // `status` : le service a répondu ; une coupure du réseau n'en a pas (shared/outbox.ts).
    throw Object.assign(new Error(message), { status: res.status });
  }
  return JSON.parse(text) as T;
}

function describe(e: unknown): string {
  const cause = (e as { cause?: { message?: string } })?.cause?.message;
  return cause ?? (e as Error)?.message ?? String(e);
}

// ---------------------------------------------------------------- Recevoir

async function pull(): Promise<void> {
  const firstSync = state.cursor === 0 && Object.keys(state.sent).length === 0;
  const received: Remote[] = [];
  // Une version d'avant a pu recevoir des fiches d'une sorte qu'elle ne savait pas lire (les savoir-faire, pour l'app
  // 0.2.45), les écarter, puis avancer quand même : elle ne les redemandait jamais. La première réception d'une version
  // qui en sait plus relit donc tout depuis le début. Ce qui est déjà ici ne change pas (mêmes empreintes).
  let cursor = ORDER.every((kind) => state.kinds?.includes(kind)) ? state.cursor : 0;
  for (;;) {
    const page = await call<{ changes: Remote[]; more: boolean; latest: number }>(`/changes?since=${cursor}`);
    // La base du serveur est repartie de zéro : on renvoie tout ce qu'on a.
    if (page.latest < cursor) {
      state = { ...state, cursor: 0, sent: {}, elsewhere: [] };
      saveState();
      return pull();
    }
    received.push(...page.changes);
    if (page.changes.length) cursor = page.changes[page.changes.length - 1].rev;
    if (!page.more) break;
  }
  if (received.length) apply(received, firstSync);
  state.cursor = Math.max(cursor, state.cursor);
  state.kinds = [...ORDER];
  saveState();
}

/** Applique ce qui vient du serveur, dans l'ordre : profil, agents, mémoires, conversations, messages. */
function apply(received: Remote[], firstSync: boolean): void {
  const latest = new Map<string, Remote>();
  for (const r of received) latest.set(`${r.kind}:${r.id}`, r);
  const ordered = [...latest.values()].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.rev - b.rev);
  const local = snapshot();
  const update: SyncUpdate = { agents: false, conversations: false, preferences: false, documents: false, skills: false, routines: false, views: false, messages: [] };

  /** Les réponses du service (`answer`), appliquées après les messages qu'elles règlent. */
  const answers: Remote[] = [];
  for (const r of ordered) {
    const key = `${r.kind}:${r.id}`;
    if (r.kind === "message" && r.device === SERVICE_DEVICE) noteFromService(r.id);
    // Un feu vert donné depuis l'écran verrouillé (ticket 8) : écrit par le service seul, il ne repart jamais d'ici.
    if (r.kind === "answer") {
      if (r.data !== null && wellFormed(r)) answers.push(r);
      continue;
    }
    // Les lignes « Retenu / Oublié » d'une réponse, pour la mémoire de Hermes (ticket #19) : écrites par le service seul.
    if (r.kind === "memoryNote") {
      if (r.data === null || wellFormed(r)) putMemoryNote(r.id, r.data as { items?: unknown } | null, r.at);
      continue;
    }
    if (r.kind === "document") {
      update.documents = (r.data === null ? dropDocument(r.id) : wellFormed(r) && putDocument({ ...(r.data as UserDocument), id: r.id })) || update.documents;
      continue;
    }
    if (r.kind === "skill") {
      update.skills = (r.data === null ? dropSkill(r.id) : wellFormed(r) && putSkill({ ...(r.data as Skill), name: r.id })) || update.skills;
      continue;
    }
    // Le carnet d'erreurs (lessons.ts) : l'interface le suit par ses propres avis.
    if (r.kind === "lesson") {
      if (r.data === null) dropLesson(r.id);
      else if (wellFormed(r)) putLesson({ ...(r.data as Lesson), id: r.id });
      continue;
    }
    if (r.kind === "routine") {
      update.routines = (r.data === null ? dropRoutine(r.id) : wellFormed(r) && putRoutine({ ...(r.data as Routine), key: r.id })) || update.routines;
      continue;
    }
    if (r.kind === "send") {
      update.routines = (r.data === null ? dropSend(r.id) : wellFormed(r) && putSend({ ...(r.data as HeldSend), id: r.id })) || update.routines;
      continue;
    }
    if (r.kind === "routineIdea") {
      update.routines = (r.data === null ? dropIdea(r.id) : wellFormed(r) && putIdea({ ...(r.data as RoutineIdea), id: r.id })) || update.routines;
      continue;
    }
    // Les vues : la plus récente gagne, ici comme sur le serveur (views.ts compare les dates).
    if (r.kind === "view" || r.kind === "viewItem") {
      if (r.data === null) update.views = dropViewRecord(r.kind, r.id) || update.views;
      else if (wellFormed(r)) update.views = putViewRecord(r.kind, r.id, r.parent, r.data, r.at) || update.views;
      else console.warn(`Synchro : ${key} ignoré (données illisibles).`);
      if (r.data === null) delete state.sent[key];
      else state.sent[key] = hash(r.data);
      continue;
    }
    if (r.kind === "brief") {
      update.routines = (r.data === null ? dropBrief(r.id) : wellFormed(r) && putBrief({ ...(r.data as Brief), day: r.id })) || update.routines;
      continue;
    }
    // Le cerveau (brain.ts) : seul le service l'écrit ; l'interface le suit par ses propres avis.
    if (r.kind === "brainPage") {
      if (r.data === null) dropBrainPage(r.id);
      else if (wellFormed(r)) putBrainPage(r.id, r.data as BrainPage);
      continue;
    }
    // Les épingles de la bibliothèque (library.ts) : la plus récente gagne ; l'interface les suit par ses propres avis.
    if (r.kind === "libraryPin") {
      if (r.data === null || wellFormed(r)) putPinRecord(r.id, r.parent, r.data, r.at);
      else console.warn(`Synchro : ${key} ignoré (données illisibles).`);
      state.sent[key] = hash(r.data);
      continue;
    }
    // Les règles des envois (sendRules.ts, ticket 42) : la plus récente gagne ; l'interface les suit par ses propres avis.
    if (r.kind === "sendRule") {
      if (r.data === null || wellFormed(r)) putRuleRecord(r.id, r.data, r.at);
      else console.warn(`Synchro : ${key} ignoré (données illisibles).`);
      state.sent[key] = hash(r.data);
      continue;
    }
    // Les niveaux de confiance (trust.ts, ticket 7) : les autorisations (la plus récente gagne), et les cartes de lecture
    // et de modification, que seul le service écrit. L'interface les suit par ses propres avis.
    if (r.kind === "grant") {
      if (r.data === null || wellFormed(r)) putGrantRecord(r.id, r.data, r.at);
      else console.warn(`Synchro : ${key} ignoré (données illisibles).`);
      state.sent[key] = hash(r.data);
      continue;
    }
    if (r.kind === "access") {
      if (r.data === null) dropRequest(r.id);
      else if (wellFormed(r)) putRequest({ ...(r.data as AccessRequest), id: r.id });
      continue;
    }
    // Les pauses d'un groupe (« stop @Léa », ticket 16) : écrites par le service seul ; l'interface les suit par ses avis.
    if (r.kind === "groupState") {
      if (r.data === null || wellFormed(r)) putGroupState(r.id, isGroupState(r.data) ? r.data : null, r.at);
      continue;
    }
    // Le courrier des agents (agentMail.ts, ticket #50) : écrit par le service seul, il ne repart jamais d'ici ; l'onglet
    // Courrier et la boîte le suivent par leurs propres avis. Jamais le corps d'un mail.
    if (r.kind === "mailAddress") {
      if (r.data === null || wellFormed(r)) putMailAddress(r.id, r.data);
      continue;
    }
    if (r.kind === "agentMail") {
      if (r.data === null || wellFormed(r)) putAgentMail(r.id, r.parent, r.data);
      continue;
    }
    const mine = local.get(key);
    if (r.data === null) {
      delete state.sent[key];
      if (mine) remove(r, update);
      continue;
    }
    // Une donnée qui n'a pas la forme attendue ne s'applique jamais : mieux vaut la manquer que l'abîmer ici.
    if (!wellFormed(r)) {
      console.warn(`Synchro : ${key} ignoré (données illisibles).`);
      continue;
    }
    const remoteHash = hash(r.data);
    if (mine) {
      const mineHash = hash(mine.data);
      if (mineHash === remoteHash) {
        state.sent[key] = remoteHash;
        continue;
      }
      // Le serveur rend exactement ce qu'on lui a envoyé (l'écho de notre envoi), et c'est déjà changé ici depuis (la
      // réponse a fini, Stop) : la version d'ici est la plus récente, elle partira au prochain envoi. Sans ça, l'écho
      // remettait une réponse finie « en cours », et sa fin ne repartait jamais.
      if (state.sent[key] === remoteHash) continue;
      // Modifiée ici aussi, pas encore envoyée : la plus récente gagne (elle partira au prochain envoi).
      if (state.sent[key] !== mineHash && keepLocal(mine, r, firstSync)) continue;
    }
    if (!write(r, update, (mine?.data as ChatMessage | undefined)?.status)) continue;
    state.sent[key] = remoteHash;
  }
  for (const r of answers) answered(r, update);
  if (update.agents || update.conversations || update.preferences || update.documents || update.skills || update.routines || update.views || update.messages.length) deps.applied(update);
}

/**
 * Une réponse du service à une demande de Hermes (`answer`) : la carte du message est réglée ici (runs.ts), et le
 * message repart au serveur comme une réponse donnée d'ici. Un message menant ailleurs se met à jour de même.
 */
function answered(r: Remote, update: SyncUpdate): void {
  const conversation = r.parent ? getConversation(r.parent) : undefined;
  const answer = r.data as ServiceAnswer;
  const message = conversation?.messages.find((m) => m.id === answer.messageId);
  if (!conversation || !message) return;
  const before = message.status;
  if (!answeredByService(message, answer)) return;
  scheduleSave();
  const index = conversation.messages.indexOf(message);
  update.messages.push({ conversationId: conversation.id, message, after: index > 0 ? conversation.messages[index - 1].id : null, led: false, before });
  update.conversations = true;
}

function wellFormed(r: Remote): boolean {
  const d = r.data as Record<string, unknown> | null;
  if (!d || typeof d !== "object" || Array.isArray(d)) return false;
  switch (r.kind) {
    case "agent":
      return typeof d.name === "string" && typeof d.createdAt === "number";
    case "conversation":
      return (d.kind === "direct" || d.kind === "group") && Array.isArray(d.agentIds) && typeof d.sessionId === "string";
    case "message":
      return (d.role === "user" || d.role === "assistant") && typeof d.text === "string" && typeof d.createdAt === "number" && typeof r.parent === "string";
    case "agentMemory":
      return Array.isArray(d.memory) && Array.isArray(d.user);
    case "profile":
      return true;
    case "document":
      return typeof d.name === "string" && typeof d.path === "string" && typeof d.size === "number" && typeof d.addedAt === "number";
    case "routine":
      return typeof d.name === "string" && typeof d.jobId === "string" && typeof d.state === "string";
    case "routineIdea":
      return typeof d.name === "string" && typeof d.why === "string" && typeof (d.schedule as { expr?: unknown } | undefined)?.expr === "string";
    case "send":
      return Array.isArray(d.previews) && typeof d.state === "string" && typeof d.createdAt === "number";
    case "view":
      return typeof d.type === "string" && typeof d.key === "string" && !!d.spec && typeof d.spec === "object";
    case "viewItem":
      return typeof d.viewId === "string" && typeof r.parent === "string";
    case "skill":
      return typeof d.title === "string" && typeof d.summary === "string" && typeof d.origin === "string";
    case "lesson":
      return typeof d.agentId === "string" && typeof d.rule === "string" && typeof d.mistake === "string" && (d.state === "proposed" || d.state === "kept") && typeof d.createdAt === "number";
    case "brief":
      return Array.isArray(d.needsYou) && Array.isArray(d.meetings) && Array.isArray(d.mail) && typeof d.summary === "string";
    case "libraryPin":
      return typeof d.key === "string" && typeof d.kind === "string" && typeof r.parent === "string";
    case "sendRule":
      return (d.effect === "ask" || d.effect === "allow") && typeof d.label === "string";
    case "grant":
      return (d.scope === "agent" || d.scope === "conversation") && typeof d.agentId === "string" && typeof d.type === "string" && typeof d.label === "string";
    case "access":
      return (d.kind === "read" || d.kind === "write") && typeof d.state === "string" && Array.isArray(d.actions) && Array.isArray(d.choices) && typeof d.summary === "string";
    case "answer":
      return typeof r.parent === "string" && isServiceAnswer(d);
    case "brainPage":
      return typeof d.title === "string" && typeof d.type === "string" && Array.isArray(d.entries) && typeof d.updatedAt === "number";
    case "memoryNote":
      return Array.isArray(d.items);
    case "groupState":
      return isGroupState(d);
    case "mailAddress":
      return wellFormedMailAddress(d);
    case "agentMail":
      return wellFormedAgentMail(r.parent, d);
  }
}

function keepLocal(mine: Local, remote: Remote, firstSync: boolean): boolean {
  if (mine.at !== undefined) return mine.at > remote.at;
  // Un message qui attend dans la boîte d'envoi reste ici, sauf si le service l'a écrit : il l'a reçu (un tour de
  // groupe accepté, dont la réponse s'est perdue en route), et il n'attend plus.
  if (mine.kind === "message" && (mine.data as ChatMessage).outbox) return remote.device !== SERVICE_DEVICE;
  if (mine.kind === "message") return isRunning(mine.id);
  // Profil, mémoire d'un agent : à la première synchro, ce que le serveur a déjà l'emporte.
  return !firstSync;
}

function write(r: Remote, update: SyncUpdate, before?: ChatMessage["status"]): boolean {
  const data = r.data as object;
  switch (r.kind) {
    case "agent":
      putAgent({ ...(data as Agent), id: r.id });
      update.agents = true;
      return true;
    case "agentMemory":
      // Une vieille app (sans historique) qui ne dit rien de neuf : celle d'ici reste, et ne repart pas (ticket #19).
      if (putAgentMemory(r.id, data as Entries) === "kept") {
        const mine = allAgentMemories()[r.id];
        if (mine) state.sent[`agentMemory:${r.id}`] = hash(mine);
        return false;
      }
      return true;
    case "profile": {
      const { name, address, costModel, weeklyLimit, timeZone, brief } = data as Partial<Preferences>;
      // L'import de mémoire (ticket #43) : une vieille app réécrit la fiche sans lui, ce qui ne l'efface pas ici.
      const { memoryImport } = data as Partial<Preferences>;
      // Ce qui part sans te demander (ticket 42) : une vieille app réécrit la fiche sans lui, ce qui ne l'efface pas ici.
      const { sends } = data as Partial<Preferences>;
      // « Apprendre de mes conversations, la nuit » (ticket #11), « Prépare les brouillons tout seul » (ticket #10) et
      // « Remplir le cerveau avec mes mails » (ticket #25) : de même.
      const { dream, briefDrafts, brainMail } = data as Partial<Preferences>;
      setPreferences({
        ...(name !== undefined ? { name } : {}),
        ...(address ? { address } : {}),
        ...(costModel ? { costModel } : {}),
        ...(weeklyLimit ? { weeklyLimit } : {}),
        ...(typeof timeZone === "string" && timeZone ? { timeZone } : {}),
        ...(brief && typeof brief === "object" ? { brief } : {}),
        ...(memoryImport && typeof memoryImport === "object" ? { memoryImport } : {}),
        ...(sends && typeof sends === "object" ? { sends } : {}),
        ...(typeof dream === "boolean" ? { dream } : {}),
        ...(typeof briefDrafts === "boolean" ? { briefDrafts } : {}),
        ...(typeof brainMail === "boolean" ? { brainMail } : {}),
      });
      update.preferences = true;
      return true;
    }
    case "conversation":
      putConversation({ ...(data as Omit<Conversation, "messages">), id: r.id });
      update.conversations = true;
      return true;
    case "document":
    case "routine":
    case "routineIdea":
    case "send":
    case "brief":
    case "skill":
    case "lesson":
    case "view":
    case "viewItem":
    case "libraryPin":
    case "sendRule":
    case "grant":
    case "access":
    case "answer":
    case "brainPage":
    case "memoryNote":
    case "groupState":
    case "mailAddress":
    case "agentMail":
      return false; // appliqués à part (apply)
    case "message": {
      if (!r.parent) return false;
      const message = { ...(data as ChatMessage), id: r.id };
      const placed = putMessage(r.parent, message);
      if (!placed) return false; // conversation supprimée ici entre-temps
      state.elsewhere = state.elsewhere.filter((id) => id !== r.id);
      if (message.status === "running" && r.device !== state.device) state.elsewhere.push(r.id);
      update.messages.push({ conversationId: r.parent, message, after: placed.after, led: r.device === SERVICE_DEVICE, before });
      update.conversations = true;
      return true;
    }
  }
}

function remove(r: Remote, update: SyncUpdate): void {
  if (r.kind === "agent" && dropAgent(r.id)) update.agents = update.conversations = true;
  else if (r.kind === "conversation" && dropConversation(r.id)) {
    dropViewsOf(r.id);
    update.conversations = update.views = true;
  }
  else if (r.kind === "agentMemory") putAgentMemory(r.id, null);
}

// ---------------------------------------------------------------- Envoyer

/** Regroupe les modifications d'une rafale (une réponse arrive mot par mot) : au plus 4 s d'attente. */
function schedulePush(): void {
  if (!target || status.state === "absent" || status.state === "off") return;
  const now = Date.now();
  firstDirty ??= now;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(
    () => {
      firstDirty = null;
      void run(push);
    },
    now - firstDirty > 3000 ? 0 : 1000,
  );
}

async function push(): Promise<void> {
  const removals = [...state.removals];
  const out: (Change & { key: string; hash: string | null })[] = removals.map((r) => ({ ...r, data: null, at: Date.now(), key: `${r.kind}:${r.id}`, hash: null }));
  for (const [key, rec] of snapshot()) {
    if (staysHere(rec)) continue;
    const h = hash(rec.data);
    if (state.sent[key] !== h) out.push({ kind: rec.kind, id: rec.id, parent: rec.parent, data: rec.data, at: rec.at ?? Date.now(), key, hash: h });
  }
  // Les épingles de la bibliothèque, désépinglées comprises (`data: null`) : seulement à un service qui les connaît,
  // sinon il refuserait tout l'envoi (apps/sync/src/server.ts, validChanges). Elles restent alors sur l'appareil.
  for (const pin of pinsToSend(pinRecords(), features)) {
    const key = `libraryPin:${pin.id}`;
    const h = hash(pin.data);
    if (state.sent[key] !== h) out.push({ kind: "libraryPin", id: pin.id, parent: pin.parent, data: pin.data, at: pin.at, key, hash: h });
  }
  // Les règles des envois, retirées comprises (`data: null`) : seulement à un service qui annonce `sends-review`.
  for (const rule of rulesToSend(ruleRecords(), features)) {
    const key = `sendRule:${rule.id}`;
    const h = hash(rule.data);
    if (state.sent[key] !== h) out.push({ kind: "sendRule", id: rule.id, data: rule.data, at: rule.at, key, hash: h });
  }
  // Les autorisations, retirées comprises (`data: null`) : seulement à un service qui annonce `trust` (ticket 7).
  for (const grant of grantsToSend(grantRecords(), features)) {
    const key = `grant:${grant.id}`;
    const h = hash(grant.data);
    if (state.sent[key] !== h) out.push({ kind: "grant", id: grant.id, ...(grant.parent ? { parent: grant.parent } : {}), data: grant.data, at: grant.at, key, hash: h });
  }
  if (out.length === 0) return;
  out.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));

  let rejected = false;
  for (const batch of batches(out)) {
    const res = await call<{ applied: boolean[] }>("/changes", {
      device: state.device,
      changes: batch.map(({ kind, id, parent, data, at }) => ({ kind, id, parent, data, at })),
    });
    batch.forEach((c, i) => {
      if (!res.applied[i]) rejected = true;
      else if (c.hash === null) delete state.sent[c.key];
      else state.sent[c.key] = c.hash;
    });
  }
  state.removals = state.removals.slice(removals.length);
  saveState();
  // Le serveur avait plus récent : on le récupère.
  if (rejected) await pull();
}

function* batches<T extends { data: object | null }>(changes: T[]): Generator<T[]> {
  let batch: T[] = [];
  let bytes = 0;
  for (const change of changes) {
    const size = change.data ? JSON.stringify(change.data).length : 0;
    if (batch.length && (bytes + size > BATCH_BYTES || batch.length >= BATCH_COUNT)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(change);
    bytes += size;
  }
  if (batch.length) yield batch;
}

// ---------------------------------------------------------------- Ce qu'il y a ici

function snapshot(): Map<string, Local> {
  const map = new Map<string, Local>();
  const add = (rec: Local) => map.set(`${rec.kind}:${rec.id}`, rec);
  for (const agent of listAgents()) {
    // Orion jamais modifié (créé au premier lancement de cet appareil) : il ne l'emporte sur aucune autre version.
    add({ kind: "agent", id: agent.id, data: agent, at: agent.master && agent.updatedAt === agent.createdAt ? 0 : agent.updatedAt });
  }
  for (const [agentId, entries] of Object.entries(allAgentMemories())) add({ kind: "agentMemory", id: agentId, data: entries });
  const { name, address, costModel, weeklyLimit, timeZone, brief } = getPreferences();
  const { memoryImport, sends, dream, briefDrafts, brainMail } = getPreferences();
  add({
    kind: "profile",
    id: "me",
    data: {
      name,
      address,
      costModel,
      weeklyLimit,
      ...(timeZone ? { timeZone } : {}),
      ...(brief ? { brief } : {}),
      ...(memoryImport ? { memoryImport } : {}),
      ...(sends ? { sends } : {}),
      ...(dream !== undefined ? { dream } : {}),
      ...(briefDrafts !== undefined ? { briefDrafts } : {}),
      ...(brainMail !== undefined ? { brainMail } : {}),
    },
  });
  for (const conversation of allConversations()) {
    const { messages, ...meta } = conversation;
    add({ kind: "conversation", id: conversation.id, data: meta, at: conversation.updatedAt });
    for (const message of messages) add({ kind: "message", id: message.id, parent: conversation.id, data: message });
  }
  // Un service qui ne connaît pas les vues refuserait tout l'envoi (apps/sync/src/server.ts, validChanges) : elles restent ici.
  if (serviceHas("views")) for (const rec of viewRecords()) add(rec);
  return map;
}

/** JSON aux clés triées : le serveur (jsonb) ne garde pas l'ordre des clés, l'empreinte ne doit pas en dépendre. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonical(v))).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(record[k])}`).join(",")}}`;
}

/** Empreinte courte (cyrb53) d'une donnée. */
function hash(value: unknown): string {
  const text = canonical(value);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
