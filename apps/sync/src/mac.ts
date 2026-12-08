/**
 * Le terminal du Mac pour les agents : un outil MCP (`mac_terminal`) que Hermes appelle, et que le service relaie à
 * l'app Mac, seule à juger et à exécuter (apps/desktop/src/main/mac.ts).
 *
 * - Hermes joint ce serveur MCP sur 127.0.0.1 (`/mcp/mac`, hors de `/orion/` : nginx ne le publie pas), avec une clé
 *   partagée (ORION_MCP_TOKEN, dans /etc/orion-sync.env et dans la configuration MCP de Hermes).
 * - L'app Mac, quand « Les agents peuvent utiliser ce Mac » est activé, garde ouvert un flux (`/orion/v1/mac/channel`),
 *   reçoit chaque commande, la laisse passer (lecture), demande ton feu vert (écriture) ou la refuse, et rend le
 *   résultat (`/orion/v1/mac/result`). Le service ne décide rien et ne garde rien.
 * - Sans app Mac à l'écoute, l'outil répond tout de suite que le Mac n'est pas joignable.
 * - Le même serveur MCP sert aussi les données des appareils (device.ts : position, contacts, agenda…), sur le Mac
 *   comme sur l'iPhone, à lire et, après l'accord de l'utilisateur, à changer (ajouter un rappel, un événement…) :
 *   Hermes les découvre sans configuration de plus.
 * - Et le courrier de l'agent (courrier.ts, ticket 50) : `agent_mail_address`, `agent_mail_list`, `agent_mail_read`,
 *   `agent_mail_wait`, seulement quand le serveur annonce « agent-mail ».
 */
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AGENT_MAIL_TOOLS, agentMailAvailable, agentMailTool, callAgentMailTool } from "./courrier.ts";
import { callDeviceTool, DEVICE_TOOLS, deviceTool } from "./device.ts";

const TOKEN = process.env.ORION_MCP_TOKEN ?? "";
/** Le feu vert (5 minutes au plus) plus la commande (2 minutes au plus) : au-delà, le Mac ne répondra plus. */
const WAIT_MS = Number(process.env.MAC_WAIT_MS ?? 8 * 60_000);
const MAX_COMMAND = 8000;

/** Ce que l'app Mac rend pour une commande. */
export type MacResult = {
  status: "done" | "denied" | "timeout" | "error";
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  /** La sortie a été coupée (trop longue). */
  truncated?: boolean;
  error?: string;
};

type Channel = { res: ServerResponse; device: string; name: string };

let channel: Channel | null = null;
const pending = new Map<string, { resolve: (result: MacResult) => void; device: string }>();

/** Le service sait relayer des commandes au Mac (ORION_MCP_TOKEN configuré). */
export function macAvailable(): boolean {
  return TOKEN.length >= 24;
}

// ---------------------------------------------------------------- Côté app Mac

/** L'app Mac s'abonne aux commandes. Un nouvel abonnement remplace l'ancien (un seul Mac exécute). */
export function openChannel(req: IncomingMessage, res: ServerResponse, device: string, name: string): void {
  channel?.res.end();
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
  res.write(": prêt\n\n");
  const mine: Channel = { res, device, name };
  channel = mine;
  // Cloudflare coupe un flux silencieux au bout de 100 s.
  const keepalive = setInterval(() => res.write(": keepalive\n\n"), 15_000);
  req.on("close", () => {
    clearInterval(keepalive);
    if (channel !== mine) return;
    channel = null;
    // Le Mac est parti : ce qui l'attendait ne recevra pas de réponse.
    for (const [id, p] of pending) {
      if (p.device !== device) continue;
      pending.delete(id);
      p.resolve({ status: "error", error: "Le Mac s'est déconnecté avant de répondre (Orion fermé, ou le Mac en veille)." });
    }
  });
}

/** Le Mac rend le résultat d'une commande. False si personne ne l'attend plus. */
export function macResult(id: string, device: string, result: MacResult): boolean {
  const p = pending.get(id);
  if (!p || p.device !== device) return false;
  pending.delete(id);
  p.resolve(result);
  return true;
}

export function macConnected(): { device: string; name: string } | null {
  return channel ? { device: channel.device, name: channel.name } : null;
}

function askMac(command: string, cwd: string | undefined, reason: string | undefined): Promise<MacResult> {
  const target = channel;
  if (!target) {
    return Promise.resolve({
      status: "error",
      error: "Le Mac n'est pas joignable : Orion n'y est pas ouvert, ou « Les agents peuvent utiliser ce Mac » est coupé dans ses Réglages.",
    });
  }
  const id = randomUUID();
  return new Promise<MacResult>((resolve) => {
    const timer = setTimeout(() => {
      if (pending.delete(id)) resolve({ status: "error", error: "Le Mac n'a pas répondu à temps." });
    }, WAIT_MS);
    pending.set(id, {
      device: target.device,
      resolve: (result) => {
        clearTimeout(timer);
        resolve(result);
      },
    });
    target.res.write(`data: ${JSON.stringify({ type: "run", id, command, ...(cwd ? { cwd } : {}), ...(reason ? { reason } : {}) })}\n\n`);
  });
}

// ---------------------------------------------------------------- Côté Hermes (MCP, transport HTTP)

const TOOL = {
  name: "mac_terminal",
  title: "Terminal du Mac de l'utilisateur",
  description:
    "Le Mac de l'utilisateur : lance une commande shell (zsh) sur SON ordinateur personnel, avec ses droits, dans son dossier personnel par défaut. " +
    "Ton propre terminal est l'ordinateur du serveur, où ses fichiers ne sont pas : dès qu'il parle de son Mac, de ses fichiers ou de ses dossiers " +
    "(Téléchargements, Bureau, Documents, ~/…), de ses apps ou de ses outils, utilise CET outil, jamais ton terminal. " +
    "Les commandes qui ne font que lire (ls, cat, grep, find…) passent tout de suite ; celles qui modifient quelque chose attendent son feu vert sur le Mac, " +
    "jusqu'à 5 minutes, et peuvent être refusées : dis-lui alors que tu attends son feu vert dans Orion sur son Mac. " +
    "Pas de saisie interactive (pas de sudo, d'éditeur, de mot de passe) ; 2 minutes au plus par commande ; une sortie très longue est coupée. " +
    "Renvoie le code de sortie, la sortie et les erreurs.",
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "La commande, telle qu'on la taperait dans le Terminal (zsh)." },
      cwd: { type: "string", description: "Le dossier où la lancer (chemin absolu, ou ~/…). Par défaut, le dossier personnel." },
      reason: { type: "string", description: "En une phrase, pour l'utilisateur : pourquoi tu lances cette commande." },
    },
    required: ["command"],
    additionalProperties: false,
  },
};

type RpcRequest = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type RpcReply = { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

/** Une requête de Hermes sur /mcp/mac. Rend la réponse HTTP elle-même. */
export async function handleMcp(req: IncomingMessage, res: ServerResponse, read: () => Promise<unknown>): Promise<void> {
  if (!macAvailable() || !tokenMatches(req.headers.authorization)) {
    res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
    return;
  }
  if (req.method === "DELETE") return void res.writeHead(200).end();
  // Pas de flux d'événements côté serveur : chaque réponse part avec sa requête.
  if (req.method !== "POST") return void res.writeHead(405, { Allow: "POST, DELETE" }).end();

  const input = await read();
  const batch = Array.isArray(input) ? (input as RpcRequest[]) : [input as RpcRequest];
  // Hermes s'en va (réponse abandonnée, gateway arrêté) : une carte qui attend l'utilisateur n'a plus lieu d'être.
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  const replies = (await Promise.all(batch.map((r) => answer(r, gone.signal)))).filter((r): r is RpcReply => r !== null);
  if (res.destroyed) return;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (batch.some((r) => r?.method === "initialize")) headers["Mcp-Session-Id"] = randomUUID();
  // Que des notifications : rien à répondre.
  if (replies.length === 0) return void res.writeHead(202, headers).end();
  res.writeHead(200, headers).end(JSON.stringify(Array.isArray(input) ? replies : replies[0]));
}

async function answer(r: RpcRequest, closed: AbortSignal): Promise<RpcReply | null> {
  if (!r || typeof r !== "object" || typeof r.method !== "string") return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Requête invalide." } };
  const id = r.id ?? null;
  if (r.id === undefined) return null; // notification (initialized, cancelled…)
  const ok = (result: unknown): RpcReply => ({ jsonrpc: "2.0", id, result });
  switch (r.method) {
    case "initialize":
      return ok({
        protocolVersion: typeof r.params?.protocolVersion === "string" ? r.params.protocolVersion : "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "orion-mac", title: "Orion : le Mac et l'iPhone de l'utilisateur", version: "1.1.0" },
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({
        tools: [TOOL, ...DEVICE_TOOLS.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema })), ...(agentMailAvailable() ? AGENT_MAIL_TOOLS : [])],
      });
    case "tools/call": {
      const name = r.params?.name;
      const device = deviceTool(name);
      if (device) return ok(await callDeviceTool(device, (r.params?.arguments ?? {}) as Record<string, unknown>, closed));
      if (agentMailTool(name) && agentMailAvailable()) {
        const args = r.params?.arguments;
        return ok(await callAgentMailTool(name as string, args && typeof args === "object" ? (args as Record<string, unknown>) : {}, closed));
      }
      const args = (r.params?.arguments ?? {}) as { command?: unknown; cwd?: unknown; reason?: unknown };
      if (name !== TOOL.name) return { jsonrpc: "2.0", id, error: { code: -32602, message: `Outil inconnu : ${String(name)}` } };
      if (typeof args.command !== "string" || !args.command.trim() || args.command.length > MAX_COMMAND) {
        return ok(text("Il faut une commande (le paramètre « command »).", true));
      }
      const cwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : undefined;
      const reason = typeof args.reason === "string" && args.reason.trim() ? args.reason.trim().slice(0, 300) : undefined;
      return ok(describe(await askMac(args.command, cwd, reason)));
    }
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Méthode inconnue : ${r.method}` } };
  }
}

function describe(result: MacResult): { content: { type: "text"; text: string }[]; isError?: boolean } {
  switch (result.status) {
    case "denied":
      return text("L'utilisateur a refusé cette commande sur son Mac. Ne la relance pas telle quelle : demande-lui ce qu'il préfère.", true);
    case "timeout":
      return text("Pas de feu vert de l'utilisateur sur son Mac en 5 minutes : la commande n'a pas été lancée.", true);
    case "error":
      return text(result.error ?? "La commande n'a pas pu être lancée sur le Mac.", true);
    case "done": {
      const parts = [`Code de sortie : ${result.exitCode ?? "aucun (arrêtée)"}`];
      if (result.stdout) parts.push(`Sortie :\n${result.stdout}`);
      if (result.stderr) parts.push(`Erreurs :\n${result.stderr}`);
      if (!result.stdout && !result.stderr) parts.push("(aucune sortie)");
      if (result.truncated) parts.push("(sortie coupée : trop longue)");
      return text(parts.join("\n\n"));
    }
  }
}

function text(value: string, isError = false) {
  return { content: [{ type: "text" as const, text: value }], ...(isError ? { isError: true } : {}) };
}

/** La clé que Hermes présente à /mcp/mac et /mcp/apps (ORION_MCP_TOKEN). */
export function tokenMatches(header: string | undefined): boolean {
  if (!macAvailable()) return false;
  const given = Buffer.from(/^Bearer (.+)$/.exec(header ?? "")?.[1] ?? "");
  const expected = Buffer.from(TOKEN);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
