/**
 * Le navigateur du Mac pour les agents (ticket #14) : Hermes confie son navigateur à un « contrôleur » extérieur
 * (réglage `browser.extension_control.enabled`). Le service s'inscrit comme contrôleur pour la session d'une réponse,
 * et relaie chaque commande à l'app Mac, qui pilote le navigateur habituel de l'utilisateur (Dia, Chrome…) en CDP
 * (apps/desktop/src/main/browserControl.ts). Le service ne décide rien et ne garde qu'un journal, en mémoire.
 *
 * - Côté Hermes : `POST /v1/browser-control/register`, avec la clé de Hermes, depuis 127.0.0.1 (la même identité que
 *   les runs relayés par proxy.ts), donne un ticket de 30 s, échangé contre un WebSocket `hermes-browser-control-v1`
 *   (le ticket dans `Sec-WebSocket-Protocol`). Hermes y envoie `browser.controller.command` (une action de sa liste
 *   blanche) et attend `browser.controller.result`, 30 s au plus. Les outils browser_* de cette session passent alors
 *   par nous, et échouent fermés si nous disparaissons. À la fin de la réponse, `browser.controller.detach` : la
 *   conversation repart sur le navigateur du serveur.
 * - Côté app Mac : un flux SSE (`/orion/v1/browser/channel`), comme le terminal (mac.ts), et `/orion/v1/browser/result`.
 * - La session doit exister chez Hermes au moment de l'inscription : l'app lie la réponse juste après l'avoir lancée,
 *   et l'inscription réessaie quelques secondes.
 * - Une erreur (Mac parti, champ de mot de passe, adresse refusée…) part à Hermes comme le ferait un outil de Hermes,
 *   `{ success: false, error }`, avec une phrase pour l'agent.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { keyFor } from "./auth.ts";
import { record } from "./db.ts";
import { browserControlEnabled, connectBrowserController, Hermes, HERMES_URL, registerBrowserController, type HermesRun } from "./hermes/api.ts";

/** Les actions confiées au Mac (la liste blanche de Hermes, sans le mode développeur ni les fichiers). */
export const BROWSER_ACTIONS = ["browser_navigate", "browser_snapshot", "browser_click", "browser_type", "browser_press", "browser_scroll", "browser_back"];
const CAPABILITIES = ["controller.noop", ...BROWSER_ACTIONS];
/** Ce qu'une commande attend le Mac : un peu moins que les 30 s de Hermes, pour lui répondre nous-mêmes. */
const COMMAND_MS = Number(process.env.BROWSER_COMMAND_MS ?? 28_000);
/** Le temps laissé à Hermes pour créer la session d'une conversation toute neuve. */
const REGISTER_MS = Number(process.env.BROWSER_REGISTER_MS ?? 10_000);
const POLL_MS = Number(process.env.BROWSER_POLL_MS ?? 3000);
const CAPABILITIES_TTL_MS = Number(process.env.BROWSER_REFRESH_MS ?? 5 * 60_000);
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
const JOURNAL_SIZE = 200;

/** Ce que l'app Mac rend pour une commande. `result` : ce que l'agent recevra, comme un outil de Hermes. */
export type BrowserReply = { ok: true; result: unknown } | { ok: false; code: string; error?: string };

export type BindRequest = { sessionId: string; conversationId: string; agentId: string; agentName: string; runId: string };
export type BindResult = { bound: true; browser: string } | { bound: false; reason: "unavailable" | "mac_offline" | "not_allowed" | "refused" };

type Channel = { res: ServerResponse; device: string; name: string; browser: string };
type Binding = { session: string; conversationId: string; agent: string; runId: string; ws: WebSocket; since: number; site?: string };
type Pending = { binding: Binding; device: string; action: string; site?: string; timer: ReturnType<typeof setTimeout> };
export type JournalEntry = { at: number; agent: string; conversationId: string; action: string; site?: string; ok: boolean; code?: string };

let enabled = false;
let channel: Channel | null = null;
/** Les réponses liées au Mac, par session Hermes. */
const bindings = new Map<string, Binding>();
/** Les commandes envoyées au Mac, par `command_id` de Hermes. */
const pending = new Map<string, Pending>();
const journal: JournalEntry[] = [];

// ---------------------------------------------------------------- Hermes le permet-il ?

/** Hermes confie son navigateur à un contrôleur (`features.browser_extension_control.enabled`), relu toutes les 5 minutes. */
export function browserAvailable(): boolean {
  return enabled;
}

export async function startBrowser(): Promise<void> {
  await refresh();
  setInterval(() => void refresh(), CAPABILITIES_TTL_MS).unref();
}

async function refresh(): Promise<void> {
  try {
    enabled = await browserControlEnabled(await keyFor(undefined));
  } catch {
    // Hermes injoignable un moment : on garde ce qu'on savait.
  }
}

// ---------------------------------------------------------------- Côté app Mac

/** L'app Mac s'abonne aux commandes. Un nouvel abonnement remplace l'ancien (un seul Mac pilote). */
export function openBrowserChannel(req: IncomingMessage, res: ServerResponse, device: string, name: string, browser: string): void {
  channel?.res.end();
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
  res.write(": prêt\n\n");
  const mine: Channel = { res, device, name, browser };
  channel = mine;
  for (const b of bindings.values()) push({ type: "bind", session: b.session, conversationId: b.conversationId, agent: b.agent });
  // Cloudflare coupe un flux silencieux au bout de 100 s.
  const keepalive = setInterval(() => res.write(": keepalive\n\n"), 15_000);
  req.on("close", () => {
    clearInterval(keepalive);
    if (channel !== mine) return;
    channel = null;
    // Le Mac est parti : ce qui l'attendait échoue fermé, sans changer de navigateur.
    for (const [id, p] of pending) if (p.device === device) answer(id, { ok: false, code: "mac_offline" });
  });
}

/** Le Mac rend le résultat d'une commande. False si personne ne l'attend plus. */
export function browserResult(id: string, device: string, reply: BrowserReply): boolean {
  const p = pending.get(id);
  if (!p || p.device !== device) return false;
  answer(id, reply);
  return true;
}

export function browserState() {
  return {
    available: enabled,
    connected: channel ? { device: channel.device, name: channel.name, browser: channel.browser } : null,
    sessions: [...bindings.values()].map((b) => ({ sessionId: b.session, conversationId: b.conversationId, agent: b.agent, since: b.since, site: b.site })),
    journal: journal.slice(-100).reverse(),
  };
}

function push(event: Record<string, unknown>): void {
  channel?.res.write(`data: ${JSON.stringify(event)}\n\n`);
}

// ---------------------------------------------------------------- Lier une réponse au Mac

/** Lie la session d'une réponse au navigateur du Mac, jusqu'à la fin du run. */
export async function bindBrowser(request: BindRequest): Promise<BindResult> {
  if (!enabled) return { bound: false, reason: "unavailable" };
  if (!channel) return { bound: false, reason: "mac_offline" };
  if (!(await allowed(request.agentId))) return { bound: false, reason: "not_allowed" };
  const existing = bindings.get(request.sessionId);
  if (existing) {
    existing.runId = request.runId;
    return { bound: true, browser: channel.browser };
  }
  const key = await keyFor(undefined);
  const ticket = await register(key, request.sessionId);
  const ws = ticket ? await connectBrowserController(ticket) : null;
  // Le Mac a pu partir pendant l'inscription : on ne lie pas une réponse à un Mac absent.
  if (!ws || !channel) {
    if (ws) {
      // Sans `detach`, Hermes garderait la session liée à un contrôleur absent (voir unbindAll).
      try {
        ws.send(JSON.stringify({ method: "browser.controller.detach", params: {} }));
      } catch {
        /* déjà fermé */
      }
      ws.close();
    }
    return { bound: false, reason: ws ? "mac_offline" : "refused" };
  }
  const binding: Binding = { session: request.sessionId, conversationId: request.conversationId, agent: request.agentName, runId: request.runId, ws, since: Date.now() };
  bindings.set(binding.session, binding);
  ws.addEventListener("message", (event) => onFrame(binding, event.data));
  ws.addEventListener("close", () => dropped(binding));
  push({ type: "bind", session: binding.session, conversationId: binding.conversationId, agent: binding.agent });
  void follow(binding, new Hermes(HERMES_URL, key));
  console.log(`Navigateur du Mac : réponse liée (session ${binding.session}, ${binding.agent}).`);
  return { bound: true, browser: channel.browser };
}

/** Défait la liaison : la conversation repart sur le navigateur du serveur. */
export function unbindBrowser(session: string): boolean {
  const binding = bindings.get(session);
  if (!binding) return false;
  try {
    binding.ws.send(JSON.stringify({ method: "browser.controller.detach", params: {} }));
  } catch {
    /* déjà fermé */
  }
  binding.ws.close();
  dropped(binding);
  return true;
}

/** À l'arrêt du service : sans `detach`, Hermes garderait ces sessions liées à un contrôleur absent. */
export function unbindAll(): void {
  for (const session of [...bindings.keys()]) unbindBrowser(session);
}

function dropped(binding: Binding): void {
  if (bindings.get(binding.session) !== binding) return;
  bindings.delete(binding.session);
  for (const [id, p] of pending) {
    if (p.binding !== binding) continue;
    clearTimeout(p.timer);
    pending.delete(id);
  }
  push({ type: "unbind", session: binding.session });
}

/** Orion, l'agent maître, a le navigateur du Mac sauf refus dans sa fiche ; les autres agents, si leur fiche le dit. */
async function allowed(agentId: string): Promise<boolean> {
  const agent = (await record("agent", agentId))?.data as { master?: boolean; browser?: string } | null | undefined;
  if (!agent) return false;
  return agent.master ? agent.browser !== "server" : agent.browser === "mac";
}

/** Le ticket de Hermes, ou null s'il refuse. Une session pas encore créée (403) : on réessaie un moment. */
async function register(key: string, session: string): Promise<string | null> {
  const deadline = Date.now() + REGISTER_MS;
  for (;;) {
    try {
      const { status, ticket, detail } = await registerBrowserController(key, session, CAPABILITIES);
      if (status === 201) return ticket;
      if (status !== 403 || Date.now() > deadline) {
        console.error(`Navigateur du Mac : Hermes refuse l'inscription (${status}) : ${detail}`);
        return null;
      }
    } catch (e) {
      if (Date.now() > deadline) {
        console.error("Navigateur du Mac : Hermes ne répond pas à l'inscription :", e);
        return null;
      }
    }
    await sleep(500);
  }
}

/** La liaison dure le temps du run : à sa fin (ou s'il disparaît une minute), on la défait. */
async function follow(binding: Binding, client: Hermes): Promise<void> {
  let failures = 0;
  while (bindings.get(binding.session) === binding) {
    await sleep(POLL_MS);
    let run: HermesRun;
    try {
      run = await client.getRun(binding.runId);
      failures = 0;
    } catch {
      if (++failures * POLL_MS > 60_000) break;
      continue;
    }
    if (run.status && TERMINAL.has(run.status)) break;
  }
  if (bindings.get(binding.session) === binding) unbindBrowser(binding.session);
}

// ---------------------------------------------------------------- Le pont

function onFrame(binding: Binding, data: unknown): void {
  let frame: { method?: unknown; params?: Record<string, unknown> };
  try {
    frame = JSON.parse(String(data));
  } catch {
    return;
  }
  const params = frame.params ?? {};
  const id = typeof params.command_id === "string" ? params.command_id : "";
  if (frame.method === "browser.controller.cancel") {
    if (id && pending.get(id)?.binding === binding) {
      clearTimeout(pending.get(id)!.timer);
      pending.delete(id);
      push({ type: "cancel", id });
    }
    return;
  }
  if (frame.method !== "browser.controller.command" || !id) return;
  const action = String(params.action ?? "");
  const args = params.arguments && typeof params.arguments === "object" ? (params.arguments as Record<string, unknown>) : {};
  const site = action === "browser_navigate" ? hostOf(args.url) : binding.site;
  if (action === "controller.noop") return reply(binding, id, true, { success: true });
  const target = channel;
  const entry = { binding, device: target?.device ?? "", action, site, timer: setTimeout(() => answer(id, { ok: false, code: "timeout" }), COMMAND_MS) };
  pending.set(id, entry);
  if (!BROWSER_ACTIONS.includes(action)) return answer(id, { ok: false, code: "unsupported" });
  if (!target) return answer(id, { ok: false, code: "mac_offline" });
  push({ type: "command", id, session: binding.session, action, arguments: args, timeoutMs: COMMAND_MS - 1000 });
}

/** La réponse à une commande part à Hermes, et dans le journal. */
function answer(id: string, result: BrowserReply): void {
  const p = pending.get(id);
  if (!p) return;
  clearTimeout(p.timer);
  pending.delete(id);
  const browser = channel?.browser ?? "Le navigateur du Mac";
  const output = result.ok ? result.result : failure(result.code, browser, result.error);
  const url = result.ok && output && typeof output === "object" ? (output as { url?: unknown }).url : undefined;
  if (hostOf(url)) p.binding.site = hostOf(url);
  const success = result.ok && !(output && typeof output === "object" && (output as { success?: unknown }).success === false);
  journal.push({ at: Date.now(), agent: p.binding.agent, conversationId: p.binding.conversationId, action: p.action, site: p.site ?? p.binding.site, ok: success, ...(result.ok ? {} : { code: result.code }) });
  if (journal.length > JOURNAL_SIZE) journal.splice(0, journal.length - JOURNAL_SIZE);
  reply(p.binding, id, true, output);
}

function reply(binding: Binding, id: string, ok: boolean, result: unknown): void {
  try {
    binding.ws.send(JSON.stringify({ method: "browser.controller.result", params: { command_id: id, ok, ...(ok ? { result } : { error: result }) } }));
  } catch {
    /* Hermes est parti : la liaison va tomber */
  }
}

/** Ce que l'agent reçoit quand ça ne passe pas : la forme des erreurs des outils de Hermes, et une consigne. */
function failure(code: string, browser: string, detail?: string): { success: false; code: string; error: string } {
  const texts: Record<string, string> = {
    mac_offline:
      "Le navigateur du Mac de l'utilisateur ne répond plus (Mac en veille ou Orion fermé). N'utilise pas un autre navigateur pour cette tâche. Dis-lui en une phrase d'ouvrir Orion sur son Mac, puis arrête-toi.",
    user_control: `L'utilisateur a pris la main sur ${browser}. Attends qu'il te la rende ; ne fais rien d'autre dans ${browser}.`,
    secret_field: `Ce champ attend un mot de passe, un code ou une carte : c'est à l'utilisateur de le taper. Dis-lui de le faire dans ${browser}, sur son Mac, puis termine ta réponse.`,
    blocked_url: "Cette adresse n'est pas autorisée depuis le Mac de l'utilisateur (fichiers du Mac, réseau de la maison, pages internes du navigateur).",
    not_allowed_in_browser: `${browser} n'a pas encore autorisé Orion. Dis à l'utilisateur de cliquer sur « Autoriser » dans ${browser}, sur son Mac, puis de te relancer.`,
    no_browser:
      "Le navigateur du Mac de l'utilisateur n'autorise pas le pilotage. Dis-lui de l'activer dans les Réglages d'Orion, sur son Mac, ou utilise ton navigateur si le site le permet.",
    timeout: `${browser} n'a pas répondu à temps sur le Mac de l'utilisateur. Réessaie une fois ; si ça recommence, dis-le-lui et arrête-toi.`,
    unsupported: "Cette action n'est pas possible dans le navigateur du Mac de l'utilisateur.",
  };
  return { success: false, code, error: texts[code] ?? detail ?? `${browser} n'a pas pu faire cette action.` };
}

function hostOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    return new URL(value).hostname || undefined;
  } catch {
    return undefined;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
