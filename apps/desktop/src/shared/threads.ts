/**
 * Les fils (ticket #24, partie c) : une conversation ouverte à côté d'une conversation directe, depuis l'un de ses
 * messages, avec le même agent. Chacune avance de son côté (une réponse à la fois par conversation, orchestrator.ts),
 * donc l'agent répond dans le fil sans attendre la fin de sa tâche dans la conversation principale.
 *
 * Un fil a sa propre session Hermes (`orion-<uuid>`) : ni la conversation d'origine ni sa session ne changent. La
 * copie de session de Hermes (`/api/sessions/{id}/fork`) n'est pas utilisée : elle termine la session d'origine, que le
 * nettoyage automatique de Hermes finit par supprimer. Son premier tour reçoit à la place la fin de la conversation
 * d'origine (main/threadText.ts). Sans Electron : l'interface et les tests l'importent tel quel.
 */
import type { ChatMessage, Conversation } from "./types";

/** Fils ouverts au plus par conversation. */
export const MAX_THREADS = 3;

export const THREADS_FULL = "Trois fils au plus par conversation : ferme-en un pour en ouvrir un autre.";

/**
 * Peut-on ouvrir un fil depuis cette conversation : une conversation directe (avec un agent, ou libre), qui n'est ni
 * le fil d'une mission, ni elle-même un fil. `exists` : la conversation d'origine d'un fil est-elle encore là (un fil
 * dont l'origine a été supprimée sur un ancien appareil est une conversation comme une autre).
 */
export function canThread(conversation: Pick<Conversation, "kind" | "mission" | "parent">, exists: (id: string) => boolean): boolean {
  if (conversation.kind !== "direct" || conversation.mission) return false;
  return !(conversation.parent && exists(conversation.parent.conversationId));
}

/** Les fils d'une conversation, du plus ancien au plus récent. */
export function threadsOf(conversations: Iterable<Conversation>, conversationId: string): Conversation[] {
  return [...conversations].filter((c) => c.parent?.conversationId === conversationId).sort((a, b) => a.createdAt - b.createdAt);
}

/** « Fil 2 », « Fil 3 »… : la conversation principale est le premier. Le titre change au premier message du fil. */
export function threadTitle(taken: string[]): string {
  for (let n = 2; ; n++) if (!taken.includes(`Fil ${n}`)) return `Fil ${n}`;
}

/** Un message qui compte dans ce dont le fil part : ni un PASS, ni un message qui attend le réseau, ni une bulle vide. */
export function shown(m: ChatMessage): boolean {
  return m.status !== "passed" && !m.outbox && Boolean(m.text.trim() || m.attachments?.length);
}

/**
 * Le message dont part le fil : celui choisi (« Continuer dans un fil »), ou le dernier (« Nouveau fil »). Lève une
 * erreur lisible si ce n'est pas possible.
 */
export function forkPoint(messages: ChatMessage[], messageId?: string): ChatMessage {
  if (messageId) {
    const message = messages.find((m) => m.id === messageId);
    if (!message) throw new Error("Ce message n'est plus dans la conversation.");
    if (message.outbox) throw new Error("Ce message n'est pas encore parti : attends qu'il parte pour ouvrir un fil.");
    return message;
  }
  const last = messages.findLast(shown);
  if (!last) throw new Error("Écris d'abord dans la conversation : le fil part de ce qui s'y est dit.");
  return last;
}

/**
 * Le nouveau fil, sans l'enregistrer (conversations.ts le fait) : le même agent et le même niveau de confiance que la
 * conversation d'origine, une nouvelle session.
 */
export function newThread(parent: Conversation, existing: Conversation[], fork: ChatMessage, ids: { id: string; session: string }, now: number): Conversation {
  if (existing.length >= MAX_THREADS) throw new Error(THREADS_FULL);
  return {
    id: ids.id,
    kind: "direct",
    title: threadTitle(existing.map((t) => t.title)),
    agentIds: [...parent.agentIds],
    sessionId: ids.session,
    createdAt: now,
    updatedAt: now,
    messages: [],
    parent: { conversationId: parent.id, messageId: fork.id, forkedAt: now },
    ...(parent.trust ? { trust: parent.trust } : {}),
  };
}

/** « Rapporter dans la conversation » : la dernière réponse aboutie du fil, sans ses blocs ```orion-…``` (des cartes). */
export function bringBack(thread: Conversation): string | null {
  const last = thread.messages.findLast((m) => m.role === "assistant" && m.status === "done" && !m.reminder && m.text.trim());
  const text = last?.text.replace(/```orion-[\s\S]*?(```|$)/g, "").trim();
  return text ? `D'après notre fil à côté :\n\n${text}` : null;
}
