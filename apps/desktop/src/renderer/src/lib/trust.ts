import { useSyncExternalStore } from "react";
import type { AccessRequest, Grant } from "@shared/types";

/**
 * Les niveaux de confiance (ticket 7) : si le serveur les connaît (fonction « trust »), les cartes de lecture et de
 * modification (main/trust.ts), et les autorisations. Un seul abonnement pour toute l'interface : chaque réponse ne lit
 * que ses cartes.
 */
type Snapshot = { available: boolean; requests: AccessRequest[]; grants: Grant[] };

let snapshot: Snapshot = { available: false, requests: [], grants: [] };
let heard = false;
const listeners = new Set<() => void>();

function refresh(): void {
  void Promise.all([window.orion.trust.available(), window.orion.trust.requests(), window.orion.trust.grants()]).then(([available, requests, grants]) => {
    heard = true;
    snapshot = { available, requests, grants };
    for (const listener of listeners) listener();
  }, () => {});
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && !heard) {
    window.orion.onTrust(() => refresh());
    // Le service peut l'annoncer plus tard (joint, mis à jour) : on relit à chaque synchro.
    window.orion.onSync(() => refresh());
    refresh();
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTrust(): Snapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}
