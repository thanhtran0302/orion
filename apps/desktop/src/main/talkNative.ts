/**
 * « Parler à Orion » sur le Mac, côté système (ticket #46) : le lien orion:// et le raccourci clavier global. Remplacé
 * sur iOS (apps/mobile/src/main/talkNative.ts), où le bouton Action, Siri et le même lien passent par l'app.
 *
 * Le raccourci passe par `globalShortcut` d'Electron : macOS ne demande aucune autorisation pour une combinaison avec
 * Espace, mais ne dit pas quand la touche est relâchée (ce sera pour la dictée du Mac, #23 étape 3).
 */
import { app, globalShortcut } from "electron";
import { TALK_KEYS } from "../shared/talk";
import type { TalkShortcut } from "../shared/types";

/**
 * Les liens orion://, posés avant que l'app soit prête : un lien peut la lancer. L'Orion installé seulement se déclare
 * comme l'app des liens orion:// ; une version de développement les détournerait de lui.
 */
export function listenForLinks(open: (url: string) => void): void {
  app.on("will-finish-launching", () => {
    app.on("open-url", (event, url) => {
      event.preventDefault();
      open(url);
    });
  });
  void app.whenReady().then(() => {
    if (app.isPackaged && !app.isDefaultProtocolClient("orion")) app.setAsDefaultProtocolClient("orion");
  });
  app.on("will-quit", () => globalShortcut.unregisterAll());
}

let registered: string | null = null;
let taken = false;

/** Le raccourci choisi dans les Réglages, ou aucun. Une autre app qui l'a déjà : il reste libre, et les Réglages le disent. */
export function setShortcut(shortcut: TalkShortcut | undefined, press: () => void): void {
  if (registered) globalShortcut.unregister(registered);
  registered = null;
  taken = false;
  if (!shortcut?.enabled) return;
  const { accelerator } = TALK_KEYS[shortcut.key];
  try {
    if (globalShortcut.register(accelerator, press)) registered = accelerator;
    else taken = true;
  } catch (e) {
    taken = true;
    console.error(`Raccourci « Parler à Orion » : ${(e as Error).message}`);
  }
}

export function shortcutTaken(): boolean {
  return taken;
}

/** iOS seulement : Siri et Raccourcis proposent les prénoms des agents. Rien de tel sur le Mac. */
export function setTargets(_agents: { id: string; name: string }[]): void {}
