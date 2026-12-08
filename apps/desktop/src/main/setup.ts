/**
 * « Configure-moi » (ticket 18, shared/setup.ts) : l'appui sur la carte d'un agent vierge. Sa réponse est écrite à
 * l'avance, sans run ni serveur ; `Conversation.setup` part par la synchro, et la consigne de ses réponses suivantes
 * change tant que dure la configuration (persona.ts). Rien d'autre ne se fait sans un appui.
 */
import type { ChatMessage, Conversation } from "../shared/types";
import { blankAgent, setupGreeting } from "../shared/setup";
import { getAgent } from "./agents";
import { getPreferences } from "./preferences";
import { agentMessage } from "./runs";

export function startSetup(conversation: Conversation, publish: (conversation: Conversation, message: ChatMessage) => void): void {
  const agent = conversation.kind === "direct" && conversation.agentIds.length === 1 ? getAgent(conversation.agentIds[0]) : undefined;
  if (!agent || !blankAgent(agent)) throw new Error(agent ? `${agent.name} already has a profile: write to it directly.` : "Only a brand-new agent can be set up this way.");
  if (conversation.setup || conversation.messages.some((m) => m.role === "user")) throw new Error("This conversation has already started: write to it directly.");
  const reply: ChatMessage = { ...agentMessage(agent), text: setupGreeting(getPreferences().address), status: "done" };
  conversation.messages.push(reply);
  conversation.setup = { at: reply.createdAt };
  conversation.updatedAt = reply.createdAt;
  publish(conversation, reply);
}
