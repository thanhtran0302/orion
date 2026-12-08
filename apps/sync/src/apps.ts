/**
 * Les applications connectées (docs/connecteurs.md) : Gmail, Slack, Notion… Composio garde leurs jetons, derrière
 * orionspace.ai (ACCOUNT_ISSUER), qui seul a sa clé. Le service relaie, avec la clé de ce serveur (ACCOUNT_SERVER_KEY,
 * ors_…), et ne garde rien : ni jeton, ni liste de comptes.
 *
 *   GET    /orion/v1/apps/catalog          →  GET    {ACCOUNT_ISSUER}/api/connect/catalog
 *   GET    /orion/v1/apps/accounts         →  GET    …/api/connect/accounts
 *   POST   /orion/v1/apps/link             →  POST   …/api/connect/link ; avec `resume` (une carte « Connecter »), le
 *                                             service garde la conversation pour relancer l'agent (appLinks.ts)
 *   POST   /orion/v1/apps/links/:id/resume, /cancel   ici seulement : la reprise après « Connecter » (appLinks.ts)
 *   PATCH, DELETE /orion/v1/apps/accounts/:id  →  …/api/connect/accounts/:id
 *   POST, GET, DELETE /mcp/apps            →  …/api/connect/mcp : les outils, pour Hermes seulement (127.0.0.1,
 *                                             ORION_MCP_TOKEN, comme /mcp/mac), en flux
 *
 * Les routes /orion/v1/apps/… demandent la clé d'un appareil (server.ts). Les réponses d'orionspace.ai passent telles
 * quelles, sauf un refus de la clé de serveur : l'app croirait sinon que c'est sa propre clé qui est refusée.
 *
 * Un appel d'outil (`tools/call`) qui échoue parce qu'aucun compte n'est connecté, ou que sa connexion a expiré, gagne
 * une ligne pour l'agent : la carte « Connecter » à écrire (connectHints.ts). Le reste passe tel quel, en flux.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { HttpError } from "./errors.ts";
import { heldCall, hold } from "./sends.ts";
import { guardApps } from "./access.ts";
import { trustAvailable } from "./trust.ts";
import { readingCall, withViews } from "./appviews.ts";
import { tokenMatches } from "./mac.ts";
import { appsResumeAvailable, cancelResume, claimResume, noteLink, validResume, type ResumeRequest } from "./appLinks.ts";
import { executedTools, withConnectHints } from "./connectHints.ts";

const ISSUER = (process.env.ACCOUNT_ISSUER ?? "").replace(/\/+$/, "");
const SERVER_KEY = process.env.ACCOUNT_SERVER_KEY ?? "";
/** Les requêtes de l'app : quelques champs. Celles de Hermes portent les arguments des outils (un e-mail…). */
const MAX_APP_BODY = 16 * 1024;
/** Une demande de lien depuis une carte porte aussi la consigne de l'agent, pour le relancer (60 000 caractères au plus). */
const MAX_LINK_BODY = 256 * 1024;
const MAX_MCP_BODY = 4 * 1024 * 1024;
/** Une requête de l'app attend 30 secondes au plus ; un appel d'outil, 5 minutes (le `timeout` d'orion-apps chez Hermes). */
const APP_TIMEOUT_MS = 30_000;
const MCP_TIMEOUT_MS = 5 * 60_000;

/** Ce qui passe de Hermes à orionspace.ai, et retour. Le reste (sa clé, les cookies…) ne passe pas. */
const MCP_REQUEST_HEADERS = ["content-type", "accept", "mcp-session-id", "mcp-protocol-version", "last-event-id"];
const MCP_RESPONSE_HEADERS = ["content-type", "mcp-session-id", "mcp-protocol-version"];

/** Les envois en ton nom sont retenus jusqu'au feu vert de l'utilisateur (sends.ts), sauf SENDS=off. */
export function sendsAvailable(): boolean {
  return appsAvailable() && (process.env.SENDS ?? "on").trim().toLowerCase() !== "off";
}

/** Ce serveur est relié aux applications : orionspace.ai et sa clé de serveur sont connus. */
export function appsAvailable(): boolean {
  return ISSUER !== "" && /^ors_[A-Za-z0-9_-]{20,100}$/.test(SERVER_KEY);
}

const UNAVAILABLE = "Les applications ne répondent pas pour le moment. Réessaie dans un instant.";

async function raw(req: IncomingMessage, max: number): Promise<Buffer> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) throw new HttpError(413, "Envoi trop gros.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** La requête vers orionspace.ai, avec la clé de ce serveur. Une panne du réseau donne 503. */
async function upstream(path: string, init: RequestInit, timeout: number): Promise<Response> {
  try {
    return await fetch(`${ISSUER}/api/connect${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${SERVER_KEY}` },
      signal: init.signal ?? AbortSignal.timeout(timeout),
    });
  } catch (e) {
    console.error(`Applications : orionspace.ai ne répond pas (${(e as Error).message}).`);
    throw new HttpError(503, UNAVAILABLE, "unavailable");
  }
}

/** orionspace.ai refuse la clé de ce serveur : une réinstallation l'a remplacée, ou elle manque. */
function keyRejected(): HttpError {
  console.error("Applications : orionspace.ai refuse la clé de ce serveur (ACCOUNT_SERVER_KEY).");
  return new HttpError(503, "Ce serveur n'est plus relié aux applications. Préviens la personne qui l'a installé.", "unavailable");
}

// ---------------------------------------------------------------- Pour l'app

/** `/orion/v1/apps/…`, déjà autorisé avec la clé d'un appareil. */
export async function relayApps(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  if (!appsAvailable()) throw new HttpError(503, "Ce serveur n'est pas encore relié aux applications.", "unavailable");
  const rest = path.slice("/orion/v1/apps".length);
  // La reprise après « Connecter » (appLinks.ts) : ici seulement, rien ne part vers orionspace.ai.
  const resumed = /^\/links\/([A-Za-z0-9_-]{1,100})\/(resume|cancel)$/.exec(rest);
  if (resumed && req.method === "POST" && appsResumeAvailable()) {
    const out = resumed[2] === "resume" ? { resume: await claimResume(resumed[1]) } : (await cancelResume(resumed[1]), { ok: true });
    return void res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(out));
  }
  const id = /^\/accounts\/([A-Za-z0-9_-]{1,100})$/.exec(rest)?.[1];
  const allowed =
    (req.method === "GET" && (rest === "/catalog" || rest === "/accounts")) ||
    (req.method === "POST" && rest === "/link") ||
    ((req.method === "PATCH" || req.method === "DELETE") && id !== undefined);
  if (!allowed) throw new HttpError(404, "Introuvable.");

  let body = req.method === "POST" || req.method === "PATCH" ? await raw(req, rest === "/link" ? MAX_LINK_BODY : MAX_APP_BODY) : undefined;
  const link = rest === "/link" && body ? withoutResume(body) : null;
  if (link) body = link.body;
  const answer = await upstream(rest, { method: req.method, headers: body ? { "Content-Type": "application/json" } : {}, body }, APP_TIMEOUT_MS);
  if (answer.status === 401) throw keyRejected();
  const text = await answer.text();
  if (answer.status >= 500 && !text.includes('"error"')) throw new HttpError(503, UNAVAILABLE, "unavailable");
  if (link?.resume && answer.ok) await watchLink(text, link.toolkit, link.resume);
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  const type = answer.headers.get("content-type");
  if (type) headers["Content-Type"] = type;
  const retry = answer.headers.get("retry-after");
  if (retry) headers["Retry-After"] = retry;
  res.writeHead(answer.status, headers).end(text);
}

/**
 * Une demande de lien venue d'une carte « Connecter » : `resume` (la conversation, la réponse de la carte, de quoi relancer
 * l'agent) reste ici, le reste part vers orionspace.ai. Un `resume` illisible, ou un service qui ne relance pas : le lien
 * se fait quand même, et l'app relancera l'agent elle-même.
 */
function withoutResume(body: Buffer): { body: Buffer; toolkit: string; resume: ResumeRequest | null } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !("resume" in parsed)) return null;
  const { resume, ...forwarded } = parsed as Record<string, unknown>;
  let request: ResumeRequest | null = null;
  if (appsResumeAvailable()) {
    try {
      request = validResume(resume, forwarded.alias);
    } catch (e) {
      console.error(`Applications : la reprise d'un lien est ignorée (${(e as Error).message}).`);
    }
  }
  return { body: Buffer.from(JSON.stringify(forwarded)), toolkit: typeof forwarded.toolkit === "string" ? forwarded.toolkit : "", resume: request };
}

/** Le lien est créé : le service le surveille pour relancer l'agent si l'app ne le fait pas. Une erreur ne gêne pas le lien. */
async function watchLink(text: string, toolkit: string, resume: ResumeRequest): Promise<void> {
  try {
    const link = JSON.parse(text) as { id?: unknown; expiresAt?: unknown };
    if (typeof link.id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(link.id)) await noteLink({ id: link.id, expiresAt: link.expiresAt }, toolkit, resume);
  } catch (e) {
    console.error(`Applications : le lien ne sera pas suivi par le service (${(e as Error).message}).`);
  }
}

// ---------------------------------------------------------------- Pour Hermes

/** `/mcp/apps` : le serveur MCP des applications connectées, relayé en flux vers orionspace.ai. */
export async function handleAppsMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!tokenMatches(req.headers.authorization)) {
    res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
    return;
  }
  if (!appsAvailable()) throw new HttpError(503, "Ce serveur n'est pas encore relié aux applications.", "unavailable");
  if (req.method !== "POST" && req.method !== "GET" && req.method !== "DELETE") return void res.writeHead(405, { Allow: "POST, GET, DELETE" }).end();

  const headers: Record<string, string> = {};
  for (const name of MCP_REQUEST_HEADERS) {
    const value = req.headers[name];
    if (typeof value === "string") headers[name] = value;
  }
  const body = req.method === "POST" ? await raw(req, MAX_MCP_BODY) : undefined;
  // Hermes s'en va (réponse abandonnée, gateway arrêté) : orionspace.ai n'a plus à répondre.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), MCP_TIMEOUT_MS);
  res.on("close", () => {
    clearTimeout(timer);
    abort.abort();
  });

  // Les niveaux de confiance (ticket 7, access.ts) : une lecture ou une modification que le niveau de l'agent ne laisse
  // pas passer attend la réponse de l'utilisateur ; refusée, ou sans réponse à temps, l'agent l'apprend sans rien faire.
  const refused = body && trustAvailable() ? await guardApps(body.toString("utf8"), abort.signal) : null;
  if (refused !== null) {
    clearTimeout(timer);
    if (!res.writableEnded && !res.destroyed) res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(refused);
    return;
  }

  // Un envoi au nom de l'utilisateur : retenu jusqu'à son feu vert (sends.ts), puis fait tel quel, ou pas du tout.
  const held = body && sendsAvailable() ? heldCall(body.toString("utf8")) : null;
  if (body && held) {
    const answer = await hold(
      body.toString("utf8"),
      held,
      async () => {
        const up = await upstream("/mcp", { method: "POST", headers, body }, MCP_TIMEOUT_MS);
        if (up.status === 401) throw keyRejected();
        // Pas de compte connecté, ou sa connexion a expiré : l'agent apprend quelle carte écrire (connectHints.ts).
        const text = up.ok ? await withConnectHints(held.tools, await up.text()) : await up.text();
        return { status: up.status, text, type: up.headers.get("content-type") ?? "application/json" };
      },
      abort.signal,
    );
    clearTimeout(timer);
    if (!res.writableEnded && !res.destroyed) res.writeHead(answer.status, { "Content-Type": answer.type, "Cache-Control": "no-store" }).end(answer.text);
    return;
  }
  const answer = await upstream("/mcp", { method: req.method, headers, body, signal: abort.signal }, MCP_TIMEOUT_MS);
  if (answer.status === 401) throw keyRejected();
  const out: Record<string, string> = { "Cache-Control": "no-store" };
  for (const name of MCP_RESPONSE_HEADERS) {
    const value = answer.headers.get(name);
    if (value) out[name] = value;
  }
  // Un appel des outils : la réponse entière. Une lecture en fait une vue (appviews.ts, ticket 34) ; un échec faute de
  // compte connecté, ou de connexion expirée, apprend à l'agent quelle carte écrire (connectHints.ts).
  const executed = body && answer.ok ? executedTools(body.toString("utf8")) : null;
  if (body && executed) {
    const reading = readingCall(body.toString("utf8"));
    const answered = await answer.text();
    const text = await withConnectHints(executed, reading ? await withViews(reading, answered) : answered);
    clearTimeout(timer);
    if (!res.writableEnded && !res.destroyed) res.writeHead(answer.status, out).end(text);
    return;
  }
  res.writeHead(answer.status, out);
  res.flushHeaders();
  if (!answer.body) return void res.end();
  await new Promise<void>((resolve) => {
    const stream = Readable.fromWeb(answer.body as ReadableStream);
    stream.on("error", () => {
      res.destroy();
      resolve();
    });
    stream.on("end", () => resolve());
    stream.pipe(res);
  });
  clearTimeout(timer);
}
