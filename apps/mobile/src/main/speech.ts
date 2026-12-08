/**
 * « Écouter » une réponse, version iOS (remplace apps/desktop/src/main/speech.ts) : la voix française d'iOS, par le
 * plugin natif. Celle de la webview se tairait avec le bouton silencieux et ne baisserait pas la musique.
 */
import type { PluginListenerHandle } from "@capacitor/core";
import type { SpeakOptions, SpeechEvent, SpeechVoice } from "@shared/types";
import { OrionNative } from "../native";

let listener: Promise<PluginListenerHandle> | null = null;
let report: (event: SpeechEvent) => void = () => {};

/** `options` : la voix de l'agent, la vitesse des Réglages, et `append` pour une réponse lue pendant qu'elle s'écrit. */
export async function speak(id: string, parts: string[], options: SpeakOptions, onEvent: (event: SpeechEvent) => void): Promise<void> {
  report = onEvent;
  listener ??= OrionNative.addListener("speech", (event) => report(event));
  await listener;
  await OrionNative.speak({ id, parts, ...options });
}

export async function stopSpeaking(): Promise<void> {
  await OrionNative.stopSpeaking();
}

/** Les voix françaises installées sur l'iPhone (la fiche d'un agent, « Sa voix »). */
export async function speechVoices(): Promise<SpeechVoice[]> {
  return (await OrionNative.speechVoices()).voices;
}
