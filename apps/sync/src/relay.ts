/**
 * Le relais des notifications : sur le serveur qui a la clé APNs (celui de l'éditeur d'Orion), les serveurs des
 * clients envoient leurs notifications ici (push.ts, PUSH_RELAY_URL), et le relais les passe à Apple.
 *
 *   POST /orion/v1/relay/push   { token, environment, payload, id } : une notification pour un appareil
 *
 * Chaque client a sa clé (`scripts/relay-key.ts`), dont seule l'empreinte est gardée. Le relais ne garde ni les jetons
 * ni le contenu des notifications : il répond ce qu'a répondu Apple, et le client tient sa liste d'appareils.
 */
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { countRelayed, relayClientByHash } from "./db.ts";
import { apnsKeyLoaded, sendApns, type Environment } from "./push.ts";

/** Au plus 120 notifications par minute et par client : de quoi prévenir, pas de quoi inonder. */
const PER_MINUTE = Number(process.env.RELAY_PER_MINUTE ?? 120);
/** Apple refuse une notification de plus de 4 Ko. */
const MAX_PAYLOAD = 4096;
/** Une clé reconnue l'est pendant une minute sans relire la base ; une clé retirée cesse donc de marcher en une minute. */
const KNOWN_MS = Number(process.env.RELAY_KNOWN_MS ?? 60_000);

export class RelayError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const known = new Map<string, { name: string; until: number }>();
const windows = new Map<string, { start: number; count: number }>();

async function client(req: IncomingMessage): Promise<string> {
  const key = /^Bearer (orr_[A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization ?? "")?.[1];
  if (!key) throw new RelayError(401, "Clé de relais manquante.");
  const hash = createHash("sha256").update(key).digest("hex");
  const cached = known.get(hash);
  if (cached && cached.until > Date.now()) return cached.name;
  const name = await relayClientByHash(hash);
  if (!name) throw new RelayError(401, "Clé de relais inconnue.");
  known.set(hash, { name, until: Date.now() + KNOWN_MS });
  return name;
}

function allow(name: string): boolean {
  const now = Date.now();
  const w = windows.get(name);
  if (!w || now - w.start >= 60_000) {
    windows.set(name, { start: now, count: 1 });
    return true;
  }
  return ++w.count <= PER_MINUTE;
}

export async function handleRelay(req: IncomingMessage, res: ServerResponse, read: () => Promise<unknown>): Promise<void> {
  const reply = (status: number, data: unknown) => res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(data));
  if (req.method !== "POST") throw new RelayError(405, "POST seulement.");
  if (!apnsKeyLoaded()) throw new RelayError(404, "Ce serveur n'a pas de clé APNs : il ne relaie pas de notifications.");
  const name = await client(req);
  if (!allow(name)) throw new RelayError(429, "Trop de notifications en une minute.");
  const { token, environment, payload, id } = ((await read()) ?? {}) as Record<string, unknown>;
  const valid =
    typeof token === "string" &&
    /^[0-9a-f]{32,200}$/i.test(token) &&
    (environment === null || environment === undefined || environment === "production" || environment === "sandbox") &&
    payload !== null &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    Buffer.byteLength(JSON.stringify(payload)) <= MAX_PAYLOAD &&
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= 64;
  if (!valid) throw new RelayError(400, "Notification invalide.");
  const sent = await sendApns(token as string, (environment as Environment | null | undefined) ?? null, payload, id as string);
  if (sent.ok) void countRelayed(name, 1).catch(() => {});
  else if (!sent.gone) console.error(`Relais : ${sent.reason} (client ${name}).`);
  reply(200, sent);
}
