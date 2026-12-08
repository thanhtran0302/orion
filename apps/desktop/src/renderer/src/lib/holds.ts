import { useSyncExternalStore } from "react";
import type { GroupHolds } from "@shared/types";

/**
 * Les pauses des groupes (« stop @Léa », ticket 16 ; main/holds.ts) : qui est en pause dans chaque groupe, et si le
 * service sait mettre en pause et faire revenir d'un bouton (fonction « holds »). Un seul abonnement pour toute
 * l'interface.
 */
let snapshot: GroupHolds = { available: false, paused: {} };
let heard = false;
const listeners = new Set<() => void>();

function refresh(): void {
  window.orion.groups.holds().then((next) => {
    heard = true;
    snapshot = next;
    for (const listener of listeners) listener();
  }, () => {});
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && !heard) {
    window.orion.onGroupState(() => refresh());
    // Les conversations arrivent par la synchro : un groupe tout juste reçu a peut-être déjà une pause.
    window.orion.onSync(() => refresh());
    refresh();
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const NONE: string[] = [];

/** Les membres en pause dans ce groupe (du plus ancien au plus récent), et si « Arrêter » et « Reprendre » marchent. */
export function useHolds(conversationId: string | null | undefined): { available: boolean; paused: string[] } {
  const holds = useSyncExternalStore(subscribe, () => snapshot);
  return { available: holds.available, paused: (conversationId && holds.paused[conversationId]) || NONE };
}
