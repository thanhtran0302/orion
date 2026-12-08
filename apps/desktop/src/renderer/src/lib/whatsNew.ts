/**
 * « Quoi de neuf » : les notes de version de CHANGELOG.md, livrées dans l'app (rien à télécharger, même hors ligne).
 * La fenêtre s'ouvre seule une fois après une mise à jour, ou depuis Réglages (`openWhatsNew`), par un événement ;
 * une seule, montée dans App.tsx, l'affiche. La dernière version vue est gardée sur cet appareil : le Mac et l'iPhone
 * ne se mettent pas à jour en même temps.
 */
import text from "../../../../CHANGELOG.md?raw";
import { parseChangelog, type Release } from "@shared/changelog";

const OPEN = "orion:whats-new";
const KEY = "orion.whatsNew.seen";

export const RELEASES: Release[] = parseChangelog(text);

export function openWhatsNew(): void {
  window.dispatchEvent(new Event(OPEN));
}

export function onOpenWhatsNew(listener: () => void): () => void {
  window.addEventListener(OPEN, listener);
  return () => window.removeEventListener(OPEN, listener);
}

export function seenVersion(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function markSeen(): void {
  try {
    if (RELEASES[0]) localStorage.setItem(KEY, RELEASES[0].version);
  } catch {
    // Stockage refusé : la fenêtre reviendra au prochain lancement, sans autre conséquence.
  }
}
