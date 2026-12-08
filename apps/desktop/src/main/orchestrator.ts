/**
 * Orchestrateur des conversations : qui répond, dans quel ordre, et quand s'arrêter.
 *
 * - Conversation d'un agent : il répond. Conversation libre : l'assistant d'Orion répond.
 * - Un message qui @mentionne des agents leur est adressé, dans l'ordre (dans un groupe : ses membres seulement).
 *   Un groupe @mentionné, c'est tous ses membres : les spécialistes d'abord, Orion en dernier pour coordonner. On
 *   mentionne n'importe quel groupe, de n'importe où : dans un autre groupe, ses membres y viennent en invités.
 * - Groupe sans mention : en mode « round », chaque membre a son tour (les spécialistes d'abord, Orion en dernier
 *   pour coordonner) et peut répondre PASS ; en mode « mentions », seul Orion répond.
 * - Un agent qui en @mentionne un autre lui passe la parole : les agents se parlent entre eux.
 * - Chaque agent reçoit les messages qu'il n'a pas encore vus, chacun précédé de son auteur.
 * - Un message envoyé pendant qu'un agent travaille lui est transmis tout de suite (`steer`). S'il n'a pas pu en
 *   tenir compte, ou si le message a des pièces jointes, l'agent le reprend juste après sa réponse.
 * - Au plus N réponses d'agents par message de l'utilisateur ; le bouton Stop arrête tout.
 * - « Réessayer » sur la dernière réponse, en échec ou interrompue : le même agent la refait dans la même bulle
 *   (`retryReply`), puis la conversation continue comme après n'importe quelle réponse.
 * - Un agent dont les sous-tâches en arrière-plan sont revenues reprend la main seul (`resumeAfterTasks`), sans le
 *   service du serveur. Avec lui, c'est le service qui mène cette suite : un message envoyé pendant ce temps l'attend.
 * - Sans réseau au départ du run, les messages auxquels il répond attendent dans la boîte d'envoi (outbox.ts), sa
 *   réponse s'efface ; un message écrit pendant ce temps passe derrière eux. Ils repartent seuls (`resendMessage`).
 * Les agents parlent l'un après l'autre : jamais deux runs à la fois dans une conversation. Un fil (ticket #24) est une
 * conversation à part : il avance pendant que sa conversation d'origine travaille.
 */
import { randomUUID } from "node:crypto";
import { noticeViews, viewNotes } from "./views";
import { MASTER_ID, type Agent, type Attachment, type AttachmentUpload, type ChatMessage, type Conversation, type SendOptions } from "../shared/types";
import { stripSpeakerName } from "../shared/text";
import { prepareAttachments, type Payload } from "./attachments";
import { TASKS_BACK } from "./delegationText";
import type { RunInput } from "./hermes";
import { instructionsFor, type Setting } from "./persona";
import { freshApps } from "./connectedApps";
import { agentMessage, restartMessage, runTurn, steerRun, stopRun, userMessage, type Connect, type Publish } from "./runs";
import { rememberFrom } from "./agentMemory";
import { describeFrom, keepAttachments } from "./documents";
import { allConversations, getConversation } from "./conversations";
import { threadIntro } from "./threadText";
import { noReplyNeeded, suggestAgent } from "./jev";
import { noticeWaits } from "./waits";
import { noticeTriggers } from "./routines";
import { noticeMissions } from "./missions";
import { chooseSpeakers } from "./triage";
import { bindRun, browserFor } from "./browserControl";
import { hold, savedUploads, waitingIn, type Leaving, type Outcome } from "./outbox";
import type { SendFailure } from "../shared/outbox";
import { holdBack, letGo } from "./sync";
import { readUpload, type Texts } from "./attachments";
import { getPreferences } from "./preferences";
import { whenText } from "../shared/schedule";
import { autoReaction, autoReactionNote, ackReaction, reactionNote } from "../shared/reactions";
import { dropAutoReaction, reactInstead, setAgentReaction } from "./reactions";
import { queuedAfter } from "./resumed";

/** Qui parle : un agent, ou l'assistant d'une conversation libre (undefined). */
type Speaker = Agent | undefined;

/**
 * Un message de la boîte d'envoi qui repart (outbox.ts) : sa réponse reprend l'identifiant du premier essai, la clé que
 * Hermes reconnaît, et `settle` dit si le run est parti.
 */
type Resend = { user: ChatMessage; replyId?: string; settle: (outcome: Outcome) => void };

type State = {
  cancelled: boolean;
  queue: Speaker[];
  /** Réponses d'agents encore permises avant de rendre la main à l'utilisateur. */
  budget: number;
  /** Tour en cours : à qui transmettre un message envoyé pendant qu'il travaille. */
  current?: { reply: ChatMessage; speaker: Speaker };
  /** Messages transmis pendant le tour en cours (`steer`). */
  steered: Set<string>;
  resend?: Resend;
};

const busy = new Map<string, State>();
/**
 * Images et textes des pièces jointes, par message (en mémoire). Seul un message qui attend le réseau les garde aussi
 * sur disque (outbox.ts), sans les `notes`. Les derniers seulement (`keepPayload`) : un agent lit un message au tour qui
 * suit. Gardées pour toujours, les photos (jusqu'à 6 Mo par message) faisaient grossir l'app jusqu'à ce qu'iOS la ferme.
 */
const payloads = new Map<string, Payload>();
const PAYLOADS = 50;

function keepPayload(id: string, payload: Payload): void {
  payloads.delete(id);
  payloads.set(id, payload);
  if (payloads.size > PAYLOADS) payloads.delete(payloads.keys().next().value!);
}
/**
 * Ce qu'il faut pour mettre un message dans la boîte d'envoi, en attendant que son run parte : les `notes` (jamais sur
 * disque), et les pièces jointes que les documents n'ont pas pu garder (pas de réseau), à garder au renvoi.
 */
const sources = new Map<string, Source>();
type Source = { notes: string[]; files: { attachment: Attachment; upload: AttachmentUpload }[]; texts: Texts };
/** Un message attend au plus quelques secondes le départ de son run : les derniers suffisent. */
const SOURCES = 50;

function remember(id: string, source: Source): void {
  sources.set(id, source);
  if (sources.size > SOURCES) sources.delete(sources.keys().next().value!);
}

/** Réponses d'agents par message, hors groupe. */
const DIRECT_TURNS = 4;
/** Au plus 15 minutes d'attente avant de parler, quand quelqu'un d'autre a la parole. */
const WAIT_MS = 15 * 60_000;
/** Messages au plus dans ce qu'on envoie à un agent qui découvre la conversation. */
const TRANSCRIPT_LIMIT = 30;
/** Images d'un tour, en caractères base64 (le serveur refuse les requêtes de plus de 10 Mo). */
const IMAGE_BUDGET = 7_000_000;

export function isBusy(conversationId: string): boolean {
  return busy.has(conversationId);
}

/**
 * Publie le message de l'utilisateur, puis fait répondre les agents en arrière-plan.
 * Rend la main dès que le message est publié.
 * `notes` vont aux agents avec le message, sans être affichées ni écrites sur disque (ex. : code d'autorisation).
 * `queue` : si un agent travaille, le message attend la fin de sa réponse au lieu de lui être transmis tout de suite.
 */
export async function sendMessage(
  connect: Connect,
  conversation: Conversation,
  text: string,
  uploads: AttachmentUpload[],
  agents: Agent[],
  publish: Publish,
  { notes = [], queue = false, replyTo, voice }: SendOptions & { notes?: string[] } = {},
): Promise<void> {
  const { attachments, payload, texts } = await prepareAttachments(uploads);
  // L'état des vues que l'utilisateur a touchées depuis la dernière réponse : l'agent le sait sans le redemander.
  payload.documents.push(...notes, ...viewNotes(conversation));
  const user = userMessage(text, attachments);
  // Tout de suite, avant l'enregistrement des pièces jointes (quelques secondes) : un message tapé entre-temps fait
  // partir un tour qui lit celui-ci, et doit y trouver ses images.
  if (payload.images.length || payload.documents.length) keepPayload(user.id, payload);
  if (replyTo) user.replyTo = replyTo;
  if (voice) user.voice = voice;
  const first = !conversation.messages.some((m) => m.role === "user");
  conversation.messages.push(user);
  if (first && conversation.kind !== "group") conversation.title = titleFrom(text || attachments[0]?.name || "Pièce jointe");
  conversation.updatedAt = Date.now();
  publish(conversation, user);
  // Un autre agent est-il clairement mieux placé ? Proposé sous le message, sans retarder la réponse (jev.ts).
  void suggestAgent(conversation, user, agents).then((agentId) => {
    if (!agentId) return;
    user.hint = { agentId };
    publish(conversation, user);
  });
  // Les pièces jointes vont dans les documents de l'utilisateur : l'agent apprend où les trouver.
  const kept = await keepAttachments(uploads, attachments, texts, { conversationId: conversation.id, messageId: user.id });
  if (kept.length) {
    payload.documents.push(...kept);
    keepPayload(user.id, payload);
    publish(conversation, user);
  }
  remember(user.id, { notes, files: uploads.flatMap((upload, i) => (attachments[i] && !attachments[i].documentId ? [{ attachment: attachments[i], upload }] : [])), texts });

  // D'autres messages attendent le réseau dans cette conversation : celui-ci part après eux, dans l'ordre d'écriture.
  if (waitingIn(conversation.id)) return holdMessage(conversation, user, { failure: "unsent", queue });
  const state = busy.get(conversation.id);
  if (state) await deliverWhileBusy(connect, conversation, state, user, agents, publish, queue);
  else start(connect, conversation, user, agents, publish);
}

export async function stopConversation(connect: Connect, conversation: Conversation, publish: Publish): Promise<void> {
  const state = busy.get(conversation.id);
  if (state) state.cancelled = true;
  await stopRun(connect, conversation, publish);
}

/**
 * Les agents répondent à ce message de l'utilisateur, en arrière-plan. `mayReact` : s'il n'appelle pas de réponse,
 * l'agent y réagit au lieu de répondre (reactions.ts) ; faux pour « Lui faire répondre ».
 */
function start(connect: Connect, conversation: Conversation, user: ChatMessage, agents: Agent[], publish: Publish, resend?: Resend, mayReact = true): void {
  void converse(connect, conversation, user, agents, publish, resend, mayReact).catch((e: Error) => console.error("Conversation :", e.message));
}

async function converse(connect: Connect, conversation: Conversation, user: ChatMessage, agents: Agent[], publish: Publish, resend?: Resend, mayReact = true): Promise<void> {
  // Occupé dès maintenant : un message qui arrive pendant que le groupe choisit qui répond attend son tour.
  const state: State = { cancelled: false, queue: [], budget: maxTurns(conversation), steered: new Set(), resend };
  busy.set(conversation.id, state);
  try {
    await afterServer(conversation, user, publish);
    if (state.cancelled) return;
    // « Merci » : l'agent qui vient de répondre y réagit, sans travailler. Il le lira avec le message suivant.
    const asked = user;
    if (mayReact && !resend && !payloads.has(user.id) && (await reactInstead(conversation, user, publish, () => noReplyNeeded(conversation, asked, agents)))) {
      // Un message est arrivé pendant ce temps : on y répond (l'agent lira aussi celui-ci, et sa réaction).
      // Pas lui-même : en attente derrière le service (`afterServer`), il est « en file » lui aussi, et l'agent y
      // répondrait après y avoir réagi.
      if (user.delivery === "queued") {
        delete user.delivery;
        publish(conversation, user);
      }
      const next = conversation.messages.filter((m) => m !== asked && m.role === "user" && m.delivery === "queued");
      if (next.length === 0 || state.cancelled) return;
      for (const m of next) {
        delete m.delivery;
        publish(conversation, m);
      }
      user = next[next.length - 1];
    }
    const first = await firstSpeakers(connect, conversation, user, agents, publish);
    state.queue = [...first, ...state.queue.filter((s) => !first.includes(s))];
    // Chaque agent à qui le message s'adresse répond au moins une fois, même tout un groupe mentionné.
    state.budget = Math.max(state.budget, first.length);
    await speak(connect, conversation, state, agents, publish);
  } catch (e) {
    state.resend?.settle("failed");
    throw e;
  } finally {
    // Aucun run n'est parti pour lui (arrêté avant, personne n'avait à répondre) : il n'attend plus.
    state.resend?.settle("sent");
    busy.delete(conversation.id);
    if (user.triage?.state === "choosing") {
      delete user.triage;
      publish(conversation, user);
    }
    dropQueued(conversation, publish);
  }
}

/**
 * Les agents de la file répondent l'un après l'autre, et ceux qu'ils @mentionnent à leur suite. `retry` : le premier
 * refait sa réponse en échec, dans la même bulle (voir `retryReply`).
 */
async function speak(connect: Connect, conversation: Conversation, state: State, agents: Agent[], publish: Publish, retry?: { reply: ChatMessage; tasksBack: boolean }): Promise<void> {
  while (state.queue.length > 0 && state.budget > 0 && !state.cancelled) {
    const speaker = state.queue.shift();
    state.budget--;
    const again = retry;
    retry = undefined;
    // Les messages de l'utilisateur auxquels ce tour répond : sans réseau au départ, ils attendront dans la boîte d'envoi.
    // Seulement ceux d'après la dernière réponse finie : un agent qui n'a jamais parlé ici (« @Marc ») n'a rien vu,
    // mais les messages d'avant ont eu leur réponse ; ils ne repartent pas avec le sien, ni un « merci » déjà réagi.
    const answeredUpTo = conversation.messages.findLastIndex((m) => m.role === "assistant" && m.status !== "running");
    const asked = again ? [] : unseen(conversation, speaker).filter((m) => m.role === "user" && !autoReaction(m) && conversation.messages.indexOf(m) > answeredUpTo);
    const resend = asked.length ? state.resend : undefined;
    if (resend) state.resend = undefined;
    const input = inputFor(conversation, speaker, agents, publish, { tasksBack: again?.tasksBack, retried: Boolean(again) });
    const reply = again?.reply ?? agentMessage(speaker);
    // Un renvoi reprend l'identifiant de la réponse du premier essai : c'est la clé que Hermes reconnaît.
    if (!again && resend?.replyId && asked[0] === resend.user) reply.id = resend.replyId;
    if (!again) {
      // Elle ne part aux autres appareils qu'une fois son run parti : sans réseau, elle s'efface sans laisser de trace.
      if (asked.length) holdBack(reply.id);
      placeReply(conversation, reply);
      publish(conversation, reply);
    }
    state.current = { reply, speaker };
    state.steered = new Set();
    // Une réponse à un message de l'utilisateur peut naviguer dans le navigateur de son Mac (browserControl.ts).
    const browser = browserFor(speaker);
    if (typeof browser === "object") reply.browserOnMac = true;
    else delete reply.browserOnMac;
    const sessionId = sessionFor(conversation, speaker);
    // Ses applications connectées, pour que l'agent sache où chercher (connectedApps.ts) : au plus 1,5 s d'attente.
    await freshApps();
    // Arrêté pendant ce temps : la bulle est déjà marquée arrêtée, rien ne part.
    if (state.cancelled) {
      state.current = undefined;
      letGo(reply.id);
      break;
    }

    const leftover = await runTurn(
      connect,
      conversation,
      reply,
      {
        input,
        sessionId,
        instructions: instructionsFor(speaker, agents, { ...setting(conversation, agents), browser }),
        // Une relance est un nouveau run : Hermes rendrait l'ancien pour la même clé.
        idempotencyKey: again ? randomUUID() : reply.id,
        started: reply.browserOnMac ? () => void onMac(connect, conversation, reply, sessionId, speaker, publish) : undefined,
        ...(asked.length
          ? {
              unsent: (failure: SendFailure) => holdAsked(conversation, asked, reply, failure),
              departed: (outcome: Outcome) => {
                letGo(reply.id);
                resend?.settle(outcome);
              },
            }
          : {}),
      },
      publish,
    );
    state.current = undefined;
    // Pas de réseau : les messages attendent dans la boîte d'envoi, la réponse s'est effacée.
    if (!conversation.messages.includes(reply)) break;
    // L'agent n'a pas pu appliquer les messages transmis pendant le tour : ils repassent après sa réponse.
    if (leftover) unsteer(conversation, reply, state.steered, publish);
    // Les messages transmis pendant le tour comptent comme vus, sauf ceux que l'agent n'a pas pu appliquer.
    markSeen(conversation, speaker, reply, leftover ? new Set() : state.steered);

    // Ce que l'agent a choisi de retenir pour son rôle (sa mémoire propre, s'il n'a pas de profil dédié).
    if (speaker && !speaker.master && !speaker.engine) noteMemory(conversation, reply, speaker, publish);
    if (reply.status === "done") noticeEnd(conversation, reply, speaker, sessionId, agents, publish);
    if (reply.status === "done" && speaker && !isOwner(conversation, speaker)) reply.text = stripSpeakerName(reply.text, speaker.name);
    if (reply.status === "done" && conversation.kind === "group" && isPass(reply.text)) {
      reply.status = "passed";
      publish(conversation, reply);
    } else if (reply.status === "done") {
      for (const next of mentioned(reply.text, mentionables(conversation, agents))) {
        if (next.id !== speaker?.id && !state.queue.includes(next)) state.queue.push(next);
      }
    } else {
      break; // arrêté ou en erreur : on rend la main
    }
    // Des messages sont arrivés pendant le tour sans être pris en compte : l'agent les reprend tout de suite.
    if (unseen(conversation, speaker).some((m) => m.role === "user") && state.queue[0] !== speaker) {
      state.queue.unshift(speaker);
      state.budget = Math.max(state.budget, 1);
    }
  }
}

/**
 * Le run vient de partir : le service le lie au navigateur du Mac. S'il n'y arrive pas (le Mac est parti entre-temps),
 * l'agent l'apprend tout de suite, et navigue sur le serveur.
 */
async function onMac(connect: Connect, conversation: Conversation, reply: ChatMessage, sessionId: string, speaker: Speaker, publish: Publish): Promise<void> {
  if (await bindRun(conversation, reply, sessionId, speaker?.name ?? "Orion")) return;
  delete reply.browserOnMac;
  publish(conversation, reply);
  await steerRun(
    connect,
    reply,
    "Le navigateur du Mac de l'utilisateur n'est finalement pas joignable pour cette réponse : utilise ton navigateur. Pour un site qui demande sa connexion ou bloque les serveurs, dis-lui d'ouvrir Orion sur son Mac et de te relancer.",
  );
}

/**
 * Sa mémoire propre (ticket #19) : ses blocs ```orion-memory``` ne s'appliquent que si la réponse est allée au bout, et
 * ce qui a vraiment été fait s'écrit sous la réponse (`memoryNotes`). Arrêtée ou en échec alors qu'il voulait retenir
 * quelque chose : rien n'est retenu, et la ligne le dit.
 */
function noteMemory(conversation: Conversation, reply: ChatMessage, speaker: Agent, publish: Publish): void {
  const before = reply.memoryNotes;
  const notes = rememberFrom(speaker.id, reply.text, { conversationId: conversation.id, messageId: reply.id }, reply.status);
  if (notes.length) reply.memoryNotes = notes;
  else delete reply.memoryNotes;
  if (notes.length || before) publish(conversation, reply);
}

/** Arrêt ou erreur : ce qui attendait ne sera pas traité. */
function dropQueued(conversation: Conversation, publish: Publish): void {
  for (const m of conversation.messages) {
    if (m.delivery === "queued") {
      delete m.delivery;
      publish(conversation, m);
    }
  }
}

/**
 * « Réessayer » sur la dernière réponse, en échec ou interrompue (`retryable`) : son agent reprend tout ce qui suit sa
 * dernière réponse aboutie, comme si l'essai raté n'avait pas eu lieu, dans la même bulle. Une suite que le service
 * du serveur menait après des sous-tâches reprend ici, avec le rappel de leurs résultats. Rend la main tout de suite.
 */
export function retryReply(connect: Connect, conversation: Conversation, reply: ChatMessage, agents: Agent[], publish: Publish): void {
  if (busy.has(conversation.id)) throw new Error("Attends la fin de la réponse en cours.");
  const speaker = reply.agentId ? agents.find((a) => a.id === reply.agentId) : undefined;
  if (reply.agentId && !speaker) throw new Error("Cet agent a été supprimé.");
  const tasksBack = reply.onServer === true && conversation.kind !== "group";
  const at = conversation.messages.indexOf(reply);
  const answered = conversation.messages.findLastIndex(
    (m, i) => i < at && m.role === "assistant" && m.agentId === speaker?.id && !m.reminder && (m.status === "done" || m.status === "passed"),
  );
  (conversation.cursors ??= {})[keyOf(speaker)] = answered + 1;
  restartMessage(reply, speaker);
  conversation.updatedAt = Date.now();
  publish(conversation, reply);

  const state: State = { cancelled: false, queue: [speaker], budget: maxTurns(conversation), steered: new Set() };
  busy.set(conversation.id, state);
  void speak(connect, conversation, state, agents, publish, { reply, tasksBack })
    .catch((e: Error) => console.error("Réessayer :", e.message))
    .finally(() => {
      busy.delete(conversation.id);
      dropQueued(conversation, publish);
    });
}

/**
 * « Lui faire répondre » : l'agent avait réagi à ce message au lieu d'y répondre (reactions.ts). Sa réaction s'efface,
 * et il y répond, comme s'il venait d'arriver. Seulement tant qu'aucune réponse ne l'a suivi : sinon, il l'a déjà lu.
 */
export function answerAnyway(connect: Connect, conversation: Conversation, messageId: string, agents: Agent[], publish: Publish): void {
  if (busy.has(conversation.id)) throw new Error("Attends la fin de la réponse en cours.");
  const user = conversation.messages.find((m) => m.id === messageId && m.role === "user");
  if (!user || !autoReaction(user)) throw new Error("Ce message a déjà sa réponse.");
  const at = conversation.messages.indexOf(user);
  if (conversation.messages.slice(at + 1).some((m) => m.role === "assistant" && m.status !== "passed")) throw new Error("Il l'a lu depuis, avec ton message suivant.");
  dropAutoReaction(user);
  publish(conversation, user);
  start(connect, conversation, user, agents, publish, undefined, false);
}

// ---------------------------------------------------------------- La boîte d'envoi (outbox.ts, ticket #15)

/**
 * Une réponse se range avant les messages qui attendent le réseau : ils restent les derniers de la conversation, et
 * l'agent les lira après elle (les repères de lecture, `cursors`, sont des positions).
 */
function placeReply(conversation: Conversation, reply: ChatMessage): void {
  const at = conversation.messages.findIndex((m) => m.outbox);
  if (at === -1) conversation.messages.push(reply);
  else conversation.messages.splice(at, 0, reply);
}

/** Le message attend le réseau : ce que l'agent recevra avec lui est gardé, sans les `notes` (jamais sur disque). */
function holdMessage(conversation: Conversation, user: ChatMessage, options: { failure: SendFailure; reply?: ChatMessage; together?: ChatMessage[]; queue?: boolean }): void {
  const source = sources.get(user.id);
  const payload = payloads.get(user.id) ?? { images: [], documents: [] };
  const notes = new Set(source?.notes ?? []);
  hold(conversation, user, {
    ...options,
    payload: { images: payload.images, documents: payload.documents.filter((d) => !notes.has(d)) },
    texts: source?.texts,
    uploads: (source?.files ?? []).map(({ attachment, upload }) => ({ attachment, upload, read: () => readUpload(upload, 0, upload.size) })),
  });
}

/**
 * Le run n'a pas pu partir, faute de réseau : les messages auxquels il répondait attendent, le premier avec la réponse
 * effacée (son identifiant resservira de clé), les autres repartiront avec lui. Renvoie false si la réponse n'est plus
 * là (arrêtée entre-temps).
 */
function holdAsked(conversation: Conversation, asked: ChatMessage[], reply: ChatMessage, failure: SendFailure): boolean {
  if (!conversation.messages.includes(reply) || reply.status !== "running") return false;
  const [head, ...others] = asked.filter((m) => conversation.messages.includes(m));
  if (!head) return false;
  holdMessage(conversation, head, { failure, reply, together: others });
  for (const m of others) holdMessage(conversation, m, { failure });
  return true;
}

/**
 * La boîte d'envoi renvoie un message (et ceux partis avec lui la première fois) : ils repartent comme s'ils venaient
 * d'être écrits. Rend `sent` quand le run est parti, `held` s'il n'y a toujours pas de réseau (ils attendent de nouveau).
 */
export async function resendMessage(connect: Connect, conversation: Conversation, leaving: Leaving[], agents: Agent[], publish: Publish): Promise<Outcome> {
  for (const { message, held } of leaving) {
    // Encore en mémoire (même session) : avec ses `notes` ; sinon, ce qui a été gardé sur disque.
    const payload = payloads.get(message.id) ?? { images: [...(held?.payload.images ?? [])], documents: [...(held?.payload.documents ?? [])] };
    const { uploads, attachments } = savedUploads(message, held);
    if (uploads.length) payload.documents.push(...(await keepAttachments(uploads, attachments, held?.texts ?? {}, { conversationId: conversation.id, messageId: message.id })));
    if (payload.images.length || payload.documents.length) keepPayload(message.id, payload);
    delete message.outbox;
    publish(conversation, message);
  }
  const [{ message: user, entry }] = leaving;
  const state = busy.get(conversation.id);
  if (state) {
    await deliverWhileBusy(connect, conversation, state, user, agents, publish, entry.queue === true);
    return "sent";
  }
  return new Promise<Outcome>((resolve) => {
    let done = false;
    const settle = (outcome: Outcome) => {
      if (done) return;
      done = true;
      resolve(outcome);
    };
    start(connect, conversation, user, agents, publish, { user, replyId: entry.replyId, settle });
  });
}

/**
 * Le service du serveur mène une réponse dans cette conversation (la suite d'un agent après ses sous-tâches) : le
 * message attend qu'elle finisse, pour que deux agents ne parlent pas en même temps dans la même session.
 */
async function afterServer(conversation: Conversation, user: ChatMessage, publish: Publish): Promise<void> {
  const led = () => conversation.messages.some((m) => m.onServer && m.status === "running");
  if (!led()) return;
  user.delivery = "queued";
  publish(conversation, user);
  const deadline = Date.now() + WAIT_MS;
  while (led() && Date.now() < deadline) await sleep(1000);
}

/**
 * Sans le service du serveur : les sous-tâches que l'agent a lancées en arrière-plan sont revenues (delegations.ts).
 * Il reprend la main seul, après la réponse en cours s'il y en a une, pour donner la suite qu'il avait annoncée.
 * Renvoie sa réponse ; rien s'il a déjà répondu depuis le retour des résultats (`since`) : Hermes les lui a donnés
 * avec ce message-là.
 */
export async function resumeAfterTasks(
  connect: Connect,
  conversation: Conversation,
  agentId: string | undefined,
  agents: Agent[],
  publish: Publish,
  since: number,
): Promise<ChatMessage | undefined> {
  const deadline = Date.now() + WAIT_MS;
  while (busy.has(conversation.id) && Date.now() < deadline) await sleep(1000);
  const speaker = agentId ? agents.find((a) => a.id === agentId) : undefined;
  if (busy.has(conversation.id) || (agentId && !speaker)) return undefined;
  if (conversation.messages.some((m) => m.role === "assistant" && m.agentId === agentId && !m.reminder && m.createdAt > since)) return undefined;

  const state: State = { cancelled: false, queue: [], budget: 1, steered: new Set() };
  busy.set(conversation.id, state);
  try {
    const input = inputFor(conversation, speaker, agents, publish, { tasksBack: true });
    const reply = agentMessage(speaker);
    placeReply(conversation, reply);
    publish(conversation, reply);
    state.current = { reply, speaker };
    const leftover = await runTurn(
      connect,
      conversation,
      reply,
      { input, sessionId: sessionFor(conversation, speaker), instructions: instructionsFor(speaker, agents, setting(conversation, agents)), idempotencyKey: reply.id },
      publish,
    );
    state.current = undefined;
    if (leftover) unsteer(conversation, reply, state.steered, publish);
    markSeen(conversation, speaker, reply, leftover ? new Set() : state.steered);
    if (speaker && !speaker.master && !speaker.engine) noteMemory(conversation, reply, speaker, publish);
    if (reply.status === "done") noticeEnd(conversation, reply, speaker, sessionFor(conversation, speaker), agents, publish);
    if (reply.status === "done" && speaker && !isOwner(conversation, speaker)) reply.text = stripSpeakerName(reply.text, speaker.name);
    return reply;
  } finally {
    busy.delete(conversation.id);
    // Des messages sont arrivés pendant ce temps sans être pris en compte : on y répond maintenant.
    const waiting = conversation.messages.filter((m) => m.delivery === "queued");
    for (const m of waiting) {
      delete m.delivery;
      publish(conversation, m);
    }
    const last = waiting.at(-1);
    if (last && !state.cancelled) start(connect, conversation, last, agents, publish);
  }
}

/**
 * Ce qui suit une réponse aboutie : les documents qu'elle décrit, les vues qu'elle écrit, ce qu'elle attend (un mail,
 * une date), ses routines sur événement et les missions qu'elle confie. Le service surveille et relance ici.
 */
function noticeEnd(conversation: Conversation, reply: ChatMessage, speaker: Speaker, sessionId: string, agents: Agent[], publish: Publish): void {
  describeFrom(reply.text);
  noticeViews(conversation.id, reply);
  const instructions = instructionsFor(speaker, agents, setting(conversation, agents));
  void noticeWaits(conversation, reply, speaker, sessionId, instructions, publish);
  void noticeTriggers(conversation, reply, speaker, instructions, publish);
  void noticeMissions(conversation, reply, speaker, sessionId, instructions, publish);
}

/**
 * Une réponse reprise au lancement (l'app fermée ou tuée par iOS pendant qu'elle s'écrivait, `resumeRun`) qui finit
 * bien : la même suite qu'une réponse suivie du début. Sans ça, « je te relance lundi » ou une mission ne partait pas.
 */
export function afterResumed(conversation: Conversation, reply: ChatMessage, agents: Agent[], publish: Publish): void {
  if (reply.status !== "done" || reply.role !== "assistant") return;
  const speaker = reply.agentId ? agents.find((a) => a.id === reply.agentId) : undefined;
  if (reply.agentId && !speaker) return;
  noticeEnd(conversation, reply, speaker, sessionFor(conversation, speaker), agents, publish);
}

/**
 * Au lancement : les messages restés « en file » derrière une réponse partie d'ici que l'app n'a pas suivie jusqu'au
 * bout (fermée, ou tuée par iOS). Personne ne les reprenait : ils gardaient « Sera pris en compte dès qu'il aura fini »,
 * sans réponse. La réponse aboutie, l'agent y répond, comme après un tour (`speak`) ; arrêtée ou en échec, ils ne sont
 * pas traités, comme `dropQueued`. Rien si la conversation est occupée, ou si une réponse y tourne encore : le tour en
 * cours, ou le suivant, les lira (`inputFor`). L'appelant vérifie que la réponse est partie de cet appareil (index.ts).
 */
export function resumeQueued(connect: Connect, conversation: Conversation, reply: ChatMessage, agents: Agent[], publish: Publish): void {
  if (busy.has(conversation.id) || conversation.messages.some((m) => m.role === "assistant" && m.status === "running")) return;
  const waiting = queuedAfter(conversation, reply);
  if (waiting.length === 0) return;
  for (const m of waiting) {
    delete m.delivery;
    publish(conversation, m);
  }
  if (reply.status === "done" || reply.status === "passed") start(connect, conversation, waiting[waiting.length - 1], agents, publish);
}

/** La session d'un agent dans une conversation (la sienne, ou son fil dans un groupe), pour le relancer plus tard. */
export function speakerSession(conversation: Conversation, agentId: string | undefined, agents: Agent[]): string {
  return sessionFor(conversation, agentId ? agents.find((a) => a.id === agentId) : undefined);
}

/** La consigne d'un agent là où il parle, pour sa relance (delegations.ts). `led` : un groupe mené par le service. */
export function speakerInstructions(conversation: Conversation, agentId: string | undefined, agents: Agent[], led: boolean): string {
  const speaker = agentId ? agents.find((a) => a.id === agentId) : undefined;
  return instructionsFor(speaker, agents, { ...setting(conversation, agents), led });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Un message arrive pendant qu'un agent travaille. */
async function deliverWhileBusy(
  connect: Connect,
  conversation: Conversation,
  state: State,
  user: ChatMessage,
  agents: Agent[],
  publish: Publish,
  queue: boolean,
): Promise<void> {
  const current = state.current;
  // Déjà avant la réponse en cours (ses pièces jointes s'enregistraient quand elle est partie) : l'agent l'a reçu avec
  // ce tour. Le remettre en file lancerait un tour de plus, vide.
  if (current && conversation.messages.indexOf(user) < conversation.messages.indexOf(current.reply)) return publish(conversation, user);
  const tagged = addressed(conversation, user, agents);
  state.budget = Math.max(maxTurns(conversation), tagged.length);
  for (const agent of tagged) if (agent.id !== current?.speaker?.id && !state.queue.includes(agent)) state.queue.push(agent);

  const forCurrent = tagged.length === 0 || tagged.some((a) => a.id === current?.speaker?.id);
  // `steer` ne transmet que le texte : un message avec pièces jointes ou notes attend la fin du tour.
  if (!queue && forCurrent && current && user.text && !payloads.has(user.id) && (await steerRun(connect, current.reply, withReply(user, current.speaker, agents)))) {
    state.steered.add(user.id);
    user.delivery = "steered";
    // La réponse en cours en tiendra compte : le message s'affiche avant elle, pas après.
    if (current.reply.status === "running") moveBefore(conversation, user, current.reply);
  } else {
    user.delivery = "queued";
    if (forCurrent && current && state.queue[0] !== current.speaker) state.queue.unshift(current.speaker);
  }

  // La conversation s'est terminée entre-temps : on repart de ce message.
  if (busy.get(conversation.id) !== state) {
    delete user.delivery;
    start(connect, conversation, user, agents, publish);
  }
  publish(conversation, user);
}

/**
 * Range `message` juste avant `anchor`. On déplace le message de l'utilisateur, pas la réponse : les repères de
 * lecture (`cursors`) sont des positions, et ce qui attend après la réponse doit rester non lu.
 */
function moveBefore(conversation: Conversation, message: ChatMessage, anchor: ChatMessage): void {
  const messages = conversation.messages;
  const from = messages.indexOf(message);
  if (from === -1 || !messages.includes(anchor)) return;
  messages.splice(from, 1);
  messages.splice(messages.indexOf(anchor), 0, message);
}

/** Messages transmis pendant le tour mais pas appliqués : ils repassent après la réponse, dans l'ordre d'envoi, et attendent. */
function unsteer(conversation: Conversation, reply: ChatMessage, steered: Set<string>, publish: Publish): void {
  const messages = conversation.messages;
  const moved = messages.filter((m, i) => steered.has(m.id) && i < messages.indexOf(reply));
  for (const m of moved) {
    messages.splice(messages.indexOf(m), 1);
    let at = messages.indexOf(reply) + 1;
    while (at < messages.length && messages[at].createdAt <= m.createdAt) at++;
    messages.splice(at, 0, m);
    m.delivery = "queued";
  }
  for (const m of messages.filter((m) => moved.includes(m))) publish(conversation, m);
}

// ---------------------------------------------------------------- Qui parle

function maxTurns(conversation: Conversation): number {
  return conversation.kind === "group" ? (conversation.maxTurns ?? 6) : DIRECT_TURNS;
}

function owner(conversation: Conversation, agents: Agent[]): Agent | undefined {
  return conversation.kind === "group" ? undefined : agents.find((a) => a.id === conversation.agentIds[0]);
}

/** Le titulaire de la conversation : l'agent d'une conversation directe, ou l'assistant d'une conversation libre. */
function isOwner(conversation: Conversation, speaker: Speaker): boolean {
  if (conversation.kind === "group") return false;
  return speaker ? speaker.id === conversation.agentIds[0] : conversation.agentIds.length === 0;
}

function members(conversation: Conversation, agents: Agent[]): Agent[] {
  return conversation.agentIds.map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => Boolean(a));
}

/** Qui peut être @mentionné : les membres d'un groupe, ou tous les agents ailleurs. */
function mentionables(conversation: Conversation, agents: Agent[]): Agent[] {
  return conversation.kind === "group" ? members(conversation, agents) : agents;
}

type Team = { name: string; members: Agent[] };

/**
 * Les groupes qu'on peut @mentionner, de n'importe quelle conversation : tous ceux qui ont encore des membres.
 * `led` : l'agent maître en tête (le service fait rédiger le premier) ; sinon en dernier, pour coordonner.
 */
function mentionableGroups(agents: Agent[], led: boolean): Team[] {
  return allConversations()
    .filter((c) => c.kind === "group")
    .map((g) => ({ name: g.title, members: everyone(members(g, agents), led) }))
    .filter((g) => g.members.length > 0);
}

function everyone(group: Agent[], led: boolean): Agent[] {
  const [master, others] = [group.filter((m) => m.master), group.filter((m) => !m.master)];
  return led ? [...master, ...others] : [...others, ...master];
}

function setting(conversation: Conversation, agents: Agent[]): Setting {
  return { conversation, members: members(conversation, agents), owner: owner(conversation, agents) };
}

async function firstSpeakers(connect: Connect, conversation: Conversation, user: ChatMessage, agents: Agent[], publish: Publish): Promise<Speaker[]> {
  const tagged = addressed(conversation, user, agents);
  if (tagged.length > 0) return tagged;
  if (conversation.kind !== "group") return [owner(conversation, agents)];
  const group = members(conversation, agents);
  if (group.length === 0) throw new Error("Ce groupe n'a plus de membres.");
  const master = group.find((m) => m.id === MASTER_ID) ?? group[0];
  if ((conversation.mode ?? "round") !== "round" || group.length === 1) return [master];
  return chooseInGroup(connect, conversation, user, group, master, publish);
}

/**
 * Mode libre : le groupe décide qui répond (voir `triage.ts`), et la bulle de l'utilisateur l'affiche. Sans décision
 * (erreur, délai), l'agent maître répond seul. L'agent maître parle toujours en dernier : il coordonne.
 */
async function chooseInGroup(connect: Connect, conversation: Conversation, user: ChatMessage, group: Agent[], master: Agent, publish: Publish): Promise<Speaker[]> {
  user.triage = { state: "choosing" };
  publish(conversation, user);
  const recent = conversation.messages.slice(0, conversation.messages.indexOf(user));
  let decision: Awaited<ReturnType<typeof chooseSpeakers>> = null;
  try {
    decision = await chooseSpeakers(connect(), group, recent, user.text);
  } catch {
    /* pas d'agent par défaut joignable : Orion répond seul */
  }
  const picked = decision ? decision.ids.map((id) => group.find((m) => m.id === id)).filter((m): m is Agent => Boolean(m)) : [master];
  const ordered = [...picked.filter((m) => !m.master), ...picked.filter((m) => m.master)];
  user.triage = { state: "done", agentIds: ordered.map((m) => m.id), ...(decision?.why ? { why: decision.why } : {}) };
  // Personne n'a besoin de répondre : Orion y réagit, pour dire que le groupe l'a lu.
  if (ordered.length === 0) setAgentReaction(user, ackReaction(user.text), master.id);
  publish(conversation, user);
  return ordered;
}

/**
 * À qui s'adresse un message : les agents @mentionnés (un groupe mentionné : tous ses membres, même hors de ce
 * groupe), sinon l'auteur du message auquel il répond. `led` : pour le service du serveur (voir `mentionableGroups`).
 */
export function addressed(conversation: Conversation, user: ChatMessage, agents: Agent[], led = false): Agent[] {
  const candidates = mentionables(conversation, agents);
  const tagged = mentioned(user.text, candidates, mentionableGroups(agents, led));
  if (tagged.length > 0) return tagged;
  const author = candidates.find((a) => a.id === user.replyTo?.agentId);
  return author ? [author] : [];
}

/** Agents @mentionnés, dans l'ordre où ils apparaissent (le prénom suffit), seuls ou par leur groupe. */
function mentioned(text: string, candidates: Agent[], groups: Team[] = []): Agent[] {
  const lower = text.toLowerCase();
  const hits: { agent: Agent; at: number }[] = [];
  for (const agent of candidates) {
    const names = [agent.name, agent.name.split(" ")[0]].map((n) => `@${n.toLowerCase()}`);
    const at = Math.min(...names.map((n) => indexOfWord(lower, n)).filter((i) => i >= 0), Infinity);
    if (at !== Infinity) hits.push({ agent, at });
  }
  for (const group of groups) {
    const at = indexOfWord(lower, `@${group.name.toLowerCase()}`);
    if (at >= 0) hits.push(...group.members.map((agent) => ({ agent, at })));
  }
  // Le tri garde l'ordre d'un groupe ; un agent mentionné deux fois (seul et par son groupe) parle à sa première place.
  const ordered = hits.sort((a, b) => a.at - b.at).map((h) => h.agent);
  return ordered.filter((agent, i) => ordered.findIndex((a) => a.id === agent.id) === i);
}

function indexOfWord(text: string, word: string): number {
  let from = 0;
  for (;;) {
    const i = text.indexOf(word, from);
    if (i === -1) return -1;
    const after = text[i + word.length];
    if (after === undefined || !/[\p{L}\p{N}_-]/u.test(after)) return i;
    from = i + 1;
  }
}

function isPass(text: string): boolean {
  return /^\W*pass\W*$/i.test(text.trim());
}

// ---------------------------------------------------------------- Ce que chacun reçoit

const keyOf = (speaker: Speaker) => speaker?.id ?? "assistant";

/** Le titulaire garde la session de la conversation ; les membres d'un groupe et les invités ont chacun la leur. */
function sessionFor(conversation: Conversation, speaker: Speaker): string {
  if (isOwner(conversation, speaker)) return conversation.sessionId;
  const sessions = (conversation.sessions ??= {});
  return (sessions[keyOf(speaker)] ??= `${conversation.sessionId}-${keyOf(speaker)}`);
}

/** Index du premier message que l'agent n'a pas vu. */
function seenIndex(conversation: Conversation, speaker: Speaker): number {
  const cursor = conversation.cursors?.[keyOf(speaker)];
  if (cursor !== undefined) return cursor;
  // Pas encore de repère (conversations d'avant, ou premier tour) : tout ce qui précède sa dernière réponse est vu.
  return conversation.messages.findLastIndex((m) => m.role === "assistant" && m.agentId === speaker?.id && !m.reminder && m.status !== "running") + 1;
}

function markSeen(conversation: Conversation, speaker: Speaker, reply: ChatMessage, applied: Set<string>): void {
  let index = conversation.messages.indexOf(reply) + 1;
  while (index < conversation.messages.length && applied.has(conversation.messages[index].id)) index++;
  (conversation.cursors ??= {})[keyOf(speaker)] = index;
}

/**
 * Messages que l'agent n'a pas encore vus : ceux de l'utilisateur, les réponses abouties des autres, et les rappels de
 * ses tâches planifiées (écrits à son nom par le service du serveur, sa session ne les a pas vus).
 */
function unseen(conversation: Conversation, speaker: Speaker): ChatMessage[] {
  return conversation.messages
    .slice(seenIndex(conversation, speaker))
    // Un message qui attend le réseau (outbox.ts) n'est pas encore parti : l'agent le lira quand il partira.
    .filter((m) => (m.role === "user" && !m.outbox) || (m.status === "done" && (m.agentId !== speaker?.id || m.reminder)));
}

/**
 * Ce que l'agent reçoit. Le titulaire qui n'a que des messages de l'utilisateur à lire les reçoit tels quels,
 * comme dans une conversation normale ; sinon, il reçoit les nouveaux messages précédés de leur auteur.
 * `tasksBack` : il reprend la main parce que ses sous-tâches sont revenues (`resumeAfterTasks`). `retried` : il refait
 * une réponse qui n'a pas abouti (« Réessayer ») ; sa session en garde peut-être le début.
 */
function inputFor(conversation: Conversation, speaker: Speaker, agents: Agent[], publish: Publish, { tasksBack = false, retried = false } = {}): RunInput {
  const all = unseen(conversation, speaker);
  const messages = all.slice(-TRANSCRIPT_LIMIT);
  const omitted = all.length - messages.length;
  const documents = messages.flatMap((m) => payloads.get(m.id)?.documents ?? []);
  const images = imagesOf(messages);
  const late = messages.some((m) => m.delivery);
  for (const m of messages) {
    if (m.delivery === "queued") {
      delete m.delivery;
      publish(conversation, m);
    }
  }
  // Le premier tour d'un fil (ticket #24) : la fin de la conversation d'où il part, que sa session ne connaît pas.
  const intro = conversation.parent ? threadIntro(conversation, getConversation(conversation.parent.conversationId), speaker, agents) : "";
  // Tes réactions sur ses réponses depuis la dernière (shared/reactions.ts) : une ligne, pas une réponse.
  const reactions = reactionNote(conversation.messages, speaker?.id);

  if (isOwner(conversation, speaker) && messages.every((m) => m.role === "user" || (m.reminder && m.agentId === speaker?.id))) {
    const text = [
      intro,
      retried ? RETRIED : "",
      reactions,
      late ? "(Message envoyé pendant que tu travaillais : tiens-en compte, et corrige ou complète ta réponse précédente si besoin.)" : "",
      ...messages.map((m) => (m.reminder ? reminderNote(m.reminder, m.text) : withReply(m, speaker, agents) + attachmentNote(m) + reactedNote(m, speaker))),
      ...documents,
      tasksBack ? `${TASKS_BACK}\n\nDonne maintenant la suite que tu avais annoncée.` : "",
    ];
    return { text: text.filter(Boolean).join("\n\n") || "(pièce jointe)", images };
  }

  const lines = messages.map((m) => {
    const author = m.role === "user" ? "L'utilisateur" : (agents.find((a) => a.id === m.agentId)?.name ?? (m.agentId ? "Un agent" : "L'assistant"));
    const reminder = m.reminder ? ` (rappel programmé « ${m.reminder.name} »)` : "";
    return `${author}${reminder} : ${withReply(m, speaker, agents)}${attachmentNote(m)}${reactedNote(m, speaker)}`;
  });
  const group = conversation.kind === "group";
  const closing = tasksBack
    ? `${TASKS_BACK}\n\nÀ toi, ${speaker?.name ?? "assistant"} : donne la suite que tu avais annoncée.`
    : group
      ? `À toi, ${speaker?.name ?? "assistant"}. Réponds au groupe, ou PASS si tu n'as rien d'utile à ajouter.`
      : `À toi${speaker ? `, ${speaker.name}` : ""}. Réponds.`;
  const body = [
    intro ? `${intro}\n` : "",
    group ? `[Groupe « ${conversation.title} »]` : `[Conversation « ${conversation.title} »]`,
    omitted > 0 ? `(${omitted} messages plus anciens non repris)` : "",
    reactions,
    ...lines,
    ...documents,
  ];
  return { text: `${body.filter(Boolean).join("\n")}\n\n${retried ? `${RETRIED}\n` : ""}${closing}`, images };
}

/**
 * Un message de sa tâche planifiée, que le service a écrit à sa place dans la conversation : l'agent apprend ce qu'il a
 * dit, ou qu'elle n'a pas pu se faire (s'il lui demande pourquoi).
 */
function reminderNote(reminder: NonNullable<ChatMessage["reminder"]>, text: string): string {
  const { name, outcome } = reminder;
  if (outcome === "failed") return `(Ta tâche planifiée « ${name} » n'a pas pu se faire à son dernier passage. L'utilisateur a été prévenu.)`;
  if (outcome === "missed") return `(Ta tâche planifiée « ${name} » n'a pas eu lieu : le serveur était à l'arrêt. ${text})`;
  if (outcome === "recovered" || outcome === "quiet") return `(${text})`;
  const quote = text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  // « Fait » ou « Plus tard » touché depuis (tickets 31 et 8) : l'agent ne le redemande pas.
  const handled = reminder.done
    ? "\n(L'utilisateur l'a marqué fait.)"
    : reminder.later
      ? `\n(L'utilisateur a demandé à le revoir plus tard : il revient ${whenText(reminder.later.at, getPreferences().timeZone ?? null)}.)`
      : "";
  return `(Ta tâche planifiée « ${name} » a envoyé ce rappel dans la conversation :)\n${quote}${handled}`;
}

/** Un message auquel un agent a réagi au lieu de répondre (un « merci ») : l'agent qui le lit maintenant n'y revient pas. */
function reactedNote(m: ChatMessage, speaker: Speaker): string {
  const note = m.role === "user" ? autoReactionNote(m, speaker?.id) : "";
  return note ? `\n${note}` : "";
}

/** Ce qu'on dit à l'agent qui refait une réponse ratée : Hermes a pu garder dans sa session le début de l'essai. */
const RETRIED = "(Ta réponse précédente n'a pas abouti : recommence-la.)";

/**
 * Le texte d'un message de l'utilisateur, précédé du passage auquel il répond (en citation). Un message vocal le dit :
 * la transcription peut avoir mal compris un mot.
 */
function withReply(m: ChatMessage, speaker: Speaker, agents: Agent[]): string {
  const text = m.voice ? `(Message vocal, transcrit automatiquement : un mot a pu être mal compris.)\n${m.text}` : m.text;
  if (!m.replyTo) return text;
  const author = m.replyTo.agentId;
  const whose = author === speaker?.id ? "à ton message" : author ? `au message de ${agents.find((a) => a.id === author)?.name ?? "un agent"}` : "à ce message";
  const quote = m.replyTo.excerpt
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `(En réponse ${whose} :)\n${quote}\n\n${text}`;
}

/** Images des messages, les plus récentes d'abord, dans la limite du serveur. */
function imagesOf(messages: ChatMessage[]): string[] {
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

/** Mention des pièces jointes dont le contenu n'est plus disponible (après un redémarrage de l'app). */
function attachmentNote(m: ChatMessage): string {
  if (!m.attachments?.length || payloads.has(m.id)) return "";
  return ` [pièces jointes : ${m.attachments.map((a) => a.name).join(", ")}]`;
}

function titleFrom(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 48 ? flat.slice(0, 47) + "…" : flat;
}
