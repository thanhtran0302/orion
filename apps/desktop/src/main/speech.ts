/**
 * « Écouter » une réponse : seulement dans l'app iOS, où ce module est remplacé (apps/mobile/src/main/speech.ts) par la
 * voix d'iOS. Sur Mac, la fenêtre lit elle-même, avec la voix de macOS et ses voix (renderer/src/lib/speech.ts).
 */
import type { SpeakOptions, SpeechEvent, SpeechVoice } from "../shared/types";

export async function speak(_id: string, _parts: string[], _options: SpeakOptions, _onEvent: (event: SpeechEvent) => void): Promise<void> {
  throw new Error("On Mac, reading aloud happens in the window.");
}

export async function stopSpeaking(): Promise<void> {}

export async function speechVoices(): Promise<SpeechVoice[]> {
  return [];
}
