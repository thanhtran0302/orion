/**
 * Le navigateur du Mac pour les agents (ticket #14, voir apps/sync/src/browser.ts) : quand « Les agents peuvent
 * utiliser <navigateur> sur ce Mac » est activé, l'app garde un flux ouvert avec le service, reçoit les commandes que
 * Hermes confie à son contrôleur, les fait dans le navigateur habituel de l'utilisateur (macBrowser.ts), et rend le
 * résultat.
 *
 * - Seulement sur le Mac, et seulement quand l'app est ouverte : sinon une réponse liée échoue fermée, et la suivante
 *   navigue sur le serveur.
 * - Le consentement : une fenêtre de macOS, à la première activation.
 * - Une réponse navigue sur le Mac quand son agent en a le droit (Orion, sauf refus dans sa fiche ; les autres, si leur
 *   fiche le dit) et que le navigateur est prêt ; l'app la lie au début du run (`bindRun`).
 * - Prendre la main : tant que l'utilisateur la tient, les commandes sont refusées, sans être mises en file.
 * - Pendant qu'un agent navigue, une bande flottante et une icône dans la barre des menus le montrent hors de la fenêtre
 *   d'Orion (browserBand.ts, à partir de `browserActivity`).
 * - Journal : les 100 dernières actions (userData/browser-activity.json).
 */
import { app, clipboard, dialog, type BrowserWindow } from "electron";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Agent, BrowserAccess, BrowserEntry, BrowserState, ChatMessage, Conversation } from "../shared/types";
import type { BrowserActivity } from "../shared/browserBand";
import { BrowserDriver, browserStatus, chooseBrowser, type BrowserStatus, type KnownBrowser, type Reply } from "./macBrowser";
import { resolveSettings } from "./settings";
import { readSse } from "./sse";
import { callService, deviceId, onServiceReady, serviceHas } from "./sync";

const JOURNAL_MAX = 100;
const RETRY_MS = 10_000;
const STATUS_MS = 15_000;
/** Une commande depuis moins de 15 s : l'agent navigue en ce moment. */
const ACTIVE_MS = 15_000;
/** La demande « Autoriser » du navigateur, faite d'avance, attend l'utilisateur 2 minutes. */
const AUTHORIZE_MS = 2 * 60_000;
const INSPECT = "chrome://inspect/#remote-debugging";

type Command = { type: "command"; id: string; session: string; action: string; arguments?: Record<string, unknown> };
type Saved = { access: BrowserAccess; journal: BrowserEntry[] };

export type BrowserDeps = {
  /** L'état a changé : l'interface suit. */
  changed: (state: BrowserState) => void;
  /** La fenêtre au-dessus de laquelle demander le consentement. */
  window: () => BrowserWindow | null;
  /** « Rendre la main » : dire à l'agent de la conversation qu'il peut continuer. */
  resume: (conversationId: string) => void;
};

const file = () => join(app.getPath("userData"), "browser-activity.json");

let deps: BrowserDeps = { changed: () => {}, window: () => null, resume: () => {} };
let saved: Saved | null = null;
let stream: AbortController | null = null;
let connected = false;
let retry: ReturnType<typeof setTimeout> | undefined;
let chosen: { browser: KnownBrowser | null; unsupportedDefault?: string } = { browser: null };
let status: BrowserStatus = "missing";
let driver: BrowserDriver | null = null;
/** Orion attend que l'utilisateur clique sur « Autoriser » dans le navigateur. */
let authorizing = false;
let userControl = false;
/** Les réponses liées au Mac, par session Hermes, et la dernière action de chacune. */
const sessions = new Map<string, { conversationId: string; agent: string; at?: number; site?: string }>();
/** Les commandes annulées par Hermes avant leur fin : leur résultat ne repart pas. */
const cancelled = new Set<string>();
/** La dernière action d'un agent, gardée après la fin de sa réponse : la bande et l'icône de la barre des menus. */
let recent: (Omit<BrowserActivity, "running"> & { session: string }) | undefined;
/** La conversation dont l'agent naviguait quand l'utilisateur a pris la main : c'est elle qui reprend quand il la rend. */
let heldFor: string | undefined;

export function startBrowserControl(next: BrowserDeps): void {
  deps = next;
  onServiceReady(() => {
    if (!stream || !shouldListen()) reconnect();
  });
  void refresh();
  setInterval(() => void refresh(), STATUS_MS).unref();
}

export function browserState(): BrowserState {
  const { access, journal } = load();
  const now = Date.now();
  const busy = [...sessions.values()].filter((s) => s.at && now - s.at < ACTIVE_MS).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
  return {
    access,
    available: serviceHas("browser"),
    connected,
    ...(chosen.browser ? { browser: { id: chosen.browser.id, name: chosen.browser.name } } : {}),
    ...(chosen.unsupportedDefault ? { unsupportedDefault: chosen.unsupportedDefault } : {}),
    status,
    authorized: Boolean(driver?.connected),
    authorizing,
    userControl,
    ...(busy ? { active: { agent: busy.agent, conversationId: busy.conversationId, ...(busy.site ? { site: busy.site } : {}) } } : {}),
    journal,
  };
}

export async function setBrowserAccess(patch: Pick<BrowserAccess, "enabled">): Promise<BrowserState> {
  const s = load();
  if (patch.enabled && !s.access.consented) {
    const name = chosen.browser?.name ?? "ton navigateur";
    const parent = deps.window();
    const options = {
      type: "question" as const,
      buttons: ["Autoriser", "Pas maintenant"],
      defaultId: 1,
      cancelId: 1,
      message: `Laisser tes agents utiliser ${name} sur ce Mac ?`,
      detail:
        "Ils navigueront dans une fenêtre à eux, avec ta connexion internet et tes comptes : tes mails, tes achats, tes démarches. Ils ne touchent pas à tes onglets, et ne tapent jamais un mot de passe ni un code.",
    };
    const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    if (response !== 0) return publish();
    s.access.consented = true;
  }
  s.access.enabled = patch.enabled;
  save();
  if (!s.access.enabled) {
    userControl = false;
    heldFor = undefined;
    await closeDriver();
  }
  reconnect();
  await refresh();
  // La case pas encore cochée : la page s'ouvre toute seule ; sinon, la demande « Autoriser » maintenant.
  if (s.access.enabled && status === "not_enabled") void openBrowserSetting();
  else if (s.access.enabled) void authorizeBrowser();
  return publish();
}

/**
 * Se connecter au navigateur sans attendre l'action d'un agent : à l'activation, au lancement de l'app, quand le
 * navigateur redevient prêt, ou d'un bouton. Sa demande « Autoriser » arrive pendant que l'utilisateur est là, et la
 * connexion reste ouverte ensuite. Pas d'essai en boucle : sans réponse, on attend le prochain de ces moments, ou la
 * prochaine action d'un agent.
 */
export async function authorizeBrowser(): Promise<BrowserState> {
  if (authorizing || !load().access.enabled || status !== "ready" || !chosen.browser || driver?.connected) return publish();
  authorizing = true;
  publish();
  await pilot(chosen.browser).connect(AUTHORIZE_MS);
  authorizing = false;
  return publish();
}

/** Le pilote du navigateur choisi, créé à la demande : quand sa connexion s'ouvre ou se ferme, l'interface suit. */
function pilot(browser: KnownBrowser): BrowserDriver {
  if (!driver) {
    driver = new BrowserDriver(browser);
    driver.onChange = () => void publish();
  }
  return driver;
}

/**
 * Ouvre le réglage « Allow remote debugging » dans un nouvel onglet du navigateur, par AppleScript : le navigateur
 * refuse une page interne demandée par `open`, mais l'accepte ainsi (essayé avec Dia, qui l'ouvre en dia://inspect).
 * La première fois, macOS demande à l'utilisateur s'il permet à Orion de contrôler son navigateur. Sinon (refusé, ou
 * un navigateur qui ne parle pas AppleScript), l'adresse est copiée, pour qu'il la colle.
 */
export async function openBrowserSetting(): Promise<{ opened: boolean }> {
  const id = chosen.browser?.id;
  if (id && (await openTab(id, INSPECT))) return { opened: true };
  clipboard.writeText(INSPECT);
  return { opened: false };
}

function openTab(bundleId: string, url: string): Promise<boolean> {
  const script = [
    `tell application id "${bundleId}"`,
    "  activate",
    "  if (count of windows) = 0 then make new window",
    `  tell front window to make new tab with properties {URL:"${url}"}`,
    "end tell",
  ].join("\n");
  // Une minute : le temps de répondre à la demande de macOS, la première fois.
  return new Promise((resolve) => execFile("/usr/bin/osascript", ["-e", script], { timeout: 60_000 }, (error) => resolve(!error)));
}

export async function closeBrowserWindow(): Promise<BrowserState> {
  await closeDriver();
  return publish();
}

/**
 * Prendre la main (les agents attendent), la rendre : l'agent qui naviguait quand l'utilisateur l'a prise continue
 * (« C'est fait, tu peux continuer. », même si sa réponse s'est finie entre-temps). `resume: false` : la rendre sans
 * relancer personne (« Arrêter » sur la bande).
 */
export function controlBrowser(action: "take" | "release", resume = true): BrowserState {
  const wasHeld = userControl;
  userControl = action === "take";
  if (!wasHeld && userControl) heldFor = latestSession()?.conversationId;
  if (wasHeld && !userControl) {
    const conversationId = heldFor ?? latestSession()?.conversationId;
    heldFor = undefined;
    if (resume && conversationId) deps.resume(conversationId);
  }
  return publish();
}

/** La réponse liée qui a navigué en dernier. */
function latestSession(): { conversationId: string } | undefined {
  return [...sessions.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
}

/** La dernière action d'un agent dans le navigateur, et si sa réponse est encore liée (browserBand.ts). */
export function browserActivity(): BrowserActivity | undefined {
  if (!recent) return undefined;
  const { session, ...activity } = recent;
  return { ...activity, running: sessions.has(session) };
}

/** Où est la fenêtre des agents sur l'écran, si elle est ouverte : la bande se pose sur le même écran. */
export function agentWindowBounds(): Promise<{ x: number; y: number; width: number; height: number } | null> {
  return driver?.windowBounds() ?? Promise.resolve(null);
}

/**
 * Cette réponse peut-elle naviguer sur le Mac ? L'agent a le droit (Orion sauf refus, les autres si leur fiche le
 * dit) et l'interrupteur est mis : le nom du navigateur s'il est prêt et le flux ouvert, sinon `unreachable`.
 */
export function browserFor(agent: Agent | undefined): { name: string } | "unreachable" | undefined {
  const allowed = agent ? (agent.master ? agent.browser !== "server" : agent.browser === "mac") : false;
  if (!allowed || !serviceHas("browser") || !load().access.enabled) return undefined;
  if (!connected || status !== "ready" || !chosen.browser) return "unreachable";
  return { name: chosen.browser.name };
}

/** Au début d'un run qui navigue sur le Mac : le service s'inscrit auprès de Hermes pour sa session. */
export async function bindRun(conversation: Conversation, reply: ChatMessage, sessionId: string, agentName: string): Promise<boolean> {
  if (!reply.browserOnMac || !reply.runId) return false;
  try {
    const result = await callService<{ bound: boolean; reason?: string }>("/browser/bind", {
      sessionId,
      conversationId: conversation.id,
      agentId: reply.agentId ?? "",
      agentName,
      runId: reply.runId,
    });
    if (!result.bound) console.error(`Navigateur du Mac : réponse pas liée (${result.reason}).`);
    return result.bound;
  } catch (e) {
    console.error(`Navigateur du Mac : ${(e as Error).message}`);
    return false;
  }
}

function publish(): BrowserState {
  const state = browserState();
  deps.changed(state);
  return state;
}

/** Le navigateur par défaut, et s'il autorise le pilotage. */
async function refresh(): Promise<void> {
  if (process.platform !== "darwin") return;
  const before = `${chosen.browser?.id}:${status}`;
  const wasReady = status === "ready";
  const fallback = await defaultBrowser();
  chosen = chooseBrowser(fallback?.id, fallback?.name);
  status = await browserStatus(chosen.browser);
  if (driver && (!chosen.browser || driver.name !== chosen.browser.name)) await closeDriver();
  if (`${chosen.browser?.id}:${status}` !== before) publish();
  // Au lancement de l'app, la case tout juste cochée, le navigateur rouvert : la demande « Autoriser » maintenant.
  if (status === "ready" && !wasReady) void authorizeBrowser();
}

let known: { at: number; value: { id: string; name: string } | null } | null = null;

/** L'identifiant et le nom du navigateur par défaut du Mac (relus toutes les minutes). */
async function defaultBrowser(): Promise<{ id: string; name: string } | null> {
  if (known && Date.now() - known.at < 60_000) return known.value;
  let value: { id: string; name: string } | null = null;
  try {
    const info = await app.getApplicationInfoForProtocol("https://");
    const id = await new Promise<string>((resolve) =>
      execFile("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", join(info.path, "Contents", "Info.plist")], (error, stdout) => resolve(error ? "" : stdout.trim())),
    );
    if (id) value = { id, name: info.name.replace(/\.app$/, "") };
  } catch {
    /* pas de navigateur par défaut lisible */
  }
  known = { at: Date.now(), value };
  return value;
}

async function closeDriver(): Promise<void> {
  const current = driver;
  driver = null;
  await current?.close().catch(() => {});
}

// ---------------------------------------------------------------- Le flux du service

function shouldListen(): boolean {
  const { url, token } = resolveSettings();
  return process.platform === "darwin" && load().access.enabled && serviceHas("browser") && Boolean(url && token && deviceId());
}

function reconnect(): void {
  clearTimeout(retry);
  stream?.abort();
  stream = null;
  if (connected) {
    connected = false;
    publish();
  }
  if (shouldListen()) listen();
}

function listen(): void {
  const { url, token } = resolveSettings();
  const abort = new AbortController();
  stream = abort;
  const name = chosen.browser?.name ?? "le navigateur du Mac";
  const address = `${url!.replace(/\/+$/, "")}/orion/v1/browser/channel?device=${encodeURIComponent(deviceId()!)}&name=${encodeURIComponent(hostname().replace(/\.local$/, ""))}&browser=${encodeURIComponent(name)}`;
  void (async () => {
    const res = await fetch(address, { headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" }, signal: abort.signal });
    if (!res.ok || !res.body) throw new Error(`Le service a répondu ${res.status}.`);
    // Le service renvoie les liaisons encore vivantes à chaque connexion : celles d'avant la coupure (dont un « unbind »
    // a pu se perdre) repartent de zéro.
    sessions.clear();
    connected = true;
    publish();
    for await (const event of readSse(res.body)) {
      const message = JSON.parse(event.data) as { type?: string; id?: string; session?: string; conversationId?: string; agent?: string };
      if (message.type === "command") void handle(message as Command);
      else if (message.type === "cancel" && message.id) cancelled.add(message.id);
      else if (message.type === "bind" && message.session) sessions.set(message.session, { conversationId: message.conversationId ?? "", agent: message.agent ?? "Orion" });
      else if (message.type === "unbind" && message.session) {
        sessions.delete(message.session);
        publish();
      }
    }
  })()
    .catch((e: unknown) => {
      if (!abort.signal.aborted) console.error(`Navigateur du Mac : ${(e as Error).message}`);
    })
    .finally(() => {
      if (stream !== abort) return;
      stream = null;
      connected = false;
      publish();
      if (shouldListen()) retry = setTimeout(() => !stream && shouldListen() && listen(), RETRY_MS);
    });
}

// ---------------------------------------------------------------- Un code de connexion

/**
 * Un code de connexion reçu par SMS, pour la page des agents (deviceNative.ts, `loginCode`) : le Mac le tape lui-même,
 * sans le donner à l'agent. `filled`, ou pourquoi pas (pas de page des agents, une page d'un autre site, pas de champ).
 */
export async function fillLoginCode(code: string, domain: string): Promise<"filled" | "no_page" | "other_site" | "no_field"> {
  if (userControl || !driver?.connected) return "no_page";
  const done = await driver.fillCode(code, domain).catch(() => "no_field" as const);
  const s = load();
  s.journal = [{ at: Date.now(), action: "fill_code", ok: done === "filled", site: domain }, ...s.journal].slice(0, JOURNAL_MAX);
  save();
  publish();
  return done;
}

/**
 * Un lien de connexion reçu par mail (deviceNative.ts, `fromMail`) : le Mac l'ouvre lui-même dans la page des agents,
 * si elle est sur ce site et le lien aussi. `opened`, ou pourquoi pas.
 */
export async function openLoginLink(url: string, domain: string): Promise<"opened" | "no_page" | "other_site" | "failed"> {
  if (userControl || !driver?.connected) return "no_page";
  const done = await driver.openLink(url, domain).catch(() => "failed" as const);
  const s = load();
  s.journal = [{ at: Date.now(), action: "open_link", ok: done === "opened", site: domain }, ...s.journal].slice(0, JOURNAL_MAX);
  save();
  publish();
  return done;
}

// ---------------------------------------------------------------- Une commande

async function handle(command: Command): Promise<void> {
  const session = sessions.get(command.session);
  if (session) {
    session.at = Date.now();
    const going = (command.action === "browser_navigate" ? siteOf(command.arguments?.url) : undefined) ?? session.site;
    recent = { session: command.session, agent: session.agent, conversationId: session.conversationId, at: session.at, ...(going ? { site: going } : {}) };
    // La bande se montre dès la commande, avec le site où l'agent va, sans attendre le résultat (jusqu'à 30 s).
    publish();
  }
  let reply: Reply;
  if (userControl) reply = { ok: false, code: "user_control" };
  else if (!chosen.browser || status === "missing") reply = { ok: false, code: "no_browser" };
  else reply = await pilot(chosen.browser).run(command.action, command.arguments ?? {});
  const url = reply.ok ? reply.result.url : undefined;
  const site = siteOf(command.action === "browser_navigate" ? command.arguments?.url : url) ?? session?.site;
  if (session && site) session.site = site;
  if (session) {
    session.at = Date.now();
    if (recent?.session === command.session) recent = { ...recent, at: session.at, ...(site ? { site } : {}) };
  }
  void finish(command, reply, session?.agent, site);
}

async function finish(command: Command, reply: Reply, agent: string | undefined, site: string | undefined): Promise<void> {
  const s = load();
  const ok = reply.ok && reply.result.success !== false;
  s.journal = [{ at: Date.now(), action: command.action, ok, ...(agent ? { agent } : {}), ...(site ? { site } : {}), ...(reply.ok ? {} : { code: reply.code }) }, ...s.journal].slice(0, JOURNAL_MAX);
  save();
  publish();
  if (cancelled.delete(command.id)) return;
  try {
    await callService("/browser/result", { id: command.id, device: deviceId(), ...reply });
  } catch (e) {
    // Hermes a abandonné (délai passé) : rien à faire de plus.
    console.error(`Navigateur du Mac : ${(e as Error).message}`);
  }
}

function siteOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return new URL(value).hostname || undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- Réglages et journal

function load(): Saved {
  if (saved) return saved;
  const fresh: Saved = { access: { enabled: false, consented: false }, journal: [] };
  try {
    if (existsSync(file())) {
      const data = JSON.parse(readFileSync(file(), "utf8")) as Partial<Saved>;
      saved = {
        access: { enabled: data.access?.enabled === true, consented: data.access?.consented === true },
        journal: Array.isArray(data.journal) ? data.journal.slice(0, JOURNAL_MAX) : [],
      };
      return saved;
    }
  } catch {
    /* fichier abîmé : on repart des réglages prudents */
  }
  saved = fresh;
  return saved;
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(saved), { mode: 0o600 });
  renameSync(tmp, file());
}
