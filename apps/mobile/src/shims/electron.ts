/**
 * `electron`, pour faire tourner le processus principal et le preload du Mac dans la webview d'iOS.
 *
 * - IPC : `ipcRenderer.invoke` appelle le gestionnaire de `ipcMain.handle`, et `webContents.send` les écouteurs de
 *   `ipcRenderer.on`. Les données sont copiées (structuredClone), comme entre deux processus : l'interface ne partage
 *   jamais un objet que le processus principal modifie ensuite (les messages en cours de réponse, par exemple).
 * - La fenêtre : une seule, la webview. Elle a le « focus » quand l'app est au premier plan et que le navigateur intégré
 *   est fermé ; l'événement `focus` part à chaque retour (connexions à vérifier, badge à effacer).
 * - safeStorage : AES-256-GCM, avec une clé gardée dans le Trousseau d'iOS (comme safeStorage sur macOS).
 * - Notification : notifications locales d'iOS ; le Dock devient le badge de l'icône.
 * - powerMonitor : iOS ne dit pas depuis quand l'iPhone n'a pas été touché ; app au premier plan = quelqu'un devant.
 */
import { Browser } from "@capacitor/browser";
import { LocalNotifications } from "@capacitor/local-notifications";
import { gcm } from "@noble/ciphers/aes.js";
import { Buffer } from "buffer";
import { bootInfo, OrionNative } from "../native";
import { EXPORT_DIR } from "./fs-promises";
import { USER_DATA } from "./fs";

type Listener = (...args: any[]) => void;

class Emitter {
  private listeners = new Map<string, Listener[]>();

  on(event: string, listener: Listener): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  once(event: string, listener: Listener): this {
    const wrapped: Listener = (...args) => {
      this.removeListener(event, wrapped);
      listener(...args);
    };
    return this.on(event, wrapped);
  }

  removeListener(event: string, listener: Listener): this {
    this.listeners.set(event, (this.listeners.get(event) ?? []).filter((l) => l !== listener));
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
}

// ---------------------------------------------------------------- app

let readyResolve: () => void = () => {};
const ready = new Promise<void>((resolve) => (readyResolve = resolve));
const appEvents = new Emitter();

/** Le démarrage (src/boot.ts) a tout chargé : `app.whenReady()` peut se résoudre. */
export function markReady(): void {
  readyResolve();
}

/** L'app passe en arrière-plan : comme avant de quitter sur le Mac, tout ce qui attend est écrit. */
export function emitBeforeQuit(): void {
  appEvents.emit("before-quit");
}

export const app = {
  isPackaged: true,
  setName: (_name: string) => {},
  getName: () => "Orion",
  getVersion: () => bootInfo().version,
  getPath: (_name: string) => USER_DATA,
  getAppPath: () => "/",
  whenReady: () => ready,
  on: (event: string, listener: Listener) => appEvents.on(event, listener),
  focus: (_options?: { steal?: boolean }) => void closeBrowser(),
  quit: () => {},
  /** Le navigateur par défaut : jamais demandé sur iOS (main/browserControl.ts y est remplacé, vite.config.ts). */
  getApplicationInfoForProtocol: (_url: string): Promise<{ name: string; path: string }> => Promise.reject(new Error("Pas de navigateur à piloter sur iOS.")),
  /** Les liens orion:// : déclarés dans Info.plist, jamais demandés sur iOS (main/talkNative.ts y est remplacé). */
  isDefaultProtocolClient: (_protocol: string) => true,
  setAsDefaultProtocolClient: (_protocol: string) => true,
  dock: {
    setBadge: (text: string) => void OrionNative.setBadge({ count: Number(text) || 0 }).catch(() => {}),
    bounce: (_type?: string) => 0,
    setIcon: (_path: string) => {},
    hide: () => {},
  },
};

/** Le raccourci global du Mac (« Parler à Orion ») : pas de clavier à surveiller sur iOS (main/talkNative.ts y est remplacé). */
export const globalShortcut = {
  register: (_accelerator: string, _callback: () => void) => false,
  unregister: (_accelerator: string) => {},
  unregisterAll: () => {},
};

// ---------------------------------------------------------------- Fenêtre et premier plan

let active = true;
let browserOpen = false;
let focused = true;

/** Un seul `focus` par retour au premier plan, comme une fenêtre du Mac. */
function updateFocus(): void {
  const next = active && !browserOpen;
  if (next === focused) return;
  focused = next;
  if (next) BrowserWindow.main?.emit("focus");
  else BrowserWindow.main?.emit("blur");
}

export function setAppActive(value: boolean): void {
  active = value;
  updateFocus();
}

void Browser.addListener("browserFinished", () => {
  browserOpen = false;
  updateFocus();
});

/** Ramène Orion au premier plan : ferme le navigateur intégré (retour d'une autorisation, clic sur une notification). */
async function closeBrowser(): Promise<void> {
  if (!browserOpen) return;
  browserOpen = false;
  await Browser.close().catch(() => {});
  updateFocus();
}

class WebContents extends Emitter {
  send(channel: string, payload: unknown): void {
    ipcRenderer.deliver(channel, payload);
  }
  /** Taille du texte : le zoom CSS de la page, qui la remet en page comme le zoom d'Electron (pageZoom d'iOS, non). */
  setZoomFactor(factor: number): void {
    document.documentElement.style.zoom = factor === 1 ? "" : String(factor);
  }
  setWindowOpenHandler(_handler: (details: { url: string }) => { action: "allow" | "deny" }): void {}
  getURL(): string {
    return location.href;
  }
}

export class BrowserWindow extends Emitter {
  static main: BrowserWindow | null = null;
  readonly webContents = new WebContents();

  static getAllWindows(): BrowserWindow[] {
    return BrowserWindow.main ? [BrowserWindow.main] : [];
  }

  constructor(_options?: unknown) {
    super();
    BrowserWindow.main = this;
    // L'interface est déjà chargée par src/boot.ts : la fenêtre est prête tout de suite.
    queueMicrotask(() => this.emit("ready-to-show"));
  }

  loadURL(_url: string): Promise<void> {
    return Promise.resolve();
  }
  loadFile(_path: string): Promise<void> {
    return Promise.resolve();
  }
  show(): void {
    void closeBrowser();
  }
  restore(): void {}
  focus(): void {
    void closeBrowser();
  }
  isMinimized(): boolean {
    return false;
  }
  isFocused(): boolean {
    return focused;
  }

  // La bande du navigateur du Mac (main/browserBand.ts) : remplacée sur iOS (vite.config.ts), rien de tout ça ne sert ici.
  isDestroyed(): boolean {
    return false;
  }
  isVisible(): boolean {
    return true;
  }
  showInactive(): void {}
  hide(): void {}
  destroy(): void {}
  setBounds(_bounds: { x: number; y: number; width: number; height: number }): void {}
  setAlwaysOnTop(_flag: boolean, _level?: string): void {}
  setVisibleOnAllWorkspaces(_visible: boolean, _options?: { skipTransformProcessType?: boolean }): void {}
}

// ---------------------------------------------------------------- IPC

export type IpcRendererEvent = { sender: unknown };
type Handler = (event: { sender: unknown }, ...args: any[]) => unknown;
const handlers = new Map<string, Handler>();

export const ipcMain = {
  handle(channel: string, handler: Handler): void {
    handlers.set(channel, handler);
  },
  /** Les boutons de la bande du navigateur du Mac (main/browserBand.ts, remplacé sur iOS) : jamais ici. */
  on(_channel: string, _listener: (event: { sender: unknown }, ...args: any[]) => void): void {},
};

const rendererEvents = new Emitter();

export const ipcRenderer = {
  async invoke(channel: string, ...args: unknown[]): Promise<any> {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler registered for '${channel}'`);
    try {
      return structuredClone(await handler({ sender: null }, ...structuredClone(args)));
    } catch (e) {
      // Même message que l'IPC d'Electron : l'interface en retire le préfixe (ipcError).
      throw new Error(`Error invoking remote method '${channel}': ${e instanceof Error ? `Error: ${e.message}` : String(e)}`);
    }
  },
  on(channel: string, listener: Listener): void {
    rendererEvents.on(channel, listener);
  },
  removeListener(channel: string, listener: Listener): void {
    rendererEvents.removeListener(channel, listener);
  },
  deliver(channel: string, payload: unknown): void {
    const copy = structuredClone(payload);
    queueMicrotask(() => rendererEvents.emit(channel, { sender: null }, copy));
  },
};

/** Le preload passe le fichier lui-même sur iOS (`toUpload`) : aucun chemin à donner. */
export const webUtils = {
  getPathForFile: (_file: File): string => "",
};

export const contextBridge = {
  exposeInMainWorld(key: string, api: unknown): void {
    (window as unknown as Record<string, unknown>)[key] = api;
  },
};

// ---------------------------------------------------------------- Presse-papiers, thème, liens

/** Une entrée du presse-papiers, comme `ClipboardItem` d'Electron : ses formes (`text/plain`, `text/html`…), gardées telles quelles. */
export class ClipboardItem {
  readonly entries: Record<string, string | Blob | Promise<string | Blob>>;
  readonly types: string[];
  constructor(entries: Record<string, string | Blob | Promise<string | Blob>>) {
    this.entries = entries;
    this.types = Object.keys(entries);
  }
}

const asText = async (value: string | Blob | Promise<string | Blob> | undefined) => {
  const v = await value;
  return v === undefined ? undefined : typeof v === "string" ? v : await v.text();
};

/**
 * Le presse-papiers d'iOS, par le plugin natif. Avec du HTML (« Copier » une réponse, ticket 47), OrionNative.swift en
 * fait aussi du RTF, et Mail, Notes ou Gmail gardent la mise en forme. Une app d'avant cette version ignore `html` et
 * copie le texte, déjà propre.
 */
export const clipboard = {
  writeText: (text: string) => OrionNative.copy({ text }).catch(() => {}),
  write: async (items: ClipboardItem[]) => {
    const entries = items[0]?.entries ?? {};
    const text = (await asText(entries["text/plain"])) ?? "";
    const html = await asText(entries["text/html"]);
    await OrionNative.copy({ text, ...(html ? { html } : {}) });
  },
};

let themeSource: "system" | "light" | "dark" = "system";

export const nativeTheme = {
  get themeSource() {
    return themeSource;
  },
  set themeSource(theme: "system" | "light" | "dark") {
    themeSource = theme;
    void OrionNative.setTheme({ theme }).catch(() => {});
  },
  get shouldUseDarkColors() {
    return matchMedia("(prefers-color-scheme: dark)").matches;
  },
};

/** Les réglages de notifications du Mac (notify.ts) deviennent ceux d'Orion dans l'app Réglages. */
const SYSTEM_SETTINGS = /^x-apple\.systempreferences:/;

export const shell = {
  /** Jamais appelé sur iOS : les fichiers téléchargés partent dans la feuille de partage (src/main/downloads.ts). */
  showItemInFolder(_path: string): void {},
  /** Pages web dans le navigateur intégré, par-dessus Orion (qui reste au premier plan) ; le reste par iOS. */
  async openExternal(url: string): Promise<void> {
    if (SYSTEM_SETTINGS.test(url)) return OrionNative.openSettings({ notifications: true });
    if (!/^https?:\/\//i.test(url)) return OrionNative.open({ url });
    if (browserOpen) await Browser.close().catch(() => {});
    browserOpen = true;
    updateFocus();
    try {
      await Browser.open({ url, presentationStyle: "fullscreen" });
    } catch (e) {
      browserOpen = false;
      updateFocus();
      throw e;
    }
  },
};

// ---------------------------------------------------------------- safeStorage

const VERSION = 1;

function key(): Uint8Array {
  return Buffer.from(bootInfo().key, "base64");
}

export const powerMonitor = {
  getSystemIdleTime: (): number => 0,
};

export const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString(text: string): Buffer {
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = gcm(key(), nonce).encrypt(new TextEncoder().encode(text));
    return Buffer.concat([Buffer.from([VERSION]), Buffer.from(nonce), Buffer.from(sealed)]);
  },
  decryptString(data: Uint8Array): string {
    if (data[0] !== VERSION || data.length < 13 + 16) throw new Error("Données chiffrées illisibles.");
    const plain = gcm(key(), data.subarray(1, 13)).decrypt(data.subarray(13));
    return new TextDecoder().decode(plain);
  },
};

// ---------------------------------------------------------------- Notification

/** `id`, `silent` et les boutons (`actions`, ceux d'un rappel sur le Mac) ne servent pas ici : iOS a les siens (OrionNotifications.swift). */
export type NotificationConstructorOptions = { title?: string; body?: string; id?: string; silent?: boolean; actions?: { type: "button" | "selection"; text?: string }[] };

const shown = new Map<number, Notification>();
let nextId = Math.floor(Date.now() / 1000) % 1_000_000_000;
let tapListening = false;

function listenForTaps(): void {
  if (tapListening) return;
  tapListening = true;
  void LocalNotifications.addListener("localNotificationActionPerformed", ({ notification }) => {
    const n = shown.get(notification.id);
    shown.delete(notification.id);
    n?.emit("click");
  });
}

export class Notification extends Emitter {
  static isSupported(): boolean {
    return true;
  }

  constructor(private readonly options: NotificationConstructorOptions) {
    super();
    listenForTaps();
  }

  /** Demande l'autorisation la première fois. Refusée : `failed`, comme une notification bloquée par macOS. */
  show(): void {
    void (async () => {
      try {
        let permission = (await LocalNotifications.checkPermissions()).display;
        if (permission === "prompt" || permission === "prompt-with-rationale") permission = (await LocalNotifications.requestPermissions()).display;
        if (permission !== "granted") {
          this.emit("failed", null, "Notifications désactivées pour Orion dans les Réglages d'iOS.");
          return;
        }
        const id = nextId++;
        shown.set(id, this);
        await LocalNotifications.schedule({ notifications: [{ id, title: this.options.title ?? "Orion", body: this.options.body ?? "" }] });
        this.emit("show");
      } catch (e) {
        this.emit("failed", null, (e as Error).message);
      }
    })();
  }
}

// ---------------------------------------------------------------- nativeImage

/**
 * Seuls attachments.ts et browserBand.ts du Mac s'en servent, et ils sont remplacés sur iOS (src/main/attachments.ts,
 * src/main/browserBand.ts).
 */
export const nativeImage = {
  createFromBuffer(_data: Uint8Array): Electron.NativeImage {
    throw new Error("nativeImage n'existe pas sur iOS.");
  },
  createEmpty(): Electron.NativeImage {
    throw new Error("nativeImage n'existe pas sur iOS.");
  },
};

// ---------------------------------------------------------------- Barre des menus et écrans

/*
 * L'icône de la barre des menus et la place de la bande du navigateur du Mac (main/browserBand.ts) : remplacée sur iOS
 * (src/main/browserBand.ts, vite.config.ts), elle n'y sert jamais. Déclarés pour que le code du Mac se vérifie ici.
 */
type MenuItem = { label?: string; type?: "separator"; enabled?: boolean; click?: () => void };
type Rectangle = { x: number; y: number; width: number; height: number };

export class Menu {
  static buildFromTemplate(_template: MenuItem[]): Menu {
    return new Menu();
  }
}

export class Tray extends Emitter {
  constructor(_image: Electron.NativeImage) {
    super();
    throw new Error("Pas de barre des menus sur iOS.");
  }
  setToolTip(_text: string): void {}
  popUpContextMenu(_menu?: Menu): void {}
  destroy(): void {}
}

const wholeScreen = () => ({ workArea: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight } as Rectangle });

export const screen = {
  getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  getDisplayNearestPoint: (_point: { x: number; y: number }) => wholeScreen(),
  getDisplayMatching: (_rect: Rectangle) => wholeScreen(),
};

// ---------------------------------------------------------------- dialog (export de la consommation)

export const dialog = {
  /** Pas de choix d'emplacement sur iOS : le fichier part dans la feuille de partage (fs-promises.ts). */
  async showSaveDialog(...args: unknown[]): Promise<{ canceled: boolean; filePath?: string }> {
    const options = (args.length > 1 ? args[1] : args[0]) as { defaultPath?: string } | undefined;
    const name = (options?.defaultPath ?? "export.csv").split("/").pop();
    return { canceled: false, filePath: `${EXPORT_DIR}/${name}` };
  },
  /** Choisir un dossier : jamais sur iOS (main/deviceNative.ts y est remplacé, Fichiers s'en charge) ; on annule. */
  async showOpenDialog(..._args: unknown[]): Promise<{ canceled: boolean; filePaths: string[] }> {
    return { canceled: true, filePaths: [] };
  },
  /** Une question de macOS : jamais posée sur iOS (main/browserControl.ts y est remplacé) ; on répond « non ». */
  async showMessageBox(...args: unknown[]): Promise<{ response: number }> {
    const options = (args.length > 1 ? args[1] : args[0]) as { cancelId?: number } | undefined;
    return { response: options?.cancelId ?? 0 };
  },
};
