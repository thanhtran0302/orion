/**
 * Le relais vers Hermes : ce qui n'est ni `/orion/…` ni `/mcp/…` arrive ici (Caddy et nginx envoient tout au service).
 * Seules passent les routes dont les apps se servent (`ROUTES`) : les runs et leur flux SSE, l'arrêt, les feux verts,
 * les réponses aux questions, les messages en cours de run, les messages et la suppression d'une session, et de quoi
 * lire le modèle (pour les coûts). Tout le reste de l'API de Hermes (configuration, changement de modèle, tâches
 * planifiées, sessions des autres canaux, contrôle du navigateur…) répond 404, comme une route qui n'existe pas.
 *
 * - La clé d'un appareil est remplacée par celle de Hermes, ou du profil (`upstreamKey`, auth.ts) : elle n'arrive
 *   jamais chez Hermes. La clé de Hermes d'une app d'avant les comptes passe telle quelle (si ACCEPT_HERMES_KEY le
 *   permet), et Hermes la vérifie, comme avant.
 * - `POST /v1/runs` est relu et nettoyé (guard.ts) : l'entrée, la session et la consigne, précédée des règles de la
 *   plateforme. Le reste passe sans tampon, dans les deux sens, 10 Mo par requête au plus (la limite de Hermes).
 * - `/v1/health` répond sans clé (le bouton « Tester »), sans la version de Hermes.
 * - Le chemin relayé est celui que le service a lu et vérifié (`..` résolus), pas celui de la requête.
 */
import { request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { upstreamKey } from "./auth.ts";
import { HttpError } from "./errors.ts";
import { cleanRun } from "./guard.ts";
import { HERMES_URL } from "./hermes/api.ts";

const MAX_BODY = 10 * 1024 * 1024;
const TARGET = new URL(HERMES_URL);
/** Ce qui ne vaut que pour une connexion, et la clé : jamais transmis tel quel. */
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authorization", "proxy-authenticate", "te", "trailer", "transfer-encoding", "upgrade", "expect", "authorization"]);
/** Ce que Hermes dit de lui-même dans ses en-têtes : il ne sort pas. */
const REVEALING = new Set(["server", "x-powered-by", "x-hermes-version"]);

/** Un identifiant de run ou de session : ni `/`, ni `%`, ni `.` au début. */
const ID = "[A-Za-z0-9_][A-Za-z0-9_.:-]{0,199}";
/** Le nom d'un profil dédié, comme dans server.ts. */
const PROFILE = /^\/p\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})(\/.*)$/;
/** Les routes de Hermes dont les apps se servent (apps/desktop/src/main/hermes.ts), et rien d'autre. */
const ROUTES: [string, RegExp][] = [
  ["GET", /^\/v1\/(?:capabilities|models|toolsets)$/],
  ["GET", /^\/api\/model\/options$/],
  ["POST", /^\/v1\/runs$/],
  ["GET", new RegExp(`^/v1/runs/${ID}(?:/events)?$`)],
  ["POST", new RegExp(`^/v1/runs/${ID}/(?:stop|approval|clarify|steer)$`)],
  ["GET", new RegExp(`^/api/sessions/${ID}/messages$`)],
  // Une session (pas la liste) : son `model` dit si un moteur de secours a répondu (engines.ts côté app).
  ["GET", new RegExp(`^/api/sessions/${ID}$`)],
  ["DELETE", new RegExp(`^/api/sessions/${ID}$`)],
];

/** Une requête pour Hermes, d'après son chemin : le profil visé, la route sans lui, et si les apps s'en servent. */
function route(method: string, path: string): { profile?: string; rest: string; health: boolean; allowed: boolean } {
  const scoped = PROFILE.exec(path);
  const rest = scoped ? scoped[2] : path;
  const health = method === "GET" && rest === "/v1/health";
  const allowed = !(path.startsWith("/p/") && !scoped) && ROUTES.some(([m, pattern]) => m === method && pattern.test(rest));
  return { profile: scoped?.[1], rest, health, allowed };
}

function headersOf(source: IncomingMessage["headers"]): OutgoingHttpHeaders {
  const drop = new Set([...HOP, ...REVEALING, ...String(source.connection ?? "").toLowerCase().split(",").map((h) => h.trim())]);
  const headers: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(source)) if (value !== undefined && !drop.has(name)) headers[name] = value;
  return headers;
}

/** Le corps entier d'une requête, en JSON (`POST /v1/runs` seulement). */
async function json(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "Envoi trop gros (10 Mo au plus).");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Demande invalide pour l'agent.");
  }
}

/**
 * Le temps laissé à Hermes pour `/v1/health` : sous les 30 s de l'app, assez pour un Hermes lent pendant une tâche
 * lourde, qui ne doit pas faire passer la pastille de l'app à « Injoignable ».
 */
const HEALTH_TIMEOUT_MS = Number(process.env.HEALTH_TIMEOUT_MS ?? 25_000);

/** `/v1/health` : l'agent répond ou non, sans rien dire de plus. Un échec est noté dans le journal du service. */
async function health(res: ServerResponse, path: string): Promise<void> {
  const started = Date.now();
  const answer = await fetch(TARGET.origin + TARGET.pathname.replace(/\/+$/, "") + path, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) }).catch(() => null);
  if (!answer?.ok) {
    console.warn(`${path} : Hermes ${answer ? `a répondu ${answer.status}` : "n'a pas répondu"} (${Date.now() - started} ms)`);
    throw new HttpError(503, "Ton agent ne répond pas pour le moment.", "hermes_unavailable");
  }
  res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify({ status: "ok" }));
}

/** Relaie la requête vers Hermes et sa réponse vers l'app, au fil de l'eau. */
export async function proxy(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const method = req.method ?? "GET";
  const { profile, rest, health: isHealth, allowed } = route(method, path);
  if (isHealth) return health(res, path);
  // La clé d'abord : sans elle, aucune route ne se laisse deviner.
  const key = await upstreamKey(req, allowed ? profile : undefined);
  if (!allowed) throw new HttpError(404, "Introuvable.");
  if (Number(req.headers["content-length"] ?? 0) > MAX_BODY) throw new HttpError(413, "Envoi trop gros (10 Mo au plus).");

  const headers = headersOf(req.headers);
  headers.authorization = `Bearer ${key}`;
  // Les règles d'après le profil : celles de l'agent Dev pour le profil des projets (guard.ts).
  const run = method === "POST" && rest === "/v1/runs" ? Buffer.from(JSON.stringify(cleanRun(await json(req), profile))) : null;
  if (run) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(run.length);
  }
  const search = new URL(req.url ?? "/", "http://localhost").search;
  const send = TARGET.protocol === "https:" ? httpsRequest : httpRequest;
  // Une connexion par requête : Hermes est sur la machine, et une connexion gardée qu'il aurait fermée ferait échouer la suivante.
  const upstream = send({ protocol: TARGET.protocol, hostname: TARGET.hostname, port: TARGET.port, method, path: TARGET.pathname.replace(/\/+$/, "") + path + search, headers, agent: false });

  return new Promise<void>((resolve, reject) => {
    let size = 0;
    let tooBig = false;
    if (run) upstream.end(run);
    else {
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= MAX_BODY || tooBig) return;
        tooBig = true;
        req.unpipe(upstream);
        upstream.destroy(new Error("envoi trop gros"));
      });
      req.pipe(upstream);
    }

    upstream.on("response", (answer) => {
      res.writeHead(answer.statusCode ?? 502, headersOf(answer.headers));
      res.flushHeaders();
      answer.pipe(res);
      answer.on("end", () => resolve());
      answer.on("error", () => {
        res.destroy();
        resolve();
      });
    });
    upstream.on("error", () => {
      if (tooBig) reject(new HttpError(413, "Envoi trop gros (10 Mo au plus)."));
      else if (!res.headersSent) reject(new HttpError(503, "Ton agent ne répond pas pour le moment.", "hermes_unavailable"));
      else {
        res.destroy();
        resolve();
      }
    });
    // L'app s'en va (flux fermé, app quittée) : Hermes n'a plus à envoyer.
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
      resolve();
    });
  });
}
