/**
 * Ce qui a changé dans les données gardées sur l'appareil, pour la synchronisation (`sync.ts`).
 *
 * Chaque magasin (agents, conversations, mémoires des agents, préférences) prévient après avoir écrit son fichier.
 * Une suppression faite par l'utilisateur est signalée à part : la synchro ne supprime jamais une donnée sur le
 * serveur parce qu'elle manque ici, seulement parce qu'on l'a supprimée.
 */
/** `view` et `viewItem` : les vues dans la conversation (views.ts), envoyées seulement à un service qui les connaît. */
/** `libraryPin` : les épingles de la bibliothèque d'un agent ou d'un groupe (library.ts), de même. */
/** `sendRule` : les règles des envois (sendRules.ts, ticket 42), seulement à un service qui annonce `sends-review`. */
/** `grant` : les autorisations des niveaux de confiance (trust.ts, ticket 7), seulement à un service qui annonce `trust`. */
export type RecordKind = "agent" | "conversation" | "message" | "agentMemory" | "profile" | "view" | "viewItem" | "libraryPin" | "sendRule" | "grant";

const listeners = new Set<() => void>();
const removals: { kind: RecordKind; id: string }[] = [];

export function onChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function changed(): void {
  for (const listener of listeners) listener();
}

/** L'utilisateur a supprimé cette donnée : elle doit disparaître de ses autres appareils. */
export function removed(kind: RecordKind, id: string): void {
  removals.push({ kind, id });
  changed();
}

/** Les suppressions signalées depuis le dernier appel. */
export function takeRemovals(): { kind: RecordKind; id: string }[] {
  return removals.splice(0);
}
