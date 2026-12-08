/**
 * Le navigateur habituel de l'utilisateur, piloté pour ses agents (ticket #14, browserControl.ts) : Dia, Chrome 144 et
 * plus, ou un autre navigateur de la famille de Chrome, quand l'utilisateur y a coché « Allow remote debugging for this
 * browser instance » (chrome://inspect/#remote-debugging). Le navigateur ouvre alors un port sur 127.0.0.1 et l'écrit
 * dans `DevToolsActivePort`, dans son dossier de données ; Orion s'y connecte en CDP, avec le WebSocket de Node, et le
 * navigateur peut demander « Autoriser » à l'utilisateur.
 *
 * - Une fenêtre à part pour les agents (`Target.createTarget` avec `newWindow`) : ils n'agissent que dans ses onglets,
 *   et les autres ne sont jamais lus.
 * - Les actions sont celles que Hermes confie à un contrôleur (browser_navigate, browser_snapshot, browser_click…), et
 *   rendent ce que rendent ses propres outils : `{ success, url, title, snapshot }`, `{ success, clicked }`… L'instantané
 *   vient de l'arbre d'accessibilité ; les éléments utiles y ont une référence (`[ref=e5]`, `@e5` pour browser_click).
 * - Les gardes, quoi que demande le serveur : seulement http et https ; jamais une adresse de la machine ou du réseau de
 *   la maison (vérifiée après résolution DNS, pour la page et pour chacune de ses requêtes) ; jamais de saisie dans un
 *   champ de mot de passe, de code à usage unique ou de carte ; aucun code du serveur exécuté dans la page.
 * Pas d'Electron ici : le module se teste avec Node (test/macBrowser.test.ts).
 */
import { lookup } from "node:dns/promises";
import { existsSync, readFileSync } from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

/** Un lien de connexion que le Mac peut ouvrir dans la page des agents : en https, sans identifiants, sur ce domaine. */
export function linkOnSite(url: string, domain: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return u.protocol === "https:" && !u.username && !u.password && (host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

/** Les navigateurs qui se pilotent ainsi : leur identifiant d'app, leur nom, leur dossier de données. */
export const BROWSERS = [
  { id: "company.thebrowser.dia", name: "Dia", dir: "Dia/User Data" },
  { id: "com.google.Chrome", name: "Chrome", dir: "Google/Chrome" },
  { id: "com.microsoft.edgemac", name: "Edge", dir: "Microsoft Edge" },
  { id: "com.brave.Browser", name: "Brave", dir: "BraveSoftware/Brave-Browser" },
  { id: "company.thebrowser.Browser", name: "Arc", dir: "Arc/User Data" },
] as const;

export type KnownBrowser = { id: string; name: string; dataDir: string };
/** `not_enabled` : la case de chrome://inspect n'est pas cochée ; `closed` : le navigateur est fermé. */
export type BrowserStatus = "ready" | "not_enabled" | "closed" | "missing";
export type Reply = { ok: true; result: Record<string, unknown> } | { ok: false; code: string; error?: string };

const SUPPORT = join(homedir(), "Library", "Application Support");
/** Le navigateur peut attendre que l'utilisateur clique sur « Autoriser ». */
const CONNECT_MS = 25_000;
const CALL_MS = 20_000;
const LOAD_MS = 15_000;
const SNAPSHOT_MAX = 15_000;
const SCROLL_PX = 500;

/**
 * Le navigateur des agents : celui par défaut s'il se pilote ; sinon le premier de la liste qui a déjà autorisé le
 * pilotage ; sinon le premier installé. `unsupportedDefault` : le nom d'un navigateur par défaut qui ne se pilote pas.
 */
export function chooseBrowser(defaultId: string | undefined, defaultName?: string): { browser: KnownBrowser | null; unsupportedDefault?: string } {
  // Pour les essais : un navigateur lancé à part (`--user-data-dir`, `--remote-debugging-port`), jamais celui de tous les jours.
  if (process.env.ORION_BROWSER_DIR) return { browser: { id: "dev", name: process.env.ORION_BROWSER_NAME || "Chrome", dataDir: process.env.ORION_BROWSER_DIR } };
  const known = BROWSERS.map((b) => ({ id: b.id, name: b.name, dataDir: join(SUPPORT, b.dir) }));
  const preferred = known.find((b) => b.id === defaultId);
  if (preferred) return { browser: preferred };
  const unsupportedDefault = defaultId ? defaultName || defaultId : undefined;
  const allowed = known.find((b) => existsSync(join(b.dataDir, "DevToolsActivePort")));
  const installed = known.find((b) => existsSync(b.dataDir));
  return { browser: allowed ?? installed ?? null, ...(unsupportedDefault ? { unsupportedDefault } : {}) };
}

/** Le port et le chemin du pilotage, écrits par le navigateur quand la case est cochée. */
export function activePort(browser: KnownBrowser): { port: number; path: string } | null {
  try {
    const [port, path] = readFileSync(join(browser.dataDir, "DevToolsActivePort"), "utf8").trim().split("\n");
    const n = Number(port);
    return Number.isInteger(n) && n > 0 && n < 65536 && /^\/devtools\/browser\/[\w-]+$/.test(path ?? "") ? { port: n, path } : null;
  } catch {
    return null;
  }
}

/**
 * La case de chrome://inspect, telle que le navigateur la garde (`devtools.remote_debugging.user-enabled` dans son
 * `Local State`) : elle survit à un redémarrage. Undefined si le navigateur ne le dit pas.
 */
export function remoteDebuggingEnabled(browser: KnownBrowser): boolean | undefined {
  try {
    const state = JSON.parse(readFileSync(join(browser.dataDir, "Local State"), "utf8")) as { devtools?: { remote_debugging?: Record<string, unknown> } };
    const value = state.devtools?.remote_debugging?.["user-enabled"];
    return typeof value === "boolean" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Où en est le navigateur, sans s'y connecter (donc sans lui faire demander « Autoriser »). */
export async function browserStatus(browser: KnownBrowser | null): Promise<BrowserStatus> {
  if (!browser) return "missing";
  // `DevToolsActivePort` reste après la case décochée : le réglage du navigateur fait foi.
  if (remoteDebuggingEnabled(browser) === false) return "not_enabled";
  const target = activePort(browser);
  if (!target) return "not_enabled";
  return (await listening(target.port)) ? "ready" : "closed";
}

async function listening(port: number): Promise<boolean> {
  const { createConnection } = await import("node:net");
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

// ---------------------------------------------------------------- Les gardes

/** Une adresse IP de la machine, du réseau de la maison ou réservée. */
export function privateAddress(ip: string): boolean {
  const v4 = embeddedV4(ip) ?? ip;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  return v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith("ff");
}

/**
 * L'adresse IPv4 cachée dans une IPv6 (`::ffff:127.0.0.1`, que `URL` réécrit `::ffff:7f00:1`, NAT64 `64:ff9b::…`,
 * l'ancienne forme `::7f00:1`) : c'est elle que la connexion vise.
 */
function embeddedV4(ip: string): string | undefined {
  const lower = ip.toLowerCase();
  const prefix = /^(?:::ffff:(?:0:)?|64:ff9b::|::)/.exec(lower)?.[0];
  if (!prefix) return undefined;
  const rest = lower.slice(prefix.length);
  if (isIP(rest) === 4) return rest;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
  if (!hex) return undefined;
  const high = parseInt(hex[1], 16);
  const low = parseInt(hex[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

const verdicts = new Map<string, { blocked: boolean; at: number }>();

/** Une adresse que l'agent peut ouvrir : http ou https, vers Internet. Null si oui, sinon pourquoi. */
export async function refusedUrl(raw: string, resolve: (host: string) => Promise<string[]> = resolveHost): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Adresse illisible.";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return `Seules les adresses http et https sont permises (pas ${url.protocol}).`;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home.arpa")) return "Adresse du réseau de la maison.";
  if (isIP(host)) return privateAddress(host) ? "Adresse du réseau de la maison." : null;
  const cached = verdicts.get(host);
  if (cached && Date.now() - cached.at < 60_000) return cached.blocked ? "Adresse du réseau de la maison." : null;
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    // Un nom qui ne se résout pas : le navigateur échouera de lui-même.
    return null;
  }
  const blocked = addresses.some(privateAddress);
  verdicts.set(host, { blocked, at: Date.now() });
  return blocked ? "Adresse du réseau de la maison." : null;
}

async function resolveHost(host: string): Promise<string[]> {
  return (await lookup(host, { all: true })).map((a) => a.address);
}

/** Un champ où l'utilisateur tape lui-même : mot de passe, code reçu, carte. */
export function secretField(attributes: Record<string, string>): boolean {
  const type = (attributes.type ?? "").toLowerCase();
  const autocomplete = (attributes.autocomplete ?? "").toLowerCase().split(/\s+/);
  return type === "password" || autocomplete.some((a) => a === "current-password" || a === "new-password" || a === "one-time-code" || a.startsWith("cc-"));
}

// ---------------------------------------------------------------- CDP

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
type Listener = (params: any, sessionId?: string) => void;

/** Une connexion CDP au navigateur entier, avec les sessions des onglets (`flatten`). */
export class Cdp {
  private ws: WebSocket;
  private next = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Map<string, Set<Listener>>();
  closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (event) => this.receive(String(event.data)));
    ws.addEventListener("close", () => {
      this.closed = true;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error("Le navigateur a fermé la connexion."));
      }
      this.pending.clear();
      this.emit("closed", {});
    });
  }

  /** Se connecte ; le navigateur peut attendre que l'utilisateur clique sur « Autoriser ». Null s'il ne le fait pas. */
  static connect(port: number, path: string, timeoutMs = CONNECT_MS): Promise<Cdp | null> {
    return new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
      const timer = setTimeout(() => {
        ws.close();
        resolve(null);
      }, timeoutMs);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve(new Cdp(ws));
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        resolve(null);
      });
    });
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = CALL_MS): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Le navigateur a fermé la connexion."));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Le navigateur n'a pas répondu (${method}).`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(method: string, listener: Listener): () => void {
    let set = this.listeners.get(method);
    if (!set) this.listeners.set(method, (set = new Set()));
    set.add(listener);
    return () => set!.delete(listener);
  }

  /** Le prochain événement `method` de cette session, ou null après `timeoutMs`. */
  once(method: string, sessionId: string | undefined, timeoutMs: number): Promise<any> {
    return new Promise((resolve) => {
      const off = this.on(method, (params, from) => {
        if (sessionId && from !== sessionId) return;
        off();
        clearTimeout(timer);
        resolve(params);
      });
      const timer = setTimeout(() => {
        off();
        resolve(null);
      }, timeoutMs);
    });
  }

  close(): void {
    this.ws.close();
  }

  private receive(text: string): void {
    let message: { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: unknown; sessionId?: string };
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const p = this.pending.get(message.id);
      if (!p) return;
      this.pending.delete(message.id);
      clearTimeout(p.timer);
      if (message.error) p.reject(new Error(message.error.message ?? "Erreur du navigateur."));
      else p.resolve(message.result ?? {});
      return;
    }
    if (message.method) this.emit(message.method, message.params, message.sessionId);
  }

  private emit(method: string, params: unknown, sessionId?: string): void {
    for (const listener of this.listeners.get(method) ?? []) listener(params, sessionId);
  }
}

// ---------------------------------------------------------------- L'instantané

type AxNode = {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  value?: { value?: unknown };
  properties?: { name: string; value?: { value?: unknown } }[];
  childIds?: string[];
  parentId?: string;
  backendDOMNodeId?: number;
};

/** Les rôles qui reçoivent une référence : ce sur quoi on clique ou tape. */
const INTERACTIVE = new Set(["button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider", "spinbutton", "option", "treeitem"]);
/** Les rôles qui ne disent rien par eux-mêmes. */
const SILENT = new Set(["none", "generic", "InlineTextBox", "LineBreak", "RootWebArea", "WebArea", "presentation", "ignored"]);

/**
 * L'arbre d'accessibilité en lignes, comme les instantanés de Hermes : `- button "Envoyer" [ref=e5]`. En compact, les
 * éléments utiles et les titres, à plat ; en entier, tout le texte, indenté. `refs` : chaque référence et son nœud.
 */
export function renderSnapshot(nodes: AxNode[], full: boolean, hidden: ReadonlySet<number> = new Set()): { text: string; refs: Map<string, number> } {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = nodes.find((n) => !n.parentId) ?? nodes[0];
  const refs = new Map<string, number>();
  const lines: string[] = [];
  const walk = (node: AxNode | undefined, depth: number): void => {
    if (!node) return;
    const role = node.role?.value ?? "";
    const name = clean(node.name?.value);
    const interactive = INTERACTIVE.has(role) && node.backendDOMNodeId !== undefined;
    const visible = !node.ignored && !SILENT.has(role);
    const text = full && visible && role === "StaticText" && name !== "";
    const shown = visible && role !== "StaticText" && (interactive || role === "heading" || (full && (name !== "" || role === "img")));
    if (shown || text) {
      const parts = [`${"  ".repeat(full ? depth : 0)}- ${text ? "text" : role}${name ? ` "${name}"` : ""}`];
      if (interactive) {
        const ref = `e${refs.size + 1}`;
        refs.set(ref, node.backendDOMNodeId!);
        parts.push(`[ref=${ref}]`);
      }
      for (const p of node.properties ?? []) {
        if (p.name === "level" && role === "heading") parts.push(`[level=${p.value?.value}]`);
        if (["checked", "disabled", "expanded", "selected", "required"].includes(p.name) && p.value?.value === true) parts.push(`[${p.name}]`);
      }
      const value = node.value?.value;
      if (interactive && typeof value === "string" && value && /textbox|searchbox|combobox|spinbutton/.test(role)) {
        // Un code de connexion tapé par le Mac (fillCode) ne revient jamais à l'agent par la page.
        parts.push(`[value="${hidden.has(node.backendDOMNodeId!) ? "••••••" : clean(value)}"]`);
      }
      lines.push(parts.join(" "));
    }
    // Le texte d'un lien ou d'un bouton est déjà son nom ; une liste déroulante garde ses options.
    if (interactive && role !== "combobox") return;
    for (const child of node.childIds ?? []) walk(byId.get(child), shown || text ? depth + 1 : depth);
  };
  walk(root, 0);
  let text = lines.join("\n");
  if (text.length > SNAPSHOT_MAX) text = `${text.slice(0, text.lastIndexOf("\n", SNAPSHOT_MAX))}\n[… instantané coupé : utilise browser_scroll, ou browser_snapshot avec full=false]`;
  return { text: text || "(page vide)", refs };
}

function clean(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 120).replace(/"/g, "'") : "";
}

// ---------------------------------------------------------------- Le pilote

type Tab = { targetId: string; sessionId: string; refs: Map<string, number> };

/** Les touches de browser_press : leur code et leur numéro pour CDP. */
const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  PageDown: { code: "PageDown", keyCode: 34 },
  PageUp: { code: "PageUp", keyCode: 33 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  " ": { code: "Space", keyCode: 32, text: " " },
  Space: { code: "Space", keyCode: 32, text: " " },
};

/**
 * Pilote un navigateur pour les agents : une connexion, une fenêtre à eux. `run` fait une action de Hermes et rend ce que
 * l'agent recevra. Les erreurs qu'il doit comprendre ont un code (`blocked_url`, `secret_field`…).
 */
export class BrowserDriver {
  private cdp: Cdp | null = null;
  private tabs = new Map<string, Tab>();
  private active: Tab | null = null;
  private connecting: Promise<Cdp | null> | null = null;
  private readonly browser: KnownBrowser;
  /** Les champs où le Mac a tapé un code de connexion : leur valeur n'est jamais montrée à l'agent. */
  private hidden = new Set<number>();
  /** La connexion s'est ouverte ou fermée (le navigateur a été quitté, ou l'autorisation retirée). */
  onChange: () => void = () => {};

  constructor(browser: KnownBrowser) {
    this.browser = browser;
  }

  get name(): string {
    return this.browser.name;
  }

  /** Le navigateur a autorisé Orion, et la connexion tient. */
  get connected(): boolean {
    return Boolean(this.cdp && !this.cdp.closed);
  }

  /**
   * Se connecte sans rien ouvrir : si le navigateur demande « Autoriser », c'est maintenant, pendant que l'utilisateur
   * est là (à l'activation, au lancement de l'app), plutôt qu'au milieu de la tâche d'un agent. True si c'est fait.
   */
  async connect(timeoutMs = CONNECT_MS): Promise<boolean> {
    try {
      await this.connection(timeoutMs);
      return true;
    } catch {
      return false;
    }
  }

  async run(action: string, args: Record<string, unknown>): Promise<Reply> {
    try {
      switch (action) {
        case "browser_navigate":
          return await this.navigate(String(args.url ?? ""));
        case "browser_snapshot":
          return await this.snapshot(args.full === true);
        case "browser_click":
          return await this.click(String(args.ref ?? ""));
        case "browser_type":
          return await this.type(String(args.ref ?? ""), String(args.text ?? ""));
        case "browser_press":
          return await this.press(String(args.key ?? ""));
        case "browser_scroll":
          return await this.scroll(args.direction === "up" ? "up" : "down");
        case "browser_back":
          return await this.back();
        default:
          return { ok: false, code: "unsupported" };
      }
    } catch (e) {
      if (e instanceof Refusal) return { ok: false, code: e.code, ...(e.message ? { error: e.message } : {}) };
      return { ok: true, result: { success: false, error: (e as Error).message } };
    }
  }

  /**
   * Tape un code de connexion reçu par SMS (deviceNative.ts, `loginCode`) dans la page des agents, si elle est sur ce
   * site : le code ne passe jamais par l'agent, et sa valeur reste cachée dans les instantanés. Une commande à nous, pas
   * une action de Hermes : la garde des champs de code (`secretField`) ne vaut que pour l'agent.
   */
  async fillCode(code: string, domain: string): Promise<"filled" | "no_page" | "other_site" | "no_field"> {
    if (!this.connected) return "no_page";
    let tab: Tab;
    try {
      tab = await this.tab(false);
    } catch {
      return "no_page";
    }
    const cdp = this.cdp!;
    let host = "";
    try {
      host = new URL((await this.info(tab)).url).hostname.replace(/^www\./, "");
    } catch {
      return "no_page";
    }
    if (host !== domain && !host.endsWith(`.${domain}`)) return "other_site";
    const { root } = await cdp.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 }, tab.sessionId);
    let fields: number[] = [];
    for (const selector of CODE_FIELDS) {
      const { nodeIds } = await cdp.send<{ nodeIds: number[] }>("DOM.querySelectorAll", { nodeId: root.nodeId, selector }, tab.sessionId);
      if (nodeIds.length) {
        fields = nodeIds;
        break;
      }
    }
    if (!fields.length) return "no_field";
    // Une case par chiffre : un chiffre dans chacune ; sinon tout le code dans la première.
    const boxes = fields.length === code.length && fields.length > 1 ? fields : [fields[0]];
    const parts = boxes.length > 1 ? [...code] : [code];
    for (const [i, nodeId] of boxes.entries()) {
      const { node } = await cdp.send<{ node: { backendNodeId: number } }>("DOM.describeNode", { nodeId }, tab.sessionId);
      this.hidden.add(node.backendNodeId);
      await cdp.send("DOM.scrollIntoViewIfNeeded", { nodeId }, tab.sessionId).catch(() => {});
      await cdp.send("DOM.focus", { nodeId }, tab.sessionId);
      await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4, commands: ["selectAll"] }, tab.sessionId);
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4 }, tab.sessionId);
      await cdp.send("Input.insertText", { text: parts[i] }, tab.sessionId);
    }
    return "filled";
  }

  /**
   * Ouvre un lien de connexion reçu par mail (deviceNative.ts, `fromMail`) dans la page des agents, si elle est sur ce
   * site et le lien aussi (https, sur ce domaine) ; avec les mêmes gardes qu'une navigation de l'agent (`refusedUrl`).
   */
  async openLink(url: string, domain: string): Promise<"opened" | "no_page" | "other_site" | "failed"> {
    if (!this.connected) return "no_page";
    let tab: Tab;
    try {
      tab = await this.tab(false);
    } catch {
      return "no_page";
    }
    let host = "";
    try {
      host = new URL((await this.info(tab)).url).hostname.replace(/^www\./, "");
    } catch {
      return "no_page";
    }
    if ((host !== domain && !host.endsWith(`.${domain}`)) || !linkOnSite(url, domain)) return "other_site";
    const reply = await this.navigate(url);
    return reply.ok && reply.result.success !== false ? "opened" : "failed";
  }

  /** Où est la fenêtre des agents sur l'écran (en points, comme `screen` d'Electron), sans rien ouvrir. Null sans elle. */
  async windowBounds(): Promise<{ x: number; y: number; width: number; height: number } | null> {
    const tab = this.cdp && !this.cdp.closed ? (this.active ?? [...this.tabs.values()].at(-1)) : undefined;
    if (!tab) return null;
    try {
      const { bounds } = await this.cdp!.send<{ bounds: { left?: number; top?: number; width?: number; height?: number } }>("Browser.getWindowForTarget", { targetId: tab.targetId });
      const { left, top, width, height } = bounds;
      return left !== undefined && top !== undefined && width && height ? { x: left, y: top, width, height } : null;
    } catch {
      return null;
    }
  }

  /** Ferme la fenêtre des agents et la connexion. */
  async close(): Promise<void> {
    const cdp = this.cdp;
    for (const tab of this.tabs.values()) await cdp?.send("Target.closeTarget", { targetId: tab.targetId }).catch(() => {});
    this.tabs.clear();
    this.active = null;
    cdp?.close();
    this.cdp = null;
  }

  // ------------------------------------------------ Les actions

  private async navigate(url: string): Promise<Reply> {
    const refused = await refusedUrl(url);
    if (refused) return { ok: false, code: "blocked_url", error: refused };
    const tab = await this.tab();
    const cdp = this.cdp!;
    const loaded = cdp.once("Page.loadEventFired", tab.sessionId, LOAD_MS);
    const result = await cdp.send<{ errorText?: string }>("Page.navigate", { url }, tab.sessionId);
    if (result.errorText) return { ok: true, result: { success: false, error: `La page ne s'est pas ouverte (${result.errorText}).` } };
    await loaded;
    const info = await this.info(tab);
    if (await refusedUrl(info.url)) {
      await cdp.send("Page.navigate", { url: "about:blank" }, tab.sessionId).catch(() => {});
      return { ok: false, code: "blocked_url", error: "La page a renvoyé vers une adresse du réseau de la maison." };
    }
    const snap = await this.render(tab, false);
    return { ok: true, result: { success: true, url: info.url, title: info.title, snapshot: snap.text, element_count: snap.refs.size } };
  }

  private async snapshot(full: boolean): Promise<Reply> {
    const tab = await this.tab(false);
    const snap = await this.render(tab, full);
    return { ok: true, result: { success: true, snapshot: snap.text, element_count: snap.refs.size } };
  }

  private async click(ref: string): Promise<Reply> {
    const tab = await this.tab(false);
    const node = this.node(tab, ref);
    const { x, y } = await this.center(tab, node);
    const cdp = this.cdp!;
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 }, tab.sessionId);
    }
    await sleep(300);
    return { ok: true, result: { success: true, clicked: normalRef(ref) } };
  }

  private async type(ref: string, text: string): Promise<Reply> {
    const tab = await this.tab(false);
    const node = this.node(tab, ref);
    const cdp = this.cdp!;
    const { node: described } = await cdp.send<{ node: { attributes?: string[] } }>("DOM.describeNode", { backendNodeId: node }, tab.sessionId);
    const list = described.attributes ?? [];
    const attributes: Record<string, string> = {};
    for (let i = 0; i + 1 < list.length; i += 2) attributes[list[i].toLowerCase()] = list[i + 1];
    if (secretField(attributes)) throw new Refusal("secret_field");
    await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node }, tab.sessionId).catch(() => {});
    await cdp.send("DOM.focus", { backendNodeId: node }, tab.sessionId);
    // Vider le champ, puis taper : comme browser_type de Hermes.
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4, commands: ["selectAll"] }, tab.sessionId);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4 }, tab.sessionId);
    if (text) await cdp.send("Input.insertText", { text }, tab.sessionId);
    else await this.key(tab, "Backspace");
    return { ok: true, result: { success: true, typed: text, element: normalRef(ref) } };
  }

  private async press(key: string): Promise<Reply> {
    const tab = await this.tab(false);
    if (!KEYS[key] && key.length !== 1) return { ok: true, result: { success: false, error: `Touche inconnue : ${key}.` } };
    await this.key(tab, key);
    await sleep(300);
    return { ok: true, result: { success: true, pressed: key } };
  }

  private async scroll(direction: "up" | "down"): Promise<Reply> {
    const tab = await this.tab(false);
    const metrics = await this.cdp!.send<{ cssVisualViewport?: { clientWidth: number; clientHeight: number } }>("Page.getLayoutMetrics", {}, tab.sessionId);
    const view = metrics.cssVisualViewport ?? { clientWidth: 800, clientHeight: 600 };
    await this.cdp!.send(
      "Input.dispatchMouseEvent",
      { type: "mouseWheel", x: Math.round(view.clientWidth / 2), y: Math.round(view.clientHeight / 2), deltaX: 0, deltaY: direction === "down" ? SCROLL_PX : -SCROLL_PX },
      tab.sessionId,
    );
    await sleep(300);
    return { ok: true, result: { success: true, scrolled: direction } };
  }

  private async back(): Promise<Reply> {
    const tab = await this.tab(false);
    const cdp = this.cdp!;
    const history = await cdp.send<{ currentIndex: number; entries: { id: number }[] }>("Page.getNavigationHistory", {}, tab.sessionId);
    if (history.currentIndex <= 0) return { ok: true, result: { success: false, error: "Pas de page précédente." } };
    const loaded = cdp.once("Page.loadEventFired", tab.sessionId, LOAD_MS);
    await cdp.send("Page.navigateToHistoryEntry", { entryId: history.entries[history.currentIndex - 1].id }, tab.sessionId);
    await loaded;
    const info = await this.info(tab);
    return { ok: true, result: { success: true, url: info.url, title: info.title } };
  }

  // ------------------------------------------------ La connexion et la fenêtre

  private async connection(timeoutMs = CONNECT_MS): Promise<Cdp> {
    if (this.cdp && !this.cdp.closed) return this.cdp;
    this.connecting ??= (async () => {
      const target = activePort(this.browser);
      if (!target) throw new Refusal("no_browser");
      if (!(await listening(target.port))) throw new Refusal("browser_closed", `${this.browser.name} est fermé sur le Mac.`);
      return Cdp.connect(target.port, target.path, timeoutMs);
    })().finally(() => (this.connecting = null));
    const cdp = await this.connecting;
    if (!cdp) throw new Refusal("not_allowed_in_browser");
    // Une connexion ouverte entre-temps (une autre demande) : on garde celle-là.
    if (this.cdp && !this.cdp.closed) {
      if (cdp !== this.cdp) cdp.close();
      return this.cdp;
    }
    this.cdp = cdp;
    this.tabs.clear();
    this.active = null;
    cdp.on("closed", () => this.onChange());
    cdp.on("Target.detachedFromTarget", (params: { sessionId?: string }) => {
      for (const [id, tab] of this.tabs) if (tab.sessionId === params.sessionId) this.forget(id);
    });
    cdp.on("Target.targetDestroyed", (params: { targetId?: string }) => params.targetId && this.forget(params.targetId));
    // Un onglet ouvert depuis un onglet des agents (un lien target=_blank) est à eux aussi, et devient l'onglet actif.
    cdp.on("Target.targetCreated", (params: { targetInfo?: { targetId: string; type: string; openerId?: string } }) => {
      const info = params.targetInfo;
      if (info?.type === "page" && info.openerId && this.tabs.has(info.openerId)) void this.adopt(info.targetId).catch(() => {});
    });
    cdp.on("Fetch.requestPaused", (params: { requestId: string; request: { url: string } }, sessionId?: string) => void this.filter(params, sessionId));
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    this.onChange();
    return cdp;
  }

  /** L'onglet actif des agents ; `create` : en ouvrir un (dans une fenêtre à eux) s'il n'y en a pas. */
  private async tab(create = true): Promise<Tab> {
    const cdp = await this.connection();
    if (this.active && this.tabs.has(this.active.targetId)) return this.active;
    const other = [...this.tabs.values()].at(-1);
    if (other) return (this.active = other);
    if (!create) throw new Error("Aucune page ouverte : commence par browser_navigate.");
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", newWindow: true });
    return this.adopt(targetId);
  }

  private async adopt(targetId: string): Promise<Tab> {
    const cdp = this.cdp!;
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const tab: Tab = { targetId, sessionId, refs: new Map() };
    this.tabs.set(targetId, tab);
    this.active = tab;
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, sessionId);
    await cdp.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
    return tab;
  }

  private forget(targetId: string): void {
    this.tabs.delete(targetId);
    if (this.active?.targetId === targetId) this.active = null;
  }

  /** Chaque requête d'une page des agents : vers Internet seulement. */
  private async filter(params: { requestId: string; request: { url: string } }, sessionId?: string): Promise<void> {
    const cdp = this.cdp;
    if (!cdp) return;
    const url = params.request.url;
    const local = /^(data|blob):/.test(url);
    const refused = local ? null : await refusedUrl(url);
    const method = refused ? "Fetch.failRequest" : "Fetch.continueRequest";
    await cdp.send(method, refused ? { requestId: params.requestId, errorReason: "BlockedByClient" } : { requestId: params.requestId }, sessionId).catch(() => {});
  }

  private async info(tab: Tab): Promise<{ url: string; title: string }> {
    const { targetInfo } = await this.cdp!.send<{ targetInfo: { url: string; title: string } }>("Target.getTargetInfo", { targetId: tab.targetId });
    return { url: targetInfo.url, title: targetInfo.title };
  }

  private async render(tab: Tab, full: boolean): Promise<{ text: string; refs: Map<string, number> }> {
    const { nodes } = await this.cdp!.send<{ nodes: AxNode[] }>("Accessibility.getFullAXTree", {}, tab.sessionId);
    const snap = renderSnapshot(nodes, full, this.hidden);
    tab.refs = snap.refs;
    return snap;
  }

  private node(tab: Tab, ref: string): number {
    const node = tab.refs.get(normalRef(ref).slice(1));
    if (node === undefined) throw new Error(`Référence inconnue : ${ref}. Reprends un browser_snapshot.`);
    return node;
  }

  private async center(tab: Tab, node: number): Promise<{ x: number; y: number }> {
    const cdp = this.cdp!;
    await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node }, tab.sessionId).catch(() => {});
    const { model } = await cdp.send<{ model: { content: number[] } }>("DOM.getBoxModel", { backendNodeId: node }, tab.sessionId);
    const q = model.content;
    return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
  }

  private async key(tab: Tab, key: string): Promise<void> {
    const known = KEYS[key];
    const code = known?.code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key);
    const keyCode = known?.keyCode ?? key.toUpperCase().charCodeAt(0);
    const text = known ? known.text : key;
    await this.cdp!.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode, ...(text ? { text } : {}) }, tab.sessionId);
    await this.cdp!.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode }, tab.sessionId);
  }
}

/** Où taper un code de connexion, du plus sûr au plus large. */
const CODE_FIELDS = [
  'input[autocomplete="one-time-code"]',
  'input[name*="otp" i], input[id*="otp" i]',
  'input[name*="code" i]:not([type="hidden"]), input[id*="code" i]:not([type="hidden"]), input[aria-label*="code" i]',
  'input[inputmode="numeric"]:not([type="hidden"])',
];

/** Un refus que l'agent doit comprendre : le service y met sa phrase (apps/sync/src/browser.ts). */
class Refusal extends Error {
  readonly code: string;
  constructor(code: string, message = "") {
    super(message);
    this.code = code;
  }
}

const normalRef = (ref: string) => (ref.startsWith("@") ? ref : `@${ref}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
