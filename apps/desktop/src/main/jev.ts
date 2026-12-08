/**
 * Jev, le modèle de décision de TypeSafe, par Orion Sync (ticket 26 ; apps/sync/src/jev.ts) : des décisions en 0,2 s,
 * sans faire travailler l'agent. Chacune ne sert que si le serveur l'annonce, et ne bloque jamais rien : sans réponse
 * nette, tout se passe comme avant.
 * - `jev-route` : en conversation directe, un autre agent est-il clairement mieux placé pour ce message ? L'app le
 *   propose sous le message (`ChatMessage.hint`) ; l'agent de la conversation répond quand même.
 * - `jev-aside` : une question à côté demande-t-elle d'agir ? Le panneau le dit tout de suite, sans lancer de réponse.
 * - `jev-ack` : un message court (« ok », « parfait ») n'appelle-t-il aucune réponse ? L'agent y réagit sans travailler
 *   (reactions.ts).
 */
import type { Agent, ChatMessage, Conversation } from "../shared/types";
import { fetchService, serviceHas } from "./sync";

/** La question à côté attend Jev avant de partir : au-delà, elle part comme avant. */
const ASIDE_WAIT_MS = 1500;
const ROUTE_WAIT_MS = 5000;
/** Un « ok » attend Jev avant de partir : au-delà, la réponse part comme avant. */
const ACK_WAIT_MS = 1500;

type Line = { from: string; text: string };

/** La fin de la conversation, telle que Jev la lit : 6 messages, 300 caractères chacun. */
function linesOf(messages: ChatMessage[], agents: Agent[]): Line[] {
  const name = (id?: string) => agents.find((a) => a.id === id)?.name ?? "an agent";
  return messages
    .filter((m) => m.text && m.status !== "passed" && m.status !== "running")
    .slice(-6)
    .map((m) => ({ from: m.role === "user" ? "Utilisateur" : name(m.agentId), text: m.text.replace(/\s+/g, " ").slice(0, 300) }));
}

async function ask<T>(path: string, body: unknown, wait: number): Promise<T | null> {
  try {
    const res = await fetchService(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(wait),
    });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/** L'agent à proposer pour ce message d'une conversation directe, ou null. */
export async function suggestAgent(conversation: Conversation, user: ChatMessage, agents: Agent[]): Promise<string | null> {
  const current = conversation.agentIds[0];
  if (!serviceHas("jev-route") || conversation.kind !== "direct" || !current || !user.text.trim() || agents.length < 2) return null;
  const before = conversation.messages.slice(0, conversation.messages.indexOf(user));
  const result = await ask<{ suggest: { agentId: string } | null }>(
    "/jev/route",
    {
      agentId: current,
      members: agents.map((a) => ({ id: a.id, name: a.name, role: a.role, ...(a.master ? { master: true } : {}) })),
      recent: linesOf(before, agents),
      text: user.text,
      conversationId: conversation.id,
      messageId: user.id,
    },
    ROUTE_WAIT_MS,
  );
  const agentId = result?.suggest?.agentId;
  return agentId && agentId !== current && agents.some((a) => a.id === agentId) ? agentId : null;
}

/**
 * Un message court (« ok », « parfait », 👍) n'appelle-t-il aucune réponse ? Vrai seulement quand Jev en est sûr
 * (`jev-ack`, ticket des réactions) : l'agent y réagit alors sans travailler. Au-delà de 1,5 s, ou sans réponse nette,
 * la réponse part comme avant.
 */
export async function noReplyNeeded(conversation: Conversation, user: ChatMessage, agents: Agent[]): Promise<boolean> {
  if (!serviceHas("jev-ack") || !user.text.trim()) return false;
  const before = conversation.messages.slice(0, conversation.messages.indexOf(user));
  const result = await ask<{ reply: boolean | null }>(
    "/jev/ack",
    { recent: linesOf(before, agents), text: user.text, conversationId: conversation.id, messageId: user.id },
    ACK_WAIT_MS,
  );
  return result?.reply === false;
}

/** La question à côté demande d'agir, et Jev en est sûr. */
export async function asideActs(conversation: Conversation, agents: Agent[], question: string): Promise<boolean> {
  if (!serviceHas("jev-aside") || !question.trim()) return false;
  const result = await ask<{ acts: true | null }>(
    "/jev/aside",
    { recent: linesOf(conversation.messages, agents), question, conversationId: conversation.id },
    ASIDE_WAIT_MS,
  );
  return result?.acts === true;
}
