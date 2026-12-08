/**
 * Les routines « Quand un message arrive », version iOS (remplace apps/desktop/src/main/messageTriggers.ts) : iOS ne
 * laisse lire les messages à aucune app. C'est le Mac qui écoute ; la fiche le dit sur l'iPhone.
 */
import type { Routine } from "@shared/types";

export const MESSAGES_CATCH_UP_MS = 12 * 3600_000;

export function matches(_routine: Routine, _message: { sender: string; text: string }): boolean {
  return false;
}

export function startMessageTriggers(_routines: () => Routine[]): void {}

export async function check(): Promise<void> {}

export async function tryMessageRoutine(_routine: Routine): Promise<void> {
  throw new Error("Try it from your Mac: it's the one that reads your messages.");
}
