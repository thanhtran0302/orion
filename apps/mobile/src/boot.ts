/**
 * Démarrage de l'app iOS.
 *
 * 1. Le plugin natif rend d'un coup les fichiers de userData et la clé du Trousseau (lus ensuite de façon synchrone).
 * 2. Le processus principal du Mac démarre (apps/desktop/src/main/index.ts) : il enregistre ses gestionnaires IPC,
 *    charge agents et conversations, vérifie le serveur et reprend les tâches restées en cours.
 * 3. Le preload expose `window.orion`, puis l'interface du Mac se monte.
 * Ensuite, la vie de l'app iOS (premier plan, clavier, liens) est traduite en ce qu'attend le code du Mac.
 */
import "./polyfills";
import { Buffer } from "buffer";
import { App } from "@capacitor/app";
import { Keyboard } from "@capacitor/keyboard";
import type { BarItem } from "../../desktop/src/renderer/src/lib/nativeBar";
import { OrionNative, boot } from "./native";
import { installFetch } from "./fetch";
import { flushFiles, initFiles } from "./shims/fs";
import { BrowserWindow, emitBeforeQuit, markReady, setAppActive, shell } from "./shims/electron";

// Ce que le code écrit pour Node trouve en global.
Object.assign(globalThis, { Buffer, process: { env: {}, platform: "ios", versions: {}, loadEnvFile: () => {} } });

// Comme le terminal d'Electron pour le processus principal : les erreurs non rattrapées vont dans la console (Xcode).
window.addEventListener("error", (e) => console.error(`Erreur : ${e.error?.stack ?? e.message}`));
window.addEventListener("unhandledrejection", (e) => console.error(`Erreur : ${(e.reason as Error)?.stack ?? String(e.reason)}`));

async function start(): Promise<void> {
  const info = await boot();
  initFiles(info.files);
  const html = document.documentElement;
  html.dataset.platform = "ios";
  html.dataset.device = info.device;
  if (info.glass) html.dataset.glass = "1";
  installFetch();
  listenToSystem();
  markReady();

  await import("../../desktop/src/main/index");
  await import("../../desktop/src/preload/index");
  await import("../../desktop/src/renderer/src/main");
  // Sur le Mac, la taille du texte est rappelée à chaque chargement de la page.
  BrowserWindow.main?.webContents.emit("did-finish-load");
  // Notifications du serveur : après le premier rendu, pour qu'un toucher qui a ouvert l'app trouve l'interface prête.
  const { listenForPush } = await import("./push");
  setTimeout(listenForPush, 500);
  // « Parler à Orion » (bouton Action, Siri, lien orion://) : pareil, la demande qui a lancé l'app attend qu'on l'écoute.
  const { listenForTalk } = await import("./talk");
  setTimeout(listenForTalk, 500);
}

function listenToSystem(): void {
  void App.addListener("appStateChange", ({ isActive }) => {
    setAppActive(isActive);
    // Arrière-plan : iOS peut fermer l'app sans prévenir. Tout ce qui attend part sur le disque.
    if (!isActive) {
      emitBeforeQuit();
      void flushFiles();
    }
  });

  const html = document.documentElement;
  void Keyboard.addListener("keyboardWillShow", () => html.classList.add("keyboard-open"));
  void Keyboard.addListener("keyboardWillHide", () => html.classList.remove("keyboard-open"));

  // Clavier ouvert : glisser le doigt vers le bas (dans la conversation, une liste…) le fait descendre, comme dans
  // Messages. Le texte en cours reste dans le champ. Un glissement qui part du champ lui-même ne compte pas.
  let touchY: number | null = null;
  document.addEventListener(
    "touchstart",
    (e) => {
      const inField = (e.target as Element | null)?.closest?.("input, textarea, [contenteditable='true']");
      touchY = html.classList.contains("keyboard-open") && !inField ? e.touches[0].clientY : null;
    },
    { passive: true },
  );
  document.addEventListener(
    "touchmove",
    (e) => {
      if (touchY === null || e.touches[0].clientY - touchY < 12) return;
      touchY = null;
      (document.activeElement as HTMLElement | null)?.blur();
    },
    { passive: true },
  );

  // Les gestes de l'interface (appui long, glisser pour répondre) demandent une petite vibration (lib/gestures.ts).
  document.addEventListener("orion:haptic", (e) => {
    const style = (e as CustomEvent<"light" | "medium" | "selection">).detail;
    void OrionNative.haptic({ style }).catch(() => {});
  });

  // La barre native en Liquid Glass (lib/nativeBar.ts) : l'interface décrit ses boutons, le natif renvoie les touchers.
  document.addEventListener("orion:bar", (e) => {
    const items = (e as CustomEvent<BarItem[] | null>).detail;
    void OrionNative.setBar({ items }).catch(() => {});
  });
  void OrionNative.addListener("barAction", ({ id }) => document.dispatchEvent(new CustomEvent("orion:bar-action", { detail: id })));

  // Comme sur le Mac (setWindowOpenHandler, will-navigate) : les pages web s'ouvrent à part, jamais dans l'app.
  window.open = ((url?: string | URL) => {
    const href = url === undefined ? "" : String(url);
    if (/^(https?:\/\/|tel:|mailto:|sms:)/i.test(href)) void shell.openExternal(href).catch(() => {});
    return null;
  }) as typeof window.open;
  document.addEventListener(
    "click",
    (e) => {
      const link = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.getAttribute("href")?.startsWith("#")) return;
      e.preventDefault();
      // Comme `window.open` ci-dessus : un lien mailto:, tel: ou sms: ouvre Mail, Téléphone ou Messages.
      if (/^(https?:\/\/|tel:|mailto:|sms:)/i.test(link.href)) void shell.openExternal(link.href).catch(() => {});
    },
    true,
  );
}

void start().catch((e: Error) => {
  console.error("Démarrage :", e);
  document.body.textContent = `Orion n'a pas pu démarrer : ${e.message}`;
});
