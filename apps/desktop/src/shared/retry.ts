import type { ChatMessage } from "./types";

/**
 * La réponse que « Réessayer » peut relancer : la dernière de la conversation, en échec ou interrompue, quand plus rien
 * ne tourne (ni réponse, ni sous-tâches qu'elle aurait lancées). Une réponse plus ancienne a déjà été suivie d'autres
 * messages : on ne la relance pas. Un rappel d'une tâche planifiée arrivé entre-temps ne compte pas.
 */
export function retryable(messages: ChatMessage[]): ChatMessage | undefined {
  if (messages.some((m) => m.status === "running")) return undefined;
  const last = messages.findLast((m) => m.status !== "passed" && !m.reminder);
  if (last?.role !== "assistant" || (last.status !== "error" && last.status !== "stopped")) return undefined;
  return last.delegations?.some((d) => d.state === "running" || d.state === "stopping") ? undefined : last;
}
