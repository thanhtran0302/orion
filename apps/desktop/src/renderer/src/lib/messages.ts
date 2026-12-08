import type { ChatMessage } from "@shared/types";

/**
 * Message reçu du processus principal : mis à jour sur place, ou déplacé juste après `after` quand la conversation
 * l'a rangé ailleurs (une réponse en cours passe après un message transmis pendant qu'elle s'écrivait).
 * `after` inconnu ici : on garde l'ancienne place, ou on ajoute le message à la fin.
 */
export function placeMessage(messages: ChatMessage[], message: ChatMessage, after?: string | null): ChatMessage[] {
  const at = messages.findIndex((m) => m.id === message.id);
  const inPlace = () => (at === -1 ? [...messages, message] : messages.with(at, message));
  if (after === undefined) return inPlace();
  const previous = at === -1 ? undefined : at === 0 ? null : messages[at - 1].id;
  if (at !== -1 && previous === after) return inPlace();
  const others = at === -1 ? messages : messages.toSpliced(at, 1);
  if (after === null) return [message, ...others];
  const anchor = others.findIndex((m) => m.id === after);
  return anchor === -1 ? inPlace() : others.toSpliced(anchor + 1, 0, message);
}
