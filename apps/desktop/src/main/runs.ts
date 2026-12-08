/**
 * Une tâche confiée à Hermes : lance le run, suit ses événements, et tient à jour
 * le message de l'agent dans la conversation.
 */
import { randomUUID } from "node:crypto";
import type { Agent, ApprovalChoice, Attachment, ChatMessage, Conversation, QuestionAnswer, ServiceAnswer } from "../shared/types";
import { applyAnswer } from "../shared/answers";
import { choiceLabel, questionText } from "../shared/text";
import { networkErrorMessage, type HermesClient, type HermesEvent, type HermesRun, type RunInput } from "./hermes";
import { sendFailure, type SendFailure } from "../shared/outbox";
import { followRun } from "./follow";
import { scheduleSave } from "./conversations";

export type Publish = (conversation: Conversation, message: ChatMessage) => void;

/** Client Hermes d'un profil dédié, ou de l'agent Hermes par défaut sans profil. */
export type Connect = (profile?: string) => HermesClient;

/**
 * Un tour de parole : ce que l'agent reçoit, dans quelle session, avec quelle identité. `started` : le run vient de
 * partir (il a son identifiant), par exemple pour le lier au navigateur du Mac.
 */
export type Turn = {
  input: RunInput;
  sessionId: string;
  instructions: string;
  idempotencyKey: string;
  started?: () => void;
  /**
   * Le run ne part pas, faute de réseau (shared/outbox.ts) : les messages de l'utilisateur peuvent attendre dans la
   * boîte d'envoi au lieu d'une réponse en erreur. Renvoie true s'ils attendent (la réponse s'est effacée).
   */
  unsent?: (failure: SendFailure) => boolean;
  /** Le départ du run est joué : parti (`sent`), en attente du réseau (`held`), ou en échec (`failed`). */
  departed?: (outcome: "sent" | "held" | "failed") => void;
};

/** Prévenus du départ (ou de la reprise) de chaque run : push.ts le signale au service, qui le suit. */
const started = new Set<(conversation: Conversation, reply: ChatMessage) => void>();

export function onRunStarted(listener: (conversation: Conversation, reply: ChatMessage) => void): void {
  started.add(listener);
}

/** Après chaque run fini : delegations.ts y cherche les sous-tâches lancées en arrière-plan. `since` : son début. */
type Ended = (client: HermesClient, conversation: Conversation, reply: ChatMessage, sessionId: string, since: number, publish: Publish) => Promise<void>;
const ended = new Set<Ended>();

export function onRunEnded(listener: Ended): void {
  ended.add(listener);
}

/** Suivis en cours, par identifiant de message. */
const active = new Map<string, { runId: string; abort: AbortController }>();
/** Réponses dont le run part (sans identifiant pour l'instant), par identifiant de message. */
const starting = new Set<string>();
/** Messages transmis pendant un run mais pas appliqués (`pending_steer`), par identifiant de réponse. */
const leftovers = new Map<string, string>();

/** Une réponse restée en cours sans identifiant de run : l'app a été fermée (ou iOS l'a suspendue) pendant son départ. */
const LOST = "L'app s'est fermée pendant que la réponse partait : elle n'a pas pu être suivie. Réessaie.";
/** `run.interrupted` : Hermes s'est arrêté ou a redémarré pendant la réponse. Un Stop, lui, donne `run.cancelled`. */
const INTERRUPTED = "Interrompu : l'agent de ton serveur a redémarré pendant la réponse. Réessaie.";

export function isRunning(messageId: string): boolean {
  return active.has(messageId);
}

export function userMessage(text: string, attachments: Attachment[] = []): ChatMessage {
  return { id: randomUUID(), role: "user", text, createdAt: Date.now(), ...(attachments.length ? { attachments } : {}) };
}

/** Réponse d'un agent (ou de l'assistant d'une conversation libre), liée au profil Hermes qui va l'exécuter. */
export function agentMessage(agent: Agent | undefined): ChatMessage {
  return {
    id: randomUUID(),
    role: "assistant",
    agentId: agent?.id,
    profile: agent?.engine?.profile,
    text: "",
    createdAt: Date.now(),
    status: "running",
    tools: [],
    approvals: [],
  };
}

/** « Réessayer » : la réponse repart de zéro, à la même place et sous le même identifiant (un nouveau run la remplit). */
export function restartMessage(reply: ChatMessage, agent: Agent | undefined): void {
  const { id } = reply;
  for (const key of Object.keys(reply)) delete reply[key as keyof ChatMessage];
  Object.assign(reply, agentMessage(agent), { id });
}

/**
 * Lance le tour de l'agent dans `reply` et attend qu'il se termine.
 * Renvoie le texte transmis pendant le run que l'agent n'a pas eu l'occasion d'appliquer (`pending_steer`).
 */
export async function runTurn(connect: Connect, conversation: Conversation, reply: ChatMessage, turn: Turn, publish: Publish): Promise<string | undefined> {
  const since = Date.now();
  let departed = false;
  const depart = (outcome: "sent" | "held" | "failed") => {
    if (departed) return;
    departed = true;
    turn.departed?.(outcome);
  };
  try {
    const client = connect(reply.profile);
    starting.add(reply.id);
    let run: HermesRun;
    try {
      run = await client.createRun(turn.input, turn.sessionId, turn.idempotencyKey, turn.instructions).finally(() => starting.delete(reply.id));
    } catch (e) {
      // Pas de réseau : le message attend dans la boîte d'envoi, sans réponse en erreur (outbox.ts).
      const failure = turn.unsent ? sendFailure(e) : null;
      if (failure && reply.status === "running" && turn.unsent!(failure)) {
        depart("held");
        return undefined;
      }
      throw e;
    }
    depart(run.run_id ? "sent" : "failed");
    if (!run.run_id) throw new Error("Le serveur n'a pas renvoyé d'identifiant de tâche.");
    // Arrêtée pendant le départ (ici ou sur un autre appareil) : le run s'arrête aussitôt.
    if (reply.status !== "running") {
      await client.stop(run.run_id).catch(() => {});
      return undefined;
    }
    reply.runId = run.run_id;
    publish(conversation, reply);
    turn.started?.();
    for (const listener of started) listener(conversation, reply);
    await track(client, conversation, reply, publish);
    for (const listener of ended) await listener(client, conversation, reply, turn.sessionId, since, publish).catch((e: Error) => console.error(e.message));
  } catch (e) {
    finish(conversation, reply, publish, { status: "error", error: networkErrorMessage(e) });
    depart("failed");
  }
  const leftover = leftovers.get(reply.id);
  leftovers.delete(reply.id);
  return leftover;
}

/** Transmet un message à l'agent pendant qu'il travaille (sans l'interrompre). Renvoie false si ce n'est plus possible. */
export async function steerRun(connect: Connect, reply: ChatMessage, text: string): Promise<boolean> {
  if (!reply.runId || !active.has(reply.id)) return false;
  try {
    return await connect(reply.profile).steer(reply.runId, text);
  } catch {
    return false;
  }
}

/**
 * Reprend le suivi d'un run resté en cours (par exemple après un redémarrage de l'app). Sans identifiant de run, plus
 * rien à suivre : la réponse passe en échec, avec « Réessayer », au lieu de rester en cours pour toujours. `sessionId` :
 * sa session, pour ce qui suit chaque run (`onRunEnded`), comme après `runTurn`.
 */
export async function resumeRun(connect: Connect, conversation: Conversation, reply: ChatMessage, publish: Publish, sessionId?: string): Promise<void> {
  if (active.has(reply.id) || starting.has(reply.id)) return;
  if (!reply.runId) return finish(conversation, reply, publish, { status: "error", error: LOST });
  // Le flux de Hermes rejoue le run depuis le début : on repart de zéro, mais on garde ce qui était affiché.
  const shown = { text: reply.text, tools: reply.tools };
  reply.text = "";
  reply.tools = [];
  for (const listener of started) listener(conversation, reply);
  try {
    const client = connect(reply.profile);
    await track(client, conversation, reply, publish);
    // Les sous-tâches lancées en arrière-plan pendant la réponse (delegations.ts), le moteur de secours… : sans ça, une
    // réponse reprise au lancement ne les signalait pas, et l'agent ne revenait jamais avec la suite annoncée.
    if (sessionId) for (const listener of ended) await listener(client, conversation, reply, sessionId, reply.createdAt, publish).catch((e: Error) => console.error(e.message));
  } catch (e) {
    finish(conversation, reply, publish, { status: "error", error: networkErrorMessage(e) });
  }
  // Hermes ne connaissait plus le run : ce qu'il avait déjà écrit et fait reste lisible.
  if (reply.status === "error" && !reply.text && !reply.tools?.length && (shown.text || shown.tools?.length)) {
    finish(conversation, reply, publish, { status: "error", text: shown.text, tools: shown.tools });
  }
}

/**
 * Arrête toutes les réponses en cours de la conversation. Une réponse sans identifiant de run (il n'est pas encore
 * arrivé, ou l'app a été fermée avant) n'a rien à arrêter chez Hermes : elle se clôt, et runTurn arrête le run s'il part.
 */
export async function stopRun(connect: Connect, conversation: Conversation, publish: Publish): Promise<void> {
  const replies = conversation.messages.filter((m) => m.role === "assistant" && m.status === "running");
  await Promise.all(
    replies.map(async (reply) => {
      if (reply.runId) {
        try {
          await connect(reply.profile).stop(reply.runId);
        } catch {
          /* le run est peut-être déjà terminé */
        }
      }
      finish(conversation, reply, publish, { status: "stopped" });
    }),
  );
}

export async function answerApproval(
  connect: Connect,
  conversation: Conversation,
  messageId: string,
  approvalId: string,
  choice: ApprovalChoice,
  publish: Publish,
): Promise<void> {
  const reply = conversation.messages.find((m) => m.id === messageId);
  const approval = reply?.approvals?.find((a) => a.id === approvalId);
  // « Réessaie » après une coupure : la carte est « failed », ses boutons marchent de nouveau (comme une question).
  if (!reply?.runId || !approval || (approval.state !== "pending" && approval.state !== "failed")) return;
  approval.state = "sending";
  approval.error = undefined;
  publish(conversation, reply);
  try {
    await connect(reply.profile).approve(reply.runId, approval.requestId, approval.generation, choice);
    approval.state = "answered";
    approval.answer = choice;
  } catch (e) {
    approval.state = "failed";
    approval.error = networkErrorMessage(e);
  }
  publish(conversation, reply);
}

/** Répond à une question de l'agent. Si elle n'attendait plus (réponse donnée ailleurs, délai passé), elle se clôt. */
export async function answerQuestion(
  connect: Connect,
  conversation: Conversation,
  messageId: string,
  questionId: string,
  answer: QuestionAnswer,
  publish: Publish,
): Promise<void> {
  const reply = conversation.messages.find((m) => m.id === messageId);
  const question = reply?.questions?.find((q) => q.id === questionId);
  if (!reply?.runId || !question || (question.state !== "pending" && question.state !== "failed")) return;
  question.state = "sending";
  question.error = undefined;
  publish(conversation, reply);
  try {
    if (!question.requestId || question.generation === undefined) throw new Error("Le serveur n'a pas donné de quoi répondre à cette question.");
    const taken = await connect(reply.profile).clarify(reply.runId, question.requestId, question.generation, wireAnswer(answer));
    question.state = taken ? "answered" : "closed";
    if (taken) question.answer = shownAnswer(answer);
  } catch (e) {
    question.state = "failed";
    question.error = networkErrorMessage(e);
  }
  publish(conversation, reply);
}

/** Ce que l'outil reçoit : le libellé ou le texte, et pour plusieurs choix un tableau JSON de libellés (comme ailleurs dans Hermes). */
function wireAnswer(answer: QuestionAnswer): string {
  return Array.isArray(answer) ? JSON.stringify(answer) : answer;
}

function shownAnswer(answer: QuestionAnswer): string {
  return Array.isArray(answer) ? answer.map(choiceLabel).join(", ") : choiceLabel(answer);
}

async function track(client: HermesClient, conversation: Conversation, reply: ChatMessage, publish: Publish): Promise<void> {
  const runId = reply.runId!;
  const abort = new AbortController();
  active.set(reply.id, { runId, abort });
  const started = Date.now();
  /** Questions vues dans l'état du run : disparues ensuite, elles n'attendent plus. */
  const seen = new Set<string>();

  const onEvent = (event: HermesEvent): boolean => {
    // Déjà close par la synchro (le service en a écrit la fin pendant la veille du Mac ou de l'iPhone) : on cesse de la
    // suivre, sans y toucher. Au réveil plus d'une heure après, Hermes ne connaît plus le run, et son « run perdu »
    // remettait en échec une réponse finie, sur tous les appareils.
    if (reply.status !== "running") return true;
    if (event.event === "run.completed" && typeof event.pending_steer === "string" && event.pending_steer.trim()) {
      leftovers.set(reply.id, event.pending_steer.trim());
    }
    const done = applyEvent(reply, event);
    if (done) reply.durationMs = Date.now() - started;
    conversation.updatedAt = Date.now();
    publish(conversation, reply);
    return done;
  };

  try {
    await followRun(client, runId, abort.signal, onEvent, (run) => {
      if (applyPendingControls(reply, run, seen)) publish(conversation, reply);
    });
  } finally {
    abort.abort();
    active.delete(reply.id);
    scheduleSave();
  }
}

/** Applique un événement Hermes au message. Renvoie true quand la tâche est terminée. */
function applyEvent(reply: ChatMessage, e: HermesEvent): boolean {
  const tools = (reply.tools ??= []);
  switch (e.event) {
    case "message.delta":
      if (typeof e.delta === "string") reply.text += e.delta;
      reply.interim = undefined;
      return false;
    case "message.interim":
      if (typeof e.text === "string") reply.interim = e.text;
      return false;
    case "tool.started":
      tools.push({ id: randomUUID(), tool: String(e.tool ?? "outil"), preview: str(e.preview), status: "running" });
      return false;
    case "tool.completed": {
      const tool = tools.findLast((t) => t.status === "running" && t.tool === String(e.tool)) ?? tools.findLast((t) => t.status === "running");
      if (tool) {
        tool.status = e.error ? "error" : "done";
        tool.durationS = typeof e.duration === "number" ? e.duration : undefined;
      }
      return false;
    }
    case "subagent.start":
      tools.push({ id: randomUUID(), tool: "sous-agent", preview: str(e.goal ?? e.task ?? e.summary), status: "running" });
      return false;
    case "subagent.complete": {
      const sub = tools.findLast((t) => t.tool === "sous-agent" && t.status === "running");
      if (sub) sub.status = "done";
      return false;
    }
    case "run.completed": {
      const output = typeof e.output === "string" ? e.output : "";
      if (output) reply.text = output; // la version finale fait foi
      reply.usage = usage(e.usage);
      settle(reply, "done");
      return true;
    }
    case "run.failed":
      reply.error = str(e.error) ?? "La tâche a échoué.";
      settle(reply, "error");
      return true;
    case "run.steered":
      return false;
    case "run.cancelled":
      settle(reply, "stopped");
      return true;
    case "run.interrupted":
      reply.error = INTERRUPTED;
      settle(reply, "error");
      return true;
    case "clarify.request":
      addQuestion(reply, e);
      return false;
    default:
      // `*.settled` : le serveur a réglé la demande (réponse donnée ailleurs, délai passé). `approval.responded` : notre réponse.
      if (e.event.endsWith(".settled")) closeQuestion(reply, str(e.prompt_id));
      else if (e.event.includes("approval") && !e.event.endsWith(".responded")) addApproval(reply, e);
      return false;
  }
}

/**
 * Approbations et questions en attente dans l'état du run : on ajoute les nouvelles. Une question vue ici puis
 * disparue n'attend plus (réponse donnée sur un autre appareil, délai passé) : on la clôt. Une approbation vue puis
 * disparue sans réponse d'ici est réglée ailleurs (`settled`) ; si c'était depuis l'écran verrouillé, l'enregistrement
 * `answer` du service dit ensuite laquelle (`answeredByService`).
 */
function applyPendingControls(reply: ChatMessage, run: HermesRun, seen: Set<string>): boolean {
  const controls = run.pending_controls ?? [];
  let changed = false;
  for (const control of controls) changed = (control.kind === "clarify" ? addQuestion(reply, control) : addApproval(reply, control)) || changed;
  const waiting = new Set(controls.map((c) => str(c.prompt_id)));
  for (const question of reply.questions ?? []) {
    if (!question.requestId) continue;
    if (waiting.has(question.requestId)) seen.add(question.requestId);
    else if (seen.has(question.requestId)) changed = closeQuestion(reply, question.requestId) || changed;
  }
  const asked = new Set(controls.filter((c) => c.kind !== "clarify").map((c) => str(c.prompt_id ?? c.request_id ?? c.id)));
  for (const approval of reply.approvals ?? []) {
    if (!approval.requestId) continue;
    const key = `approval:${approval.requestId}`;
    if (asked.has(approval.requestId)) seen.add(key);
    else if (seen.has(key) && (approval.state === "pending" || approval.state === "failed")) {
      approval.state = "settled";
      delete approval.error;
      changed = true;
    }
  }
  return changed;
}

/**
 * Réponses du service (`answer`) arrivées avant leur demande ici : une réponse reprise après une veille de l'iPhone
 * (resumeRun) rejoue ses événements, et la demande, quand elle revient, est réglée tout de suite.
 */
const early = new Map<string, ServiceAnswer[]>();

/**
 * Une réponse donnée par le service depuis l'écran verrouillé (sync.ts, enregistrement `answer`) : la carte de cette
 * réponse est réglée, qu'elle soit menée ici ou ailleurs. Renvoie true si le message a changé.
 */
export function answeredByService(message: ChatMessage, answer: ServiceAnswer): boolean {
  if (applyAnswer(message, answer)) return true;
  const known = [...(message.approvals ?? []), ...(message.questions ?? [])].some((x) => x.requestId === answer.requestId);
  if (!known && !message.onServer && message.status === "running") {
    early.set(message.id, [...(early.get(message.id) ?? []), answer]);
    if (early.size > 100) early.delete(early.keys().next().value!);
  }
  return false;
}

/** Une demande qui arrive ici : déjà réglée depuis l'écran verrouillé ? */
function answeredEarly(reply: ChatMessage): void {
  for (const answer of early.get(reply.id) ?? []) applyAnswer(reply, answer);
}

const APPROVAL_CHOICES: readonly string[] = ["once", "session", "always", "deny"] satisfies ApprovalChoice[];

/** Ajoute une demande d'approbation si elle n'est pas déjà connue. */
function addApproval(reply: ChatMessage, raw: Record<string, unknown>): boolean {
  const requestId = str(raw.prompt_id ?? raw.request_id ?? raw.id);
  const generation = typeof raw.execution_generation === "number" ? raw.execution_generation : undefined;
  const approvals = (reply.approvals ??= []);
  if (approvals.some((a) => a.requestId === requestId && a.generation === generation)) return false;
  const detail =
    str(raw.command ?? raw.preview ?? raw.description ?? raw.message ?? raw.question ?? raw.tool) ??
    JSON.stringify(raw, null, 2);
  // Hermes ne propose pas toujours « pour toute la conversation » : un choix absent de sa liste serait refusé.
  const choices = Array.isArray(raw.choices) ? raw.choices.filter((c): c is ApprovalChoice => APPROVAL_CHOICES.includes(c)) : [];
  approvals.push({ id: randomUUID(), requestId, generation, detail, ...(choices.length ? { choices } : {}), state: "pending" });
  answeredEarly(reply);
  return true;
}

/** Ajoute une question de l'agent (outil clarify) si elle n'est pas déjà connue. */
function addQuestion(reply: ChatMessage, raw: Record<string, unknown>): boolean {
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
  answeredEarly(reply);
  return true;
}

/** La question n'attend plus de réponse. */
function closeQuestion(reply: ChatMessage, requestId: string | undefined): boolean {
  const question = reply.questions?.find((q) => q.requestId === requestId && q.state === "pending");
  if (!question) return false;
  question.state = "closed";
  return true;
}

/** La réponse est finie : une étape qui n'a pas dit son résultat n'a pas échoué pour autant, elle est « sans résultat ». */
function settle(reply: ChatMessage, status: NonNullable<ChatMessage["status"]>): void {
  reply.status = status;
  reply.interim = undefined;
  for (const tool of reply.tools ?? []) if (tool.status === "running") tool.status = status === "done" ? "done" : "unknown";
  // La tâche est finie : ses questions n'attendent plus.
  for (const question of reply.questions ?? []) if (question.state === "pending") question.state = "closed";
}

function finish(conversation: Conversation, reply: ChatMessage, publish: Publish, patch: Partial<ChatMessage>): void {
  const tracking = active.get(reply.id);
  tracking?.abort.abort();
  active.delete(reply.id);
  Object.assign(reply, patch);
  settle(reply, patch.status ?? "error");
  conversation.updatedAt = Date.now();
  publish(conversation, reply);
  scheduleSave();
}

export function usage(raw: unknown): ChatMessage["usage"] {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, number>;
  return { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_tokens };
}

function str(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}
