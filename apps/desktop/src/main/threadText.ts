/**
 * Ce que reçoit l'agent au premier tour d'un fil (ticket #24, shared/threads.ts) : la fin de la conversation d'origine,
 * jusqu'au message dont part le fil, avant le message de l'utilisateur.
 *
 * Elle part dans le texte du message, pas dans `conversation_history` de `/v1/runs` : Hermes n'écrit pas dans la
 * session un historique fourni par l'app (agent/session_persistence.py, `_db_flush_collect` : « already durable »),
 * le fil l'aurait donc oublié dès son deuxième message. Écrite dans le premier message de la session du fil, elle y
 * reste pour la suite. Sans Electron ni réseau : les tests l'importent tel quel.
 */
import type { Agent, Conversation } from "../shared/types";
import { shown } from "../shared/threads";
import { authorOf, contentOf } from "./asideText";

/** La fin de la conversation d'origine : 30 messages et 30 000 caractères au plus (6 000 par message, asideText.ts). */
const INTRO_MESSAGES = 30;
const INTRO_CHARS = 30_000;

/** Celui qui parle n'a pas encore de réponse aboutie dans le fil : sa session ne connaît pas la conversation d'origine. */
export function needsIntro(thread: Conversation, speakerId: string | undefined): boolean {
  return Boolean(thread.parent) && !thread.messages.some((m) => m.role === "assistant" && m.agentId === speakerId && m.status === "done" && !m.reminder);
}

/**
 * Le début du premier message d'un fil pour cet agent (`speaker` ; undefined : l'assistant d'une conversation libre),
 * ou "" : ce n'est pas un fil, il a déjà répondu dans ce fil, ou la conversation d'origine n'est plus là.
 */
export function threadIntro(thread: Conversation, parent: Conversation | undefined, speaker: Agent | undefined, agents: Agent[]): string {
  const fork = thread.parent;
  if (!fork || !parent || parent.id !== fork.conversationId || !needsIntro(thread, speaker?.id)) return "";
  const at = parent.messages.findIndex((m) => m.id === fork.messageId);
  // Le message dont part le fil n'est plus là : ce qui avait été écrit quand le fil s'est ouvert.
  const upTo = at >= 0 ? parent.messages.slice(0, at + 1) : parent.messages.filter((m) => m.createdAt <= fork.forkedAt);
  const all = upTo.filter(shown);
  const lines: string[] = [];
  let budget = INTRO_CHARS;
  for (const m of all.slice(-INTRO_MESSAGES).toReversed()) {
    const mine = m.role === "assistant" && m.agentId === speaker?.id;
    const line = `${mine ? "You" : authorOf(m, agents)}: ${contentOf(m)}`;
    if (line.length > budget) break;
    budget -= line.length;
    lines.unshift(line);
  }
  if (lines.length === 0) return "";
  const omitted = all.length - lines.length;
  return [
    `(The user opened this thread beside the conversation “${parent.title}”, which continues without this thread. Here is the end of that conversation, up to when they opened it. Don't redo anything that was done or started there.)`,
    omitted > 0 ? `(${omitted} older messages not included)` : "",
    ...lines,
    "(End of the original conversation. Their message in this thread:)",
  ]
    .filter(Boolean)
    .join("\n\n");
}
