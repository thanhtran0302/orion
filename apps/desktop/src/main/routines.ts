/**
 * Les routines des agents (ticket 9) : leurs fiches arrivent du service du serveur par la synchro (`routine`, sync.ts),
 * qui seul les écrit ; les actions (créer, modifier, mettre en pause, reprendre, lancer, supprimer, annuler) passent par
 * lui (apps/sync/src/routines.ts). Gardées sur l'appareil (routines.json) pour s'afficher hors ligne.
 *
 * Les routines sur événement (ticket 49, apps/sync/src/triggers.ts) : un agent les crée d'un bloc ```orion-trigger```
 * à la fin de sa réponse (`noticeTriggers`), la fiche les crée aussi. C'est le service qui les fait partir : l'app lui
 * donne la consigne de l'agent (`instructions`), à la création et chaque fois qu'elle change.
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Agent, ChatMessage, Conversation, Routine, RoutineContact, RoutineIdea, RoutineInput, RoutineRun, RoutineSources } from "../shared/types";
import { onceAt } from "../shared/reminders";
import { isHandle, triggerBlocks } from "../shared/triggers";
import { listAgents } from "./agents";
import { getConversation } from "./conversations";
import * as native from "./deviceNative";
import { tryMessageRoutine } from "./messageTriggers";
import { instructionsFor } from "./persona";
import { fetchService, onServiceReady, serviceHas } from "./sync";

const file = () => join(app.getPath("userData"), "routines.json");
let store: Record<string, Routine> | null = null;
const listeners = new Set<(list: Routine[]) => void>();

function load(): Record<string, Routine> {
  if (!store) {
    try {
      store = JSON.parse(readFileSync(file(), "utf8")) as Record<string, Routine>;
    } catch {
      store = {}; // premier lancement
    }
  }
  return store;
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(load()), { mode: 0o600 });
  renameSync(tmp, file());
  const list = listRoutines();
  for (const listener of listeners) listener(list);
  // Une routine sur événement sans la consigne de son agent : le service l'attend (`syncInstructions`).
  if (list.some((r) => r.trigger && !r.trigger.instructions)) soonInstructions();
}

/** L'interface suit les routines (`orion:routines`). */
export function onRoutines(listener: (list: Routine[]) => void): void {
  listeners.add(listener);
}

/** Le serveur sait gérer les routines (fonction « routines » d'Orion Sync, ou « triggers » pour celles sur événement). */
export function routinesAvailable(): boolean {
  return serviceHas("routines") || serviceHas("triggers");
}

/** Les routines, la prochaine d'abord. Vide si le serveur ne les gère pas. */
export function listRoutines(): Routine[] {
  if (!routinesAvailable()) return [];
  return Object.values(load()).sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.name.localeCompare(b.name));
}

/** Une fiche venue du serveur (synchro). Renvoie true si elle a changé. */
export function putRoutine(routine: Routine): boolean {
  const routines = load();
  if (JSON.stringify(routines[routine.key]) === JSON.stringify(routine)) return false;
  routines[routine.key] = routine;
  save();
  return true;
}

export function dropRoutine(key: string): boolean {
  const routines = load();
  if (!routines[key]) return false;
  delete routines[key];
  save();
  return true;
}

/** Un autre serveur : ses routines ne sont pas celles d'ici. */
export function clearRoutines(): void {
  store = {};
  save();
  ideas = {};
  saveIdeas();
}

// ---------------------------------------------------------------- Les idées du rêve de nuit

const ideasFile = () => join(app.getPath("userData"), "routine-ideas.json");
let ideas: Record<string, RoutineIdea> | null = null;
const ideaListeners = new Set<(list: RoutineIdea[]) => void>();

function loadIdeas(): Record<string, RoutineIdea> {
  if (!ideas) {
    try {
      ideas = JSON.parse(readFileSync(ideasFile(), "utf8")) as Record<string, RoutineIdea>;
    } catch {
      ideas = {};
    }
  }
  return ideas;
}

function saveIdeas(): void {
  const tmp = ideasFile() + ".tmp";
  writeFileSync(tmp, JSON.stringify(loadIdeas()), { mode: 0o600 });
  renameSync(tmp, ideasFile());
  const list = listIdeas();
  for (const listener of ideaListeners) listener(list);
}

/** L'interface suit les idées (`orion:ideas`). */
export function onIdeas(listener: (list: RoutineIdea[]) => void): void {
  ideaListeners.add(listener);
}

/** Les idées de la nuit, la plus appuyée d'abord. Vide si le serveur ne rêve pas. */
export function listIdeas(): RoutineIdea[] {
  if (!serviceHas("ideas")) return [];
  return Object.values(loadIdeas()).sort((a, b) => b.seen.messages - a.seen.messages || a.name.localeCompare(b.name));
}

export function putIdea(idea: RoutineIdea): boolean {
  const all = loadIdeas();
  if (JSON.stringify(all[idea.id]) === JSON.stringify(idea)) return false;
  all[idea.id] = idea;
  saveIdeas();
  return true;
}

export function dropIdea(id: string): boolean {
  const all = loadIdeas();
  if (!all[id]) return false;
  delete all[id];
  saveIdeas();
  return true;
}

/** Une action au service : sa réponse, ou son message d'erreur en mots simples. */
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!routinesAvailable()) throw new Error("Ton serveur doit être mis à jour pour gérer les routines.");
  let res: Response;
  try {
    res = await fetchService(path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error("Les routines sont injoignables. Vérifie ta connexion à Internet.");
  }
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(data.error?.message ?? "Ce changement n'a pas pu se faire. Réessaie dans un instant.");
  return data;
}

const path = (key: string, action = "") => `/routines/${encodeURIComponent(key)}${action ? `/${action}` : ""}`;

/** Une fiche que le service vient de renvoyer : elle s'affiche tout de suite, sans attendre la synchro. */
function fresh(routine: Routine | null | undefined, key?: string): Routine | null {
  if (!routine) return null;
  const withKey = { ...routine, key: routine.key ?? key ?? "" };
  if (withKey.key) putRoutine(withKey);
  return withKey;
}

export async function createRoutine(input: RoutineInput): Promise<Routine | null> {
  const { routine } = await call<{ routine: (Routine & { key?: string }) | null }>("POST", "/routines", withInstructions(input));
  return routine ? fresh(routine, routine.key) : null;
}

export async function updateRoutine(key: string, input: RoutineInput): Promise<Routine | null> {
  const before = load()[key];
  const { routine } = await call<{ routine: (Routine & { key?: string }) | null }>("PATCH", path(key), withInstructions(input, before));
  // Passée d'« À heure fixe » à « Quand quelque chose arrive » (ou l'inverse) : une autre clé, l'ancienne fiche part.
  if (routine?.key && routine.key !== key) dropRoutine(key);
  return fresh(routine, routine?.key ?? key);
}

export async function pauseRoutine(key: string): Promise<void> {
  fresh((await call<{ routine: Routine | null }>("POST", path(key, "pause"))).routine, key);
}

export async function resumeRoutine(key: string): Promise<void> {
  fresh((await call<{ routine: Routine | null }>("POST", path(key, "resume"))).routine, key);
}

/** « Lancer maintenant », ou « Essayer » une routine sur événement : un message, c'est ce Mac qui le trouve et l'envoie. */
export async function runRoutine(key: string): Promise<void> {
  const routine = load()[key];
  if (routine?.trigger?.kind === "message") return tryMessageRoutine(routine);
  await call("POST", path(key, "run"));
}

export async function removeRoutine(key: string): Promise<void> {
  await call("DELETE", path(key));
  dropRoutine(key);
}

export async function undoRoutine(key: string, messageId: string): Promise<void> {
  await call("POST", path(key, "undo"), { messageId });
}

// ---------------------------------------------------------------- « Fait » et « Plus tard » d'un rappel (tickets 31 et 8)

/** Le service coche et redit un rappel, et écrit sur son message ce qu'on en a fait (apps/sync/src/reminders.ts). */
export function reminderActionsAvailable(): boolean {
  return serviceHas("reminder-actions");
}

/**
 * « Fait » sur le dernier passage d'un rappel (ou plus, `done` false), depuis la vue Rappels ou depuis son message
 * (`messageId`) : pour un rappel qui revient, seulement ce passage (Hermes ne sait pas en sauter un). Un service d'avant
 * ne le sait pas : la vue garde sa coche à elle.
 */
export async function reminderDone(key: string, done: boolean, messageId?: string): Promise<void> {
  if (!reminderActionsAvailable()) return;
  const { routine } = await call<{ routine: Routine | null }>("POST", path(key, "done"), { done, ...(messageId ? { messageId } : {}) });
  fresh(routine, key);
}

/**
 * « Plus tard » : le même rappel, une fois, à `at` (ms). Un rappel unique pas encore passé est déplacé ; sinon un rappel
 * unique de plus est créé. Le service le fait (et son message, `messageId`, dit quand il revient) ; un service d'avant
 * ne sait que les routines : on le fait ici, comme la vue Rappels le faisait.
 */
export async function remindLater(key: string, at: number, messageId?: string): Promise<void> {
  if (reminderActionsAvailable()) {
    const { routine } = await call<{ routine: (Routine & { key?: string }) | null }>("POST", path(key, "later"), { at, ...(messageId ? { messageId } : {}) });
    fresh(routine, routine?.key ?? key);
    return;
  }
  const r = load()[key];
  if (!r) throw new Error("Ce rappel n'existe plus.");
  // Une heure de l'appareil, lue dans le fuseau de l'utilisateur.
  const schedule = { kind: "once" as const, at: onceAt(new Date(at)) };
  if (r.schedule?.kind === "once" && r.state === "scheduled") {
    await updateRoutine(key, { schedule });
    return;
  }
  await createRoutine({
    name: r.name,
    ...(r.reminder ? { reminder: r.reminder } : { prompt: r.prompt }),
    schedule,
    ...(r.conversationId ? { conversationId: r.conversationId } : {}),
    ...(r.agentId ? { agentId: r.agentId } : {}),
  });
}

export async function routineRuns(key: string): Promise<RoutineRun[]> {
  return (await call<{ runs?: RoutineRun[] }>("GET", path(key, "runs"))).runs ?? [];
}

/** « Oui » : la routine est créée tout de suite, et l'idée disparaît. */
export async function acceptIdea(id: string): Promise<Routine | null> {
  const { routine } = await call<{ routine?: Routine }>("POST", `/ideas/${encodeURIComponent(id)}/accept`, {});
  dropIdea(id);
  return fresh(routine);
}

/** « Non merci » : l'idée disparaît et ne revient plus. */
export async function declineIdea(id: string): Promise<void> {
  await call("POST", `/ideas/${encodeURIComponent(id)}/decline`, {});
  dropIdea(id);
}

// ---------------------------------------------------------------- Les routines sur événement (ticket 49)

/**
 * La consigne de l'agent d'une routine sur événement, telle qu'il l'a dans sa conversation (persona.ts) : c'est le
 * service qui le fait travailler à chaque passage, il ne sait pas la calculer.
 */
function routineInstructions(conversationId: string | undefined, agentId: string | null | undefined): string | undefined {
  const conversation = conversationId ? getConversation(conversationId) : undefined;
  if (!conversation) return undefined;
  const agents = listAgents();
  const agent = agentId ? agents.find((a) => a.id === agentId) : undefined;
  const group = conversation.kind === "group";
  const members = group ? conversation.agentIds.flatMap((id) => agents.filter((a) => a.id === id)) : [];
  return instructionsFor(agent, agents, { conversation, members, owner: group ? undefined : agent });
}

/** Une routine sur événement part avec la consigne de son agent (ou celle de la routine qu'elle devient). */
function withInstructions(input: RoutineInput, before?: Routine): RoutineInput {
  const triggered = input.trigger || (before?.trigger && !input.schedule);
  if (!triggered || input.instructions) return input;
  const conversationId = input.conversationId ?? before?.conversationId;
  const agentId = input.conversationId ? input.agentId : (before?.agentId ?? null);
  const instructions = routineInstructions(conversationId, agentId);
  return instructions ? { ...input, instructions } : input;
}

const sent = new Map<string, string>();
let instructionsTimer: ReturnType<typeof setTimeout> | undefined;

function soonInstructions(): void {
  clearTimeout(instructionsTimer);
  instructionsTimer = setTimeout(() => void syncInstructions().catch((e: unknown) => console.error("Consigne des routines :", (e as Error).message)), 3000);
}

/**
 * Donne au service la consigne de chaque agent qui a une routine sur événement : au démarrage, quand une fiche arrive
 * sans elle, et toutes les 10 minutes (un agent a pu changer). Seulement quand elle a changé.
 */
export async function syncInstructions(): Promise<void> {
  if (!serviceHas("triggers")) return;
  const byAgent = new Map<string, Routine>();
  for (const r of Object.values(load())) if (r.trigger && r.conversationId && !byAgent.has(r.agentId ?? "")) byAgent.set(r.agentId ?? "", r);
  for (const [agentId, r] of byAgent) {
    const instructions = routineInstructions(r.conversationId, agentId || null);
    if (!instructions || (sent.get(agentId) === instructions && r.trigger?.instructions)) continue;
    await call("POST", "/routines/instructions", { agentId: agentId || null, instructions });
    sent.set(agentId, instructions);
  }
}

/** Au démarrage de l'app : la consigne des agents part au service dès qu'il répond. */
export function startRoutineInstructions(): void {
  onServiceReady(soonInstructions);
  setInterval(soonInstructions, 10 * 60_000);
}

/** Ce qui peut lancer une routine sur ce serveur, et si cet appareil est un Mac (lui seul écoute les messages). */
export function routineSources(): RoutineSources {
  return { mail: serviceHas("triggers-mail"), message: serviceHas("triggers-message"), hook: serviceHas("triggers-hook"), mac: native.deviceModel() === "mac", reminders: reminderActionsAvailable() };
}

/** L'adresse web entière d'une routine « Quand un service l'appelle » (« Afficher », « Copier »). */
export async function routineHook(key: string): Promise<string> {
  return (await call<{ url: string }>("GET", path(key, "hook"))).url;
}

/** « Changer d'adresse » : la nouvelle, entière ; l'ancienne ne marche plus. */
export async function rotateRoutineHook(key: string): Promise<string> {
  const { url, routine } = await call<{ url: string; routine: Routine | null }>("POST", `${path(key, "hook")}/rotate`, {});
  fresh(routine, key);
  return url;
}

/** Les contacts qui portent ce nom (Contacts autorisé dans le système), pour « Quand un message arrive ». */
export async function findContacts(query: string): Promise<RoutineContact[]> {
  const name = query.trim();
  if (!name || !native.deviceKinds().includes("contacts")) return [];
  if (!["granted", "limited"].includes(await native.permission("contacts").catch(() => "denied"))) return [];
  const found = (await native.query("contacts", { query: name, limit: 5 }).catch(() => ({ contacts: [] }))) as { contacts?: Record<string, unknown>[] };
  return (found.contacts ?? []).flatMap((c) => {
    const phones = ((c.phones as { value?: string }[] | undefined) ?? []).map((p) => p.value ?? "").filter(Boolean);
    const emails = ((c.emails as ({ value?: string } | string)[] | undefined) ?? []).map((e) => (typeof e === "string" ? e : (e.value ?? ""))).filter(Boolean);
    const handles = [...new Set([...phones, ...emails])].slice(0, 10);
    return c.name && handles.length ? [{ name: String(c.name), handles }] : [];
  });
}

type Publish = (conversation: Conversation, message: ChatMessage) => void;

/**
 * Les routines qu'un agent crée à la fin de sa réponse (blocs ```orion-trigger```) : chacune est créée au service, avec
 * sa consigne, et la carte « ⚡ À l'écoute » s'écrit sous la réponse. Un message « de Karim » : le contact est cherché
 * ici (sur le Mac, ou l'iPhone s'il permet Contacts) ; introuvable, la carte dit de le choisir dans la fiche. Sans la
 * fonction « triggers » du service, rien : le bloc reste caché, et l'agent n'en écrit pas (persona.ts).
 */
export async function noticeTriggers(conversation: Conversation, reply: ChatMessage, speaker: Agent | undefined, instructions: string, publish: Publish): Promise<void> {
  if (!serviceHas("triggers") || reply.status !== "done") return;
  const blocks = triggerBlocks(reply.text);
  if (blocks.length === 0) return;
  const changes = [...(reply.routines ?? [])];
  for (const [i, block] of blocks.entries()) {
    let when = block.when;
    if (when.kind === "message" && when.message.from && when.message.from.handles?.length === 0 && !isHandle(when.message.from.name)) {
      const wanted = when.message.from.name;
      const people = await findContacts(wanted).catch(() => []);
      const exact = people.filter((p) => p.name.toLowerCase() === wanted.toLowerCase());
      const person = exact.length === 1 ? exact[0] : people.length === 1 ? people[0] : undefined;
      if (person) when = { ...when, message: { ...when.message, from: { name: wanted, handles: person.handles } } };
    }
    try {
      const routine = await createRoutine({
        name: block.name,
        prompt: block.do,
        trigger: when,
        conversationId: conversation.id,
        agentId: speaker?.id ?? null,
        instructions,
        messageId: reply.id,
        source: `${reply.id}:${i}`,
      });
      if (routine) changes.splice(0, changes.length, ...changes.filter((c) => c.key !== routine.key), { key: routine.key, action: "created", name: routine.name, revision: "" });
    } catch (e) {
      console.error(`Routine de la réponse ${reply.id} :`, (e as Error).message);
    }
  }
  if (changes.length !== (reply.routines?.length ?? 0)) {
    reply.routines = changes;
    publish(conversation, reply);
  }
}
