/**
 * Messages vocaux, version iOS (remplace apps/desktop/src/main/voice.ts) : le plugin natif écoute le micro, et la
 * reconnaissance vocale d'Apple transcrit, sur l'iPhone quand il le peut (gratuit, hors ligne, rien ne part). Le texte
 * arrive au fur et à mesure ; c'est lui qui part à l'agent.
 */
import type { PluginListenerHandle } from "@capacitor/core";
import type { VoiceOptions, VoiceResult, VoiceUpdate } from "@shared/types";
import { OrionNative } from "../native";

let listeners: PluginListenerHandle[] = [];

function unlisten(): void {
  for (const listener of listeners) void listener.remove();
  listeners = [];
}

export async function startVoice(onUpdate: (update: VoiceUpdate) => void, options?: VoiceOptions): Promise<void> {
  unlisten();
  listeners = await Promise.all([
    OrionNative.addListener("dictation", (update) => {
      onUpdate(update);
      if (update.ended) unlisten();
    }),
    OrionNative.addListener("dictationLevel", ({ level }) => onUpdate({ level })),
  ]);
  try {
    await OrionNative.startDictation(options);
  } catch (e) {
    unlisten();
    throw e;
  }
}

export async function stopVoice(): Promise<VoiceResult> {
  try {
    return await OrionNative.stopDictation();
  } finally {
    unlisten();
  }
}

export async function cancelVoice(): Promise<void> {
  unlisten();
  await OrionNative.cancelDictation();
}
