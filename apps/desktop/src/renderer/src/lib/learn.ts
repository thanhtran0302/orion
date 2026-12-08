import { useSyncExternalStore } from "react";
import { canLearn, LEARN_TEXT } from "@shared/skills";
import type { ChatMessage } from "@shared/types";
import { useConversationId } from "./views";

/**
 * Le serveur tient-il une bibliothèque de savoir-faire ? Lu une fois pour toute l'app (chaque bulle le demande), puis
 * relu quand la bibliothèque change.
 */
let available = false;
let started = false;
const listeners = new Set<() => void>();

function start(): void {
  if (started) return;
  started = true;
  const read = () =>
    void window.orion.skills.available().then(
      (a) => {
        if (a === available) return;
        available = a;
        for (const listener of listeners) listener();
      },
      () => {},
    );
  read();
  window.orion.onSkills(read);
}

function subscribe(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * « Apprendre ceci » (shared/skills.ts) : la conversation où l'envoyer, si l'action se montre sous cette réponse (le
 * serveur a la bibliothèque, l'utilisateur peut écrire ici, la réponse est une démarche aboutie). Sinon, null.
 */
export function useLearnIn(message: ChatMessage, writable: boolean): string | null {
  const conversationId = useConversationId();
  const ready = useSyncExternalStore(subscribe, () => available);
  return writable && ready && conversationId && canLearn(message) ? conversationId : null;
}

/**
 * Envoie « Apprends à refaire ça, pour la prochaine fois. » en réponse à cette bulle. Si l'agent travaille encore à
 * autre chose, le message attend la fin de sa réponse.
 */
export function learnFrom(conversationId: string, message: ChatMessage, excerpt: string): void {
  void window.orion.chat
    .send(conversationId, LEARN_TEXT, [], { queue: true, replyTo: { messageId: message.id, agentId: message.agentId, excerpt } })
    .catch((e: unknown) => console.error("Apprendre ceci :", e));
}
