/**
 * Importer sa mémoire (ticket #43), côté interface : la fenêtre s'ouvre de trois endroits (la carte d'accueil, la fiche
 * d'Orion, les Réglages) par un événement, et une seule, montée dans App.tsx, l'affiche. Sur iPhone, l'étape en cours est
 * gardée pendant qu'on est allé chez ChatGPT (iOS peut fermer Orion entre-temps) ; jamais le texte collé.
 */
import type { ImportSource } from "@shared/types";
import { isImportSource } from "@shared/memoryImport";

const OPEN = "orion:memory-import";
const CHANGED = "orion:memory-changed";
const KEY = "orion.memoryImport.step";
/** Une étape gardée plus vieille qu'une demi-heure ne revient pas. */
const KEPT_MS = 30 * 60_000;

/** `from` : depuis la fiche d'Orion, déjà ouverte en dessous (« Voir sa mémoire » n'a qu'à refermer). */
export function openMemoryImport(from?: "memory"): void {
  window.dispatchEvent(new CustomEvent(OPEN, { detail: from ?? null }));
}

export function onOpenMemoryImport(listener: (from?: "memory") => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<"memory" | null>).detail ?? undefined);
  window.addEventListener(OPEN, handler);
  return () => window.removeEventListener(OPEN, handler);
}

/** La mémoire générale vient de changer (import ou annulation) : la fiche d'Orion et la carte d'accueil suivent. */
export function memoryChanged(): void {
  window.dispatchEvent(new Event(CHANGED));
}

export function onMemoryChanged(listener: () => void): () => void {
  window.addEventListener(CHANGED, listener);
  return () => window.removeEventListener(CHANGED, listener);
}

export type SavedStep = { step: "source" | "ask" | "paste"; source: ImportSource | null };

export function saveStep(saved: SavedStep): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...saved, at: Date.now() }));
  } catch {
    // Stockage refusé : l'étape repartira du début.
  }
}

export function savedStep(): SavedStep | null {
  try {
    const data = JSON.parse(localStorage.getItem(KEY) ?? "null") as (SavedStep & { at?: number }) | null;
    if (!data || typeof data.at !== "number" || Date.now() - data.at > KEPT_MS) return null;
    if (data.step !== "ask" && data.step !== "paste") return null;
    return { step: data.step, source: isImportSource(data.source) ? data.source : null };
  } catch {
    return null;
  }
}

export function forgetStep(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* rien à oublier */
  }
}
