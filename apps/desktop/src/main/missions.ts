/**
 * Les missions (ticket 17 ; apps/sync/src/missions.ts) : dans une conversation directe, ou dans un groupe mené par le
 * service, un agent confie une partie de son travail à un autre agent de l'utilisateur, par un bloc ```orion-mission```.
 * À la fin de la réponse, l'app les confie au service (celle qui a mené la réponse ; pour un groupe, chaque appareil qui
 * la voit finir), qui fait travailler le destinataire dans un fil à part, puis relance le demandeur avec le compte
 * rendu. L'app envoie les deux consignes : celle du demandeur (pour le relancer tel qu'il est) et celle du destinataire,
 * titulaire de son fil. L'état des missions revient sur la réponse, par la synchro.
 *
 * Une question du destinataire (« mission-questions ») : la mission attend ta réponse (`needs_input`). Tu réponds depuis
 * sa carte, ou en écrivant dans le fil : l'app envoie ta réponse au service (`/missions/answer`), avec les deux consignes
 * à jour, et le destinataire reprend. Le service l'écrit dans le fil ; l'app l'y montre une fois qu'il l'a.
 */
import type { Agent, AttachmentUpload, ChatMessage, Conversation, Mission } from "../shared/types";
import { groupMissionsDue, missionBlocks, waitingMission } from "../shared/missions";
import { listAgents } from "./agents";
import { allConversations, getConversation } from "./conversations";
import { instructionsFor } from "./persona";
import { userMessage, type Publish } from "./runs";
import { claim, fetchService, groupsOnServer, serviceHas } from "./sync";

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetchService(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(data.error?.message ?? "Cette mission n'a pas pu être confiée au serveur.");
  return data;
}

/** Un agent, tel que le service le relance : sa consigne et son profil dédié s'il en a un. */
function member(agent: Agent, instructions: string) {
  return { id: agent.id, name: agent.name, role: agent.role, instructions, ...(agent.engine?.profile ? { profile: agent.engine.profile } : {}) };
}

/** La consigne du destinataire, titulaire de son fil : une conversation directe avec lui, d'où il ne confie pas le travail plus loin. */
function threadInstructions(to: Agent, agents: Agent[], thread: Conversation): string {
  return instructionsFor(to, agents, { conversation: thread, members: [], owner: to });
}

/**
 * Confie au service les missions d'une réponse finie, dans une conversation directe. `instructions` : la consigne du
 * demandeur pendant cette réponse. Un destinataire inconnu (un prénom qui n'est pas celui d'un agent) n'est pas
 * envoyé : la carte le dit.
 */
export async function noticeMissions(conversation: Conversation, reply: ChatMessage, speaker: Agent | undefined, sessionId: string, instructions: string, publish: Publish): Promise<void> {
  if (!serviceHas("missions") || reply.status !== "done" || conversation.kind !== "direct" || !speaker) return;
  const state = await confide(conversation, reply, speaker, sessionId, instructions);
  if (!state) return;
  reply.missions = state;
  publish(conversation, reply);
}

/**
 * Une réponse de groupe menée par le service vient de finir, et confie des missions (index.ts, par la synchro) : chaque
 * appareil en ligne les confie au service, qui ne les lance qu'une fois. Le demandeur reprendra dans le groupe, avec sa
 * consigne de membre et sa session dans le groupe. L'état revient sur la réponse par la synchro : c'est le service qui
 * l'écrit, l'appareil n'y touche pas.
 */
export async function noticeGroupMissions(conversation: Conversation, reply: ChatMessage, requester: Requester): Promise<void> {
  if (!serviceHas("missions") || !groupsOnServer() || !groupMissionsDue(conversation, reply, Date.now())) return;
  const speaker = listAgents().find((a) => a.id === reply.agentId);
  if (!speaker) return;
  const { instructions, sessionId } = requester(conversation, speaker.id);
  await confide(conversation, reply, speaker, sessionId, instructions);
}

/** Confie au service les missions d'une réponse finie ; renvoie leur état, ou undefined s'il n'y en a pas (ou en cas d'échec). */
async function confide(conversation: Conversation, reply: ChatMessage, speaker: Agent, sessionId: string, instructions: string): Promise<Mission[] | undefined> {
  const blocks = missionBlocks(reply.text);
  if (blocks.length === 0) return undefined;
  const agents = listAgents();
  const byName = (name: string) => agents.find((a) => a.name.toLowerCase() === name.replace(/^@/, "").trim().toLowerCase());
  const missions = blocks.flatMap((block, i) => {
    const to = byName(block.to);
    if (!to) return [];
    const thread: Conversation = { id: "", kind: "direct", title: "Mission", agentIds: [to.id], sessionId: "", createdAt: 0, updatedAt: 0, messages: [], mission: { id: "", parentConversationId: conversation.id, parentMessageId: reply.id } };
    return [{ id: `${reply.id}:${i}`, to: member(to, threadInstructions(to, agents, thread)), brief: block.mission, ...(block.doneWhen ? { doneWhen: block.doneWhen } : {}), ...(block.why ? { why: block.why } : {}) }];
  });
  if (missions.length === 0) return undefined;
  const request = conversation.messages.findLast((m) => m.role === "user" && m.createdAt <= reply.createdAt && !m.reminder)?.text;
  try {
    const { missions: state } = await post<{ missions: Mission[] }>("/missions/start", {
      conversationId: conversation.id,
      messageId: reply.id,
      kind: conversation.kind,
      title: conversation.title,
      from: { ...member(speaker, instructions), sessionId },
      missions,
      ...(request ? { request: request.slice(0, 8000) } : {}),
      names: agents.map(({ id, name }) => ({ id, name })),
      // Cette app sait montrer la question du destinataire et y faire répondre : il peut en poser une.
      ...(serviceHas("mission-questions") ? { ask: true } : {}),
    });
    return state;
  } catch (e) {
    console.error(`Missions de la réponse ${reply.id} :`, (e as Error).message);
    return undefined;
  }
}

/** « Arrêter » : le fil s'arrête, et le demandeur n'est pas relancé. */
export async function stopMission(messageId: string, missionId: string): Promise<void> {
  await post("/missions/stop", { messageId, missionId });
}

/** Qui a confié la mission, tel que le service le relancera : sa consigne et sa session dans la conversation de départ (index.ts). */
export type Requester = (parent: Conversation, agentId: string | undefined) => { instructions: string; sessionId: string };

/** « Répondre » sur la carte d'une mission qui attend ta réponse. */
export async function answerMission(messageId: string, missionId: string, text: string, publish: Publish, requester: Requester): Promise<void> {
  const parent = allConversations().find((c) => c.messages.some((m) => m.id === messageId));
  const message = parent?.messages.find((m) => m.id === messageId);
  const mission = message?.missions?.find((m) => m.id === missionId);
  if (!parent || !message || mission?.state !== "needs_input") throw new Error("Cette mission n'attend plus de réponse.");
  const thread = mission.threadId ? getConversation(mission.threadId) : undefined;
  if (!thread) throw new Error("Le fil de cette mission n'est pas encore arrivé sur cet appareil.");
  await reply(parent, message, mission, thread, text, publish, requester);
}

/**
 * Ce que tu écris dans le fil d'une mission qui attend ta réponse lui répond. false : le fil n'attend rien, le message
 * part comme dans une autre conversation.
 */
export async function answerInThread(thread: Conversation, text: string, uploads: AttachmentUpload[], publish: Publish, requester: Requester): Promise<boolean> {
  if (!serviceHas("mission-questions")) return false;
  const waiting = waitingMission(thread, getConversation);
  const parent = waiting && getConversation(thread.mission!.parentConversationId);
  if (!waiting || !parent) return false;
  if (uploads.length) throw new Error("Réponds à sa question par un message, sans pièce jointe : tu pourras lui envoyer tes fichiers ensuite.");
  await reply(parent, waiting.message, waiting.mission, thread, text, publish, requester);
  return true;
}

async function reply(parent: Conversation, message: ChatMessage, mission: Mission, thread: Conversation, text: string, publish: Publish, requester: Requester): Promise<void> {
  const answer = text.trim();
  if (!answer) throw new Error("Écris ta réponse d'abord.");
  const agents = listAgents();
  const to = agents.find((a) => a.id === mission.to);
  const from = mission.from ? agents.find((a) => a.id === mission.from) : undefined;
  if (!to || !from) throw new Error("Cet agent a été supprimé.");
  const { instructions, sessionId } = requester(parent, from.id);
  const user = userMessage(answer);
  const { missions } = await post<{ missions: Mission[] }>("/missions/answer", {
    messageId: message.id,
    missionId: mission.id,
    user: { id: user.id, text: user.text, createdAt: user.createdAt },
    kind: parent.kind,
    title: parent.title,
    from: { ...member(from, instructions), sessionId },
    to: member(to, threadInstructions(to, agents, thread)),
    names: agents.map(({ id, name }) => ({ id, name })),
  });
  // Le service l'a écrite dans le fil : cet appareil la montre tout de suite, sans la lui renvoyer (voir `claim`).
  if (!thread.messages.some((m) => m.id === user.id)) {
    thread.messages.push(user);
    thread.updatedAt = Date.now();
    claim(user);
    publish(thread, user);
  }
  message.missions = missions;
  publish(parent, message);
}
