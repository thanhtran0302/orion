/**
 * « Parler à Orion » sur iPhone et iPad (ticket #46) : le bouton Action, Siri et Raccourcis (TalkIntent, Talk.swift),
 * et le lien orion://parler, le même que sur le Mac. Écouté après le premier rendu, comme push.ts : le plugin natif et
 * @capacitor/app gardent la demande qui a lancé l'app jusqu'à ce qu'on l'écoute. Ensuite, c'est le code du Mac
 * (apps/desktop/src/main/talk.ts) : la conversation de l'agent, micro ouvert.
 */
import { App } from "@capacitor/app";
import { talkLinkOpened, talkRequested } from "../../desktop/src/main/talk";
import { OrionNative } from "./native";

export function listenForTalk(): void {
  void OrionNative.addListener("talk", ({ agentId, agentName }) => talkRequested({ agentId, agentName }));
  // Un autre lien orion:// ne fait rien.
  void App.addListener("appUrlOpen", ({ url }) => void talkLinkOpened(url));
}
