/**
 * Les réactions (shared/reactions.ts), côté app.
 * - `react` : ta réaction sur la réponse d'un agent. Rien ne part à l'agent : il l'apprend avec ton message suivant.
 * - `reactInstead` : un message qui n'appelle pas de réponse (« merci », et, quand Jev en est sûr, « ok », « parfait »)
 *   ne fait pas travailler l'agent. Celui qui vient de répondre y pose une réaction, et le lira avec le message suivant.
 */
import { THANKS_REACTION, ackReaction, asksSomething, autoReaction, isReaction, maybeAck, thanksOnly, withUserReaction } from "../shared/reactions";
import type { ChatMessage, Conversation, Reaction } from "../shared/types";

type Publish = (conversation: Conversation, message: ChatMessage) => void;

/** Ta réaction sur la réponse d'un agent (`emoji`), ou plus de réaction (null). */
export function react(conversation: Conversation, messageId: string, emoji: string | null, publish: Publish): void {
  const message = conversation.messages.find((m) => m.id === messageId && m.role === "assistant");
  if (!message) throw new Error("This reply no longer exists.");
  if (emoji !== null && !isReaction(emoji)) throw new Error("This reaction doesn't exist.");
  const reactions = withUserReaction(message.reactions, emoji, Date.now());
  if (reactions) message.reactions = reactions;
  else delete message.reactions;
  publish(conversation, message);
}

/**
 * La réponse à laquelle ce message fait suite, si elle est finie et n'attend rien de l'utilisateur : la dernière
 * réponse affichée avant lui, avec entre les deux seulement des messages auxquels un agent a déjà réagi.
 */
function answered(conversation: Conversation, user: ChatMessage): ChatMessage | undefined {
  const before = conversation.messages.slice(0, conversation.messages.indexOf(user));
  for (let i = before.length - 1; i >= 0; i--) {
    const m = before[i];
    if (m.role === "user") {
      if (autoReaction(m)) continue;
      return undefined;
    }
    // Masqués (PASS d'un groupe) ou une ligne discrète d'une routine : pas une réponse.
    if (m.status === "passed" || (m.reminder?.outcome && m.reminder.outcome !== "failed")) continue;
    if (m.status !== "done") return undefined;
    return asksSomething(m) ? undefined : m;
  }
  return undefined;
}

/**
 * L'agent qui vient de répondre réagit à ce message au lieu d'y répondre, s'il n'appelle pas de réponse : un
 * remerciement (reconnu ici), ou, hors groupe, un message court dont Jev est sûr qu'il n'attend rien (`noReply`,
 * jev.ts). Dans un groupe, le choix de qui répond s'occupe du reste. Renvoie vrai si l'agent a réagi : alors aucune
 * réponse ne part.
 */
export async function reactInstead(conversation: Conversation, user: ChatMessage, publish: Publish, noReply?: () => Promise<boolean>): Promise<boolean> {
  if (user.role !== "user" || user.attachments?.length || autoReaction(user)) return false;
  if (conversation.messages.some((m) => m.status === "running")) return false;
  const last = answered(conversation, user);
  if (!last) return false;
  let emoji: string | null = null;
  if (thanksOnly(user.text)) emoji = THANKS_REACTION;
  else if (noReply && conversation.kind !== "group" && maybeAck(user.text) && (await noReply())) emoji = ackReaction(user.text);
  // Pendant que Jev jugeait, la conversation a continué : la réponse part comme avant.
  if (!emoji || !conversation.messages.includes(user) || conversation.messages.some((m) => m.status === "running")) return false;
  setAgentReaction(user, emoji, last.agentId);
  publish(conversation, user);
  return true;
}

/** Un agent réagit à ce message (`auto` : au lieu d'y répondre). */
export function setAgentReaction(user: ChatMessage, emoji: string, agentId: string | undefined): void {
  const reaction: Reaction = { emoji, from: "agent", ...(agentId ? { agentId } : {}), at: Date.now(), auto: true };
  user.reactions = [...(user.reactions ?? []).filter((r) => r.from !== "agent" || r.agentId !== agentId), reaction];
}

/** « Lui faire répondre » : la réaction de l'agent s'efface, il répond. */
export function dropAutoReaction(user: ChatMessage): void {
  const reactions = (user.reactions ?? []).filter((r) => !(r.from === "agent" && r.auto));
  if (reactions.length) user.reactions = reactions;
  else delete user.reactions;
}
