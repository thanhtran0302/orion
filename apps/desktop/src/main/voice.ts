/**
 * Messages vocaux : seulement dans l'app iOS, où ce module est remplacé (apps/mobile/src/main/voice.ts) par la
 * reconnaissance vocale d'Apple. Sur Mac, la dictée de macOS écrit déjà dans le champ de saisie.
 */
import type { VoiceOptions, VoiceResult, VoiceUpdate } from "../shared/types";

const UNAVAILABLE = "Les messages vocaux ne sont disponibles que sur iPhone et iPad.";

export async function startVoice(_onUpdate: (update: VoiceUpdate) => void, _options?: VoiceOptions): Promise<void> {
  throw new Error(UNAVAILABLE);
}

export async function stopVoice(): Promise<VoiceResult> {
  throw new Error(UNAVAILABLE);
}

export async function cancelVoice(): Promise<void> {}
