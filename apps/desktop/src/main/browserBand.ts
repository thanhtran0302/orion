/// <reference types="electron-vite/node" />
/**
 * Le navigateur du Mac, vu hors de la fenêtre d'Orion (ticket #14) : pendant qu'un agent travaille dans le navigateur
 * de l'utilisateur, une bande flottante et une icône dans la barre des menus le montrent, et l'utilisateur peut prendre
 * la main ou tout arrêter sans ouvrir Orion. Quand elles se montrent et ce qu'elles disent : shared/browserBand.ts.
 *
 * - La bande : « Léa utilise Dia · leboncoin.fr » · Prendre la main · Arrêter. Une petite fenêtre sans cadre, en haut au
 *   centre de l'écran où est la fenêtre des agents, au-dessus de tout et sur tous les bureaux. Elle ne prend jamais le
 *   clavier et n'active pas Orion (`focusable: false`, panneau de macOS) : on clique, l'utilisateur reste où il était.
 * - L'icône (image « template » : elle suit le thème de la barre des menus) : tant qu'un agent a utilisé le navigateur
 *   dans les 10 dernières minutes, avec le même menu, plus « Ouvrir la conversation ». Le menu se lit au clavier et
 *   avec VoiceOver, comme toute la barre des menus.
 * - Rendre la main : l'agent apprend qu'il peut continuer (browserControl.ts). Arrêter : comme le bouton Stop de la
 *   réponse, sur tous les appareils.
 * - Tout disparaît quand l'interrupteur est coupé, et à la fermeture de l'app.
 * Seulement sur le Mac : l'app iOS a son propre module, vide (apps/mobile/src/main/browserBand.ts).
 */
import { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, Tray } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bandView, type BandAction, type BandPage, type BandView } from "../shared/browserBand";
import type { BrowserState } from "../shared/types";
import { agentWindowBounds, browserActivity, controlBrowser } from "./browserControl";
// L'icône de la barre des menus (18 × 18 points, en noir sur transparent) : copiée dans out/main au build.
import trayIcon from "./assets/browserTrayTemplate.png?asset";
import trayIcon2x from "./assets/browserTrayTemplate@2x.png?asset";

const WIDTH = 380;
const HEIGHT = 44;
/** L'écart entre la barre des menus et la bande. */
const TOP = 8;

export type BandDeps = {
  /** Arrêter : le bouton Stop de cette conversation. */
  stop: (conversationId: string) => void;
  /** Ouvrir la conversation : Orion passe devant, sur elle. */
  open: (conversationId: string) => void;
};

let deps: BandDeps = { stop: () => {}, open: () => {} };
let started = false;
let state: BrowserState | null = null;
let view: BandView | null = null;
let band: BrowserWindow | null = null;
/** La page de la bande est chargée : elle peut recevoir ce qu'elle affiche. */
let bandReady = false;
let tray: Tray | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

export function startBrowserBand(next: BandDeps): void {
  if (process.platform !== "darwin" || started) return;
  started = true;
  deps = next;
  ipcMain.on("band:act", (event, action: unknown) => {
    if (!band || event.sender !== band.webContents) return;
    if (action === "take" || action === "release" || action === "stop") act(action);
  });
  app.on("before-quit", () => {
    clearTimeout(timer);
    closeBand();
    closeTray();
  });
}

/** L'état du navigateur du Mac a changé (browserControl.ts) : la bande et l'icône suivent. */
export function browserBandChanged(next: BrowserState): void {
  if (!started) return;
  state = next;
  render();
}

/** La bande et l'icône ne doivent jamais gêner le pilotage du navigateur : une erreur ici reste ici. */
function render(): void {
  try {
    update();
  } catch (e) {
    console.error(`Bande du navigateur du Mac : ${(e as Error).message}`);
  }
}

function update(): void {
  clearTimeout(timer);
  if (!state) return;
  const now = Date.now();
  view = bandView(
    {
      enabled: state.access.enabled,
      ...(state.browser ? { browser: state.browser.name } : {}),
      userControl: state.userControl,
      waitingAllow: state.status === "ready" && !state.authorized,
      last: browserActivity(),
    },
    now,
  );
  if (view.band) showBand(view);
  else if (state.access.enabled) band?.hide();
  else closeBand();
  if (view.tray) showTray(view);
  else closeTray();
  // La bande s'en va d'elle-même 15 s après la dernière commande ; l'icône, 10 minutes après.
  if (view.next) timer = setTimeout(render, view.next - now + 50);
}

function act(action: BandAction): void {
  const current = view;
  if (action === "take" || action === "release") {
    controlBrowser(action);
    return;
  }
  // Arrêter : la réponse s'arrête ; si l'utilisateur avait la main, il la rend, sans que l'agent ne reprenne.
  if (state?.userControl) controlBrowser("release", false);
  if (current?.conversationId) deps.stop(current.conversationId);
}

// ---------------------------------------------------------------- La bande

function showBand(next: BandView): void {
  const win = band && !band.isDestroyed() ? band : (band = createBand());
  // Pas encore chargée : elle s'affiche à la fin du chargement, avec le dernier état.
  if (!bandReady) return;
  win.webContents.send("band:view", pageOf(next));
  if (!win.isVisible()) reveal(win);
}

function pageOf(next: BandView): BandPage {
  return { title: next.title, ...(next.site ? { site: next.site } : {}), held: next.held, canStop: next.canStop };
}

/** La bande se pose, puis se montre sans prendre le clavier, si on en veut encore. */
function reveal(win: BrowserWindow): void {
  void place(win).then(() => {
    if (band === win && !win.isDestroyed() && view?.band) win.showInactive();
  });
}

function createBand(): BrowserWindow {
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    // Ne jamais prendre le clavier ni activer Orion ; un clic sur un bouton marche du premier coup.
    focusable: false,
    acceptFirstMouse: true,
    // Panneau de macOS : au-dessus des apps en plein écran, sur tous les bureaux, sans activer l'app.
    type: "panel",
    alwaysOnTop: true,
    skipTaskbar: true,
    title: "Orion · navigateur du Mac",
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/band.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setAlwaysOnTop(true, "floating");
  // Sans changer le type de l'app (sinon le Dock et la fenêtre d'Orion clignotent à chaque fois).
  win.setVisibleOnAllWorkspaces(true, { skipTransformProcessType: true });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  bandReady = false;
  win.webContents.once("did-finish-load", () => {
    if (band !== win) return;
    bandReady = true;
    if (view?.band) {
      win.webContents.send("band:view", pageOf(view));
      reveal(win);
    }
  });
  // La page a planté : une nouvelle bande la prochaine fois.
  win.webContents.on("render-process-gone", () => band === win && closeBand());
  win.on("closed", () => {
    if (band === win) band = null;
  });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/band.html`);
  else void win.loadFile(join(import.meta.dirname, "../renderer/band.html"));
  return win;
}

/** En haut au centre de l'écran où est la fenêtre des agents ; sinon celui de la souris. */
async function place(win: BrowserWindow): Promise<void> {
  const bounds = await agentWindowBounds().catch(() => null);
  const display = bounds ? screen.getDisplayMatching(bounds) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const area = display.workArea;
  if (win.isDestroyed()) return;
  win.setBounds({ x: Math.round(area.x + (area.width - WIDTH) / 2), y: area.y + TOP, width: WIDTH, height: HEIGHT });
}

function closeBand(): void {
  const win = band;
  band = null;
  bandReady = false;
  if (win && !win.isDestroyed()) win.destroy();
}

// ---------------------------------------------------------------- L'icône de la barre des menus

function showTray(next: BandView): void {
  if (!tray) {
    tray = new Tray(icon());
    // Le menu est refait à chaque clic : « il y a 3 min » reste juste.
    tray.on("click", popMenu);
    tray.on("right-click", popMenu);
  }
  tray.setToolTip(`Orion · ${next.status}`);
}

function popMenu(): void {
  if (!tray || !view) return;
  const current = view;
  tray.popUpContextMenu(
    Menu.buildFromTemplate([
      { label: current.status, enabled: false },
      { type: "separator" },
      current.held
        ? { label: "Rendre la main", click: () => act("release") }
        : { label: "Prendre la main", enabled: current.canTake, click: () => act("take") },
      { label: "Arrêter", enabled: current.canStop, click: () => act("stop") },
      { type: "separator" },
      { label: "Ouvrir la conversation", enabled: Boolean(current.conversationId), click: () => current.conversationId && deps.open(current.conversationId) },
    ]),
  );
}

function icon() {
  const image = nativeImage.createEmpty();
  image.addRepresentation({ scaleFactor: 1, buffer: readFileSync(trayIcon) });
  image.addRepresentation({ scaleFactor: 2, buffer: readFileSync(trayIcon2x) });
  image.setTemplateImage(true);
  return image;
}

function closeTray(): void {
  tray?.destroy();
  tray = null;
}
