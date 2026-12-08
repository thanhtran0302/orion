/**
 * Groupes menés par le service du serveur (`apps/sync/src/groups.ts`), quand il le propose (`groupsOnServer`).
 *
 * L'app publie le message de l'utilisateur et confie le tour au service : il choisit qui participe (seuls les
 * membres pertinents, éventuellement personne), organise leur concertation et écrit la réponse unique du groupe.
 * Elle arrive par la synchro, comme sur les autres appareils : le Mac et l'iPhone affichent la même chose.
 * Aucun agent ne répond depuis l'app : sans le service, c'est `orchestrator.ts` qui mène les groupes.
 * Sans réseau, le message attend dans la boîte d'envoi (outbox.ts) au lieu d'une réponse en erreur.
 */
import type { Agent, ApprovalChoice, AttachmentUpload, ChatMessage, Conversation, QuestionAnswer, SendOptions } from "../shared/types";
import { viewNotes } from "./views";
import { prepareAttachments, readUpload, type Payload } from "./attachments";
import { keepAttachments } from "./documents";
import { addressed } from "./orchestrator";
import { hold, savedUploads, waitingIn, type Leaving, type Outcome } from "./outbox";
import { instructionsFor } from "./persona";
import { agentMessage, restartMessage, userMessage, type Publish } from "./runs";
import { callService, claim, release, serviceHas, writtenByService } from "./sync";
import { reactInstead } from "./reactions";
import { sendFailure, type SendFailure } from "../shared/outbox";

/**
 * Images et textes des pièces jointes, par message, pour « Réessayer » (en mémoire). Seul un message qui attend le
 * réseau les garde aussi sur disque (outbox.ts), sans les `notes`. Les derniers seulement (`keepPayload`) : « Réessayer »
 * ne relance que le dernier tour, et des photos gardées pour toujours faisaient grossir l'app jusqu'à ce qu'iOS la ferme.
 */
const payloads = new Map<string, Payload>();
const PAYLOADS = 50;

function keepPayload(id: string, payload: Payload): void {
  payloads.delete(id);
  payloads.set(id, payload);
  if (payloads.size > PAYLOADS) payloads.delete(payloads.keys().next().value!);
}

/** Publie le message de l'utilisateur, puis confie le tour au service. Rend la main dès que le service l'a accepté. */
export async function sendToGroup(
  conversation: Conversation,
  text: string,
  uploads: AttachmentUpload[],
  agents: Agent[],
  publish: Publish,
  { notes = [], replyTo, voice }: SendOptions & { notes?: string[] } = {},
): Promise<void> {
  const { attachments, payload, texts } = await prepareAttachments(uploads);
  payload.documents.push(...notes, ...viewNotes(conversation));
  const user = userMessage(text, attachments);
  if (replyTo) user.replyTo = replyTo;
  if (voice) user.voice = voice;
  conversation.messages.push(user);
  conversation.updatedAt = Date.now();
  claim(user);
  publish(conversation, user);
  // Les pièces jointes vont dans les documents de l'utilisateur : les agents apprennent où les trouver.
  const kept = await keepAttachments(uploads, attachments, texts, { conversationId: conversation.id, messageId: user.id });
  if (kept.length) {
    payload.documents.push(...kept);
    claim(user);
    publish(conversation, user);
  }
  if (payload.images.length || payload.documents.length) keepPayload(user.id, payload);
  // Sans réseau, le message attend dans la boîte d'envoi (outbox.ts) : ce qu'il faut pour l'y garder.
  const waiting = (failure: SendFailure) =>
    hold(conversation, user, {
      failure,
      group: true,
      payload: { images: payload.images, documents: payload.documents.filter((d) => !notes.includes(d)) },
      texts,
      uploads: uploads.flatMap((upload, i) => (attachments[i] && !attachments[i].documentId ? [{ attachment: attachments[i], upload, read: () => readUpload(upload, 0, upload.size) }] : [])),
    });

  // D'autres messages attendent le réseau dans ce groupe : celui-ci part après eux, dans l'ordre d'écriture.
  if (waitingIn(conversation.id)) return waiting("unsent");
  // « Merci » : celui qui vient de répondre y réagit, sans tour de groupe (reactions.ts). Le message part par la
  // synchro, et le service le lira avec le suivant.
  if (!payloads.has(user.id) && (await reactInstead(conversation, user, publish))) return release(user);
  try {
    await callService("/groups/turn", turnRequest(conversation, user, agents, payload));
  } catch (e) {
    const failure = sendFailure(e);
    // Le service l'a déjà écrit : il a accepté le tour, seule sa réponse s'est perdue. Sinon, le message attend.
    if (failure) return writtenByService(user.id) ? undefined : waiting(failure);
    failed(conversation, user, agents, publish, e);
  }
}

/** Le service n'a pas pu lancer le tour : le message repart par la synchro, une réponse en erreur le dit. */
function failed(conversation: Conversation, user: ChatMessage, agents: Agent[], publish: Publish, e: unknown): void {
  release(user);
  const members = conversation.agentIds.map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => Boolean(a));
  const master = members.find((m) => m.master) ?? members[0];
  const reply = agentMessage(master);
  reply.status = "error";
  reply.error = `Le serveur n'a pas pu lancer la réponse du groupe : ${(e as Error).message}`;
  conversation.messages.push(reply);
  publish(conversation, reply);
}

/**
 * La boîte d'envoi renvoie un message du groupe (outbox.ts). Elle a vérifié avant, par la synchro, que le service ne
 * l'avait pas déjà reçu : il l'écrit en acceptant le tour.
 */
export async function resendToGroup(conversation: Conversation, { message: user, held }: Leaving, agents: Agent[], publish: Publish): Promise<Outcome> {
  const payload = payloads.get(user.id) ?? { images: [...(held?.payload.images ?? [])], documents: [...(held?.payload.documents ?? [])] };
  const { uploads, attachments } = savedUploads(user, held);
  if (uploads.length) payload.documents.push(...(await keepAttachments(uploads, attachments, held?.texts ?? {}, { conversationId: conversation.id, messageId: user.id })));
  if (payload.images.length || payload.documents.length) keepPayload(user.id, payload);
  delete user.outbox;
  claim(user);
  publish(conversation, user);
  try {
    await callService("/groups/turn", turnRequest(conversation, user, agents, payload));
    return "sent";
  } catch (e) {
    const failure = sendFailure(e);
    if (failure && writtenByService(user.id)) return "sent";
    if (failure) {
      hold(conversation, user, { failure, group: true, payload });
      return "held";
    }
    failed(conversation, user, agents, publish, e);
    return "failed";
  }
}

/**
 * « Réessayer » sur la dernière réponse du groupe, en échec ou interrompue (`retryable`) : le service refait le tour
 * pour le dernier message de l'utilisateur, dans la même bulle. Un service trop ancien ne le sait pas : on le dit,
 * plutôt que d'ajouter une seconde réponse sous la première.
 */
export async function retryInGroup(conversation: Conversation, reply: ChatMessage, agents: Agent[], publish: Publish): Promise<void> {
  if (!serviceHas("retry")) throw new Error("Pour réessayer dans un groupe, le service de ton serveur doit d'abord être mis à jour.");
  const user = conversation.messages.slice(0, conversation.messages.indexOf(reply)).findLast((m) => m.role === "user");
  if (!user) throw new Error("Cette réponse ne peut plus être relancée.");
  restartMessage(reply, agents.find((a) => a.id === reply.agentId));
  reply.onServer = true;
  conversation.updatedAt = Date.now();
  // Le service récrit cette bulle : cet appareil ne lui renvoie pas sa version vide (voir `claim`).
  claim(reply);
  publish(conversation, reply);
  try {
    await callService("/groups/turn", { ...turnRequest(conversation, user, agents, payloads.get(user.id) ?? { images: [], documents: [] }), retry: reply.id });
  } catch (e) {
    reply.status = "error";
    reply.error = `Le serveur n'a pas pu relancer la réponse du groupe : ${(e as Error).message}`;
    delete reply.onServer;
    release(reply);
    publish(conversation, reply);
  }
}

/** Ce que le service reçoit pour mener un tour : la conversation, le message, les membres avec leur consigne. */
function turnRequest(conversation: Conversation, user: ChatMessage, agents: Agent[], payload: Payload) {
  const members = conversation.agentIds.map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => Boolean(a));
  const setting = { conversation, members, led: true };
  // Le service fait rédiger la réponse par le premier de la liste : pour un groupe mentionné, l'agent maître.
  const tagged = addressed(conversation, user, agents, true);
  // Les membres d'un autre groupe mentionné viennent en invités : le service ne connaît que ceux qu'on lui envoie.
  const guests = tagged.filter((a) => !members.some((m) => m.id === a.id));
  const turn = [...members, ...guests];
  const { messages: _messages, ...meta } = conversation;
  return {
    conversation: meta,
    user,
    members: turn.map((m) => ({
      id: m.id,
      name: m.name,
      role: m.role,
      ...(m.master ? { master: true } : {}),
      // Un profil dédié : le service a sa clé.
      ...(m.engine ? { profile: m.engine.profile } : {}),
      instructions: instructionsFor(m, agents, setting),
    })),
    // Pour nommer les invités des tours d'avant, qui ne sont plus dans la liste des membres.
    others: agents.filter((a) => !turn.some((m) => m.id === a.id)).map(({ id, name }) => ({ id, name })),
    addressed: tagged.map((a) => a.id),
    payload,
  };
}

/** Bouton Stop. Renvoie false si le service ne menait pas de tour dans ce groupe. */
export async function stopGroup(conversation: Conversation): Promise<boolean> {
  const { stopped } = await callService<{ stopped: boolean }>("/groups/stop", { conversationId: conversation.id });
  return stopped;
}

/**
 * « Arrêter Léa » (`held`) ou « Reprendre » (ticket 16) : comme « stop @Léa » et « reprends @Léa », sans message. Le
 * service arrête son run s'il travaille, et la fiche des pauses revient par la synchro (le bandeau, holds.ts).
 */
export async function holdInGroup(conversation: Conversation, agentId: string, held: boolean): Promise<void> {
  if (conversation.kind !== "group") throw new Error("Seul un membre d'un groupe se met en pause.");
  if (!serviceHas("holds")) throw new Error("Pour mettre un membre en pause, le service de ton serveur doit d'abord être mis à jour.");
  await callService("/groups/hold", { conversationId: conversation.id, agentId, held });
}

/** Feu vert pendant un tour mené par le service : c'est lui qui le transmet à Hermes et met la réponse à jour. */
export async function approveInGroup(conversation: Conversation, messageId: string, approvalId: string, choice: ApprovalChoice): Promise<void> {
  await callService("/groups/approve", { conversationId: conversation.id, messageId, approvalId, choice });
}

/** Réponse à une question de l'agent pendant un tour mené par le service, qui la transmet à Hermes. */
export async function answerInGroup(conversation: Conversation, messageId: string, questionId: string, answer: QuestionAnswer): Promise<void> {
  await callService("/groups/answer", { conversationId: conversation.id, messageId, questionId, answer });
}
