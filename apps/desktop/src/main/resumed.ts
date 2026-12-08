/**
 * Une réponse menée d'ici que l'orchestrateur n'a pas suivie jusqu'au bout : l'app a été fermée, ou tuée par iOS,
 * pendant qu'elle s'écrivait. Elle est reprise au lancement (`resumeRun`), ou le service en a écrit la fin (watch.ts).
 * Ce que `speak` fait après un tour reste alors à faire : avancer le repère de lecture de l'agent, et reprendre les
 * messages restés « en file » derrière elle (orchestrator.ts, `resumeQueued`). À part, sans Electron, pour être testé.
 */
import type { ChatMessage, Conversation } from "../shared/types";

/**
 * Ce qui précède la réponse est vu par son agent, comme après un tour (`markSeen`, orchestrator.ts). Sans ça, le repère
 * restait avant le message auquel elle a répondu, et l'agent le recevait de nouveau avec le message suivant. Seulement
 * un repère déjà posé, et jamais en arrière : sans repère, l'orchestrateur compte déjà tout ce qui précède sa dernière
 * réponse (`seenIndex`) ; un tour venu entre-temps a pu le pousser plus loin. Ce qui suit la réponse (un message en
 * file, un message qui attend le réseau) reste à lire. Renvoie true si le repère a bougé.
 */
export function seenThrough(conversation: Conversation, reply: ChatMessage): boolean {
  if (reply.role !== "assistant" || reply.status === "running") return false;
  const at = conversation.messages.findIndex((m) => m.id === reply.id);
  if (at === -1) return false;
  // La clé de `keyOf` (orchestrator.ts) : l'agent qui a répondu, ou l'assistant d'une conversation libre.
  const key = reply.agentId ?? "assistant";
  const cursor = conversation.cursors?.[key];
  if (cursor === undefined || cursor >= at + 1) return false;
  conversation.cursors![key] = at + 1;
  return true;
}

/** Les messages de l'utilisateur rangés après `reply` qui attendent sa fin (« Sera pris en compte dès qu'il aura fini »). */
export function queuedAfter(conversation: Conversation, reply: ChatMessage): ChatMessage[] {
  const at = conversation.messages.findIndex((m) => m.id === reply.id);
  return at === -1 ? [] : conversation.messages.slice(at + 1).filter((m) => m.role === "user" && m.delivery === "queued");
}

/**
 * La réponse derrière laquelle des messages attendent « en file » : la dernière avant le premier d'entre eux. Un rappel
 * écrit par le service entre les deux ne compte pas : ce n'est pas lui qu'ils attendaient.
 */
export function queuedBehind(conversation: Conversation): ChatMessage | undefined {
  const first = conversation.messages.findIndex((m) => m.role === "user" && m.delivery === "queued");
  if (first === -1) return undefined;
  return conversation.messages.slice(0, first).findLast((m) => m.role === "assistant" && !m.reminder);
}
