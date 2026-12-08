/**
 * « Parler à Orion » sur iPhone et iPad, côté système (remplace apps/desktop/src/main/talkNative.ts, même interface).
 * Pas de raccourci clavier global ici : le bouton Action, Siri et Raccourcis passent par Talk.swift, et les liens
 * orion:// par @capacitor/app (src/talk.ts).
 */
import { OrionNative } from "../native";

export function listenForLinks(_open: (url: string) => void): void {}

export function setShortcut(_shortcut: unknown, _press: () => void): void {}

export function shortcutTaken(): boolean {
  return false;
}

/** Les agents changent : Siri et Raccourcis apprennent leurs prénoms (« Parle à Léa dans Orion »). */
export function setTargets(agents: { id: string; name: string }[]): void {
  void OrionNative.talkTargets({ agents }).catch((e: Error) => console.error(`Parler à Orion : ${e.message}`));
}
