/**
 * Qui entre, et avec quelle clé le service parle à Hermes (docs/comptes.md).
 *
 * - **Les clés d'appareil** (`ord_…`, 32 octets au hasard) : une par appareil, dont seule l'empreinte SHA-256 est gardée
 *   (table devices). Une clé acceptée l'est une minute sans relire la base : un appareil déconnecté par `device-key.ts`
 *   ne passe plus au bout d'une minute au plus (tout de suite par `DELETE /orion/v1/devices/<id>`).
 * - **La clé de Hermes venue de l'extérieur** (les apps d'avant les comptes, l'auto-hébergement) : acceptée tant que
 *   ACCEPT_HERMES_KEY n'est pas `false`, et vérifiée par Hermes comme avant.
 * - **Les attestations d'orionspace.ai** (`POST /orion/v1/auth/device`) : un JWT ES256, vérifié avec les clés publiques
 *   d'ACCOUNT_ISSUER (`/.well-known/jwks.json`, gardées une heure, relues pour une clé inconnue), pour ce serveur
 *   (ACCOUNT_SERVER_ID) et son propriétaire (ACCOUNT_OWNER), une seule fois (table assertions).
 * - **Les clés que le service présente à Hermes** : la sienne (HERMES_API_KEY) et celles des profils dédiés (table
 *   profiles, envoyées une fois par l'app). Celles qu'envoient encore les apps d'avant ne servent qu'en secours.
 */
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, type KeyObject } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { addDevice, deviceByHash, profileKeyOf, touchDevice, useAssertion, type Device } from "./db.ts";
import { HttpError } from "./errors.ts";
import { keyCheck } from "./hermes/api.ts";

const HERMES_KEY = process.env.HERMES_API_KEY ?? "";
const ACCEPT_HERMES_KEY = (process.env.ACCEPT_HERMES_KEY ?? "").toLowerCase() !== "false";
const ISSUER = (process.env.ACCOUNT_ISSUER ?? "").replace(/\/+$/, "");
const SERVER_ID = process.env.ACCOUNT_SERVER_ID ?? "";
const OWNER = process.env.ACCOUNT_OWNER ?? "";

/** Une clé d'appareil acceptée l'est une minute sans relire la base. */
const KNOWN_MS = Number(process.env.DEVICE_KNOWN_MS ?? 60_000);
/** La dernière visite d'un appareil avance au plus une fois par minute. */
const SEEN_MS = 60_000;
/** Une clé de Hermes acceptée par Hermes l'est pendant 5 minutes, sans lui redemander. */
const TRUST_MS = 5 * 60_000;
/** Les clés publiques d'orionspace.ai sont gardées une heure. */
const JWKS_MS = 3600_000;
/** La marge pour l'horloge, sur l'expiration d'une attestation (en secondes, comme dans le JWT). */
const LEEWAY_S = 30;
/** Au plus 10 inscriptions d'appareil tentées par minute. */
const ATTEMPTS = Number(process.env.AUTH_PER_MINUTE ?? 10);

const DEVICE_KEY = /^ord_[A-Za-z0-9_-]{43}$/;

const accounts = loadAccounts();

function loadAccounts(): boolean {
  if (!ISSUER && !SERVER_ID && !OWNER) return false;
  if (!ISSUER || !SERVER_ID || !OWNER) {
    console.error("Comptes : ACCOUNT_ISSUER, ACCOUNT_SERVER_ID et ACCOUNT_OWNER vont ensemble. Inscription des appareils désactivée.");
    return false;
  }
  if (!HERMES_KEY) {
    console.error("Comptes : HERMES_API_KEY manque, une clé d'appareil ne mènerait nulle part. Inscription des appareils désactivée.");
    return false;
  }
  return true;
}

/** Les clés d'appareil marchent partout : le service a la clé de Hermes pour relayer leurs requêtes. */
export function devicesAvailable(): boolean {
  return HERMES_KEY !== "";
}

/**
 * Se connecter avec la clé de Hermes (`POST /orion/v1/auth/key`, l'auto-hébergement sans compte) : l'adresse du serveur
 * et API_SERVER_KEY, une seule fois, contre une clé d'appareil. Possible tant que HERMES_API_KEY est là, sauf
 * KEY_SIGNIN=false. Indépendant d'ACCEPT_HERMES_KEY : la clé de Hermes ne sert qu'à l'inscription, jamais aux requêtes.
 */
export function keySignInAvailable(): boolean {
  return HERMES_KEY !== "" && (process.env.KEY_SIGNIN ?? "").toLowerCase() !== "false";
}

/** La clé donnée est-elle celle de Hermes (HERMES_API_KEY) ? */
export function isHermesKey(key: string): boolean {
  return HERMES_KEY !== "" && same(key, HERMES_KEY);
}

/** Ce serveur est relié à un compte d'orionspace.ai : un appareil peut s'y inscrire avec une attestation. */
export function accountsAvailable(): boolean {
  return accounts;
}

const digest = (key: string) => createHash("sha256").update(key).digest("hex");

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function bearer(req: IncomingMessage): string {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
  if (!token) throw new HttpError(401, "Clé manquante.", "missing_key");
  return token;
}

const isDeviceKey = (token: string) => token.startsWith("ord_");

// ---------------------------------------------------------------- Les clés d'appareil

const known = new Map<string, { device: Device; until: number }>();

/** L'appareil de cette clé `ord_…`, s'il n'a pas été déconnecté. */
async function deviceOf(key: string): Promise<Device> {
  const hash = digest(key);
  const cached = known.get(hash);
  let device = cached && cached.until > Date.now() ? cached.device : undefined;
  if (!device) {
    device = DEVICE_KEY.test(key) ? await deviceByHash(hash) : undefined;
    if (!device) {
      known.delete(hash);
      throw new HttpError(401, "Ta connexion n'est plus valable : reconnecte-toi.", "invalid_key");
    }
    known.set(hash, { device, until: Date.now() + KNOWN_MS });
  }
  if (device.revokedAt !== null) throw new HttpError(401, "Cet appareil a été déconnecté.", "device_revoked");
  await seen(device);
  return device;
}

async function seen(device: Device): Promise<void> {
  const now = Date.now();
  if (now - device.lastSeenAt < SEEN_MS) return;
  device.lastSeenAt = now;
  await touchDevice(device.id, now).catch((e: unknown) => console.error(`Appareil ${device.id} :`, e));
}

/** Un appareil vient d'être déconnecté par le service : sa clé ne passe plus, tout de suite. */
export function forget(id: string): void {
  for (const [hash, entry] of known) if (entry.device.id === id) known.delete(hash);
}

/**
 * Une nouvelle clé d'appareil : la clé, à donner une seule fois, et l'appareil, gardé avec son empreinte. Le même
 * `device` qui se réinscrit perd sa clé d'avant.
 */
export async function newDevice(input: { name: string; platform: string | null; device: string | null }): Promise<{ device: Device; key: string }> {
  const key = `ord_${randomBytes(32).toString("base64url")}`;
  const { device, replaced } = await addDevice({ id: `dev_${randomBytes(12).toString("base64url")}`, ...input, keyHash: digest(key) });
  for (const id of replaced) forget(id);
  return { device, key };
}

// ---------------------------------------------------------------- Les requêtes

/**
 * Qui fait la requête : un appareil, ou une app d'avant les comptes avec la clé de Hermes (`token`, qui ne sert à
 * parler à Hermes qu'en secours, si HERMES_API_KEY manque).
 */
export type Caller = { device: Device | null; token?: string };

const trusted = new Map<string, number>();

/** Vérifie la clé d'une requête vers `/orion/v1/…`. */
export async function authorize(req: IncomingMessage): Promise<Caller> {
  const token = bearer(req);
  if (isDeviceKey(token)) return { device: await deviceOf(token) };
  refuseHermesKey();
  if (HERMES_KEY && same(token, HERMES_KEY)) return { device: null, token };
  const hash = digest(token);
  if ((trusted.get(hash) ?? 0) > Date.now()) return { device: null, token };
  let res: { ok: boolean; status: number };
  try {
    res = await keyCheck(token);
  } catch {
    throw new HttpError(503, "Ton serveur ne répond pas : impossible de vérifier la clé.", "hermes_unavailable");
  }
  if (res.status === 401 || res.status === 403) throw new HttpError(401, "Clé refusée par ton serveur.", "invalid_key");
  if (!res.ok) throw new HttpError(503, `Ton serveur a répondu ${res.status} en vérifiant la clé.`, "hermes_unavailable");
  trusted.set(hash, Date.now() + TRUST_MS);
  return { device: null, token };
}

/**
 * La clé à présenter à Hermes pour une requête relayée (proxy.ts), vers un profil ou non : celle que garde le service,
 * pour une clé d'appareil ; la clé de Hermes d'une app d'avant les comptes passe telle quelle, Hermes la vérifie.
 */
export async function upstreamKey(req: IncomingMessage, profile: string | undefined): Promise<string> {
  const token = bearer(req);
  if (!isDeviceKey(token)) {
    refuseHermesKey();
    return token;
  }
  await deviceOf(token);
  return keyFor(profile);
}

function refuseHermesKey(): void {
  if (!ACCEPT_HERMES_KEY) throw new HttpError(401, "Ce serveur n'accepte plus cette clé : connecte-toi avec ton compte.", "hermes_key_refused");
}

// ---------------------------------------------------------------- Les clés de Hermes

/**
 * La clé que le service présente à Hermes : la sienne (HERMES_API_KEY), ou celle du profil dédié (table profiles).
 * `fallback` : celle qu'une app d'avant les comptes a envoyée avec sa requête, en secours seulement.
 */
export async function keyFor(profile: string | undefined, fallback?: string): Promise<string> {
  if (profile) {
    const key = (await profileKeyOf(profile)) ?? fallback;
    if (!key) throw new HttpError(404, `Ce serveur n'a pas la clé du profil « ${profile} » : enregistre-la de nouveau dans Orion.`, "unknown_profile");
    return key;
  }
  const key = HERMES_KEY || fallback;
  if (!key) throw new HttpError(503, "Ce serveur n'est pas encore prêt : réessaie dans un instant.", "hermes_key_missing");
  return key;
}

/** Essaie la clé d'un profil dédié auprès de Hermes, avant de la garder. */
export async function checkProfileKey(profile: string, key: string): Promise<void> {
  let res: { ok: boolean; status: number };
  try {
    res = await keyCheck(key, profile);
  } catch {
    throw new HttpError(503, "Ton serveur ne répond pas : impossible de vérifier la clé du profil.", "hermes_unavailable");
  }
  if ([401, 403, 404].includes(res.status)) throw new HttpError(400, `Ton serveur refuse cette clé pour le profil « ${profile} ».`, "invalid_profile_key");
  if (!res.ok) throw new HttpError(503, `Ton serveur a répondu ${res.status} en vérifiant la clé du profil.`, "hermes_unavailable");
}

// ---------------------------------------------------------------- Les attestations d'orionspace.ai

const attempts: number[] = [];

/** Une inscription tentée de plus. Renvoie dans combien de secondes réessayer, au-delà de la limite ; sinon null. */
export function attempt(): number | null {
  const now = Date.now();
  while (attempts.length > 0 && now - attempts[0] >= 60_000) attempts.shift();
  if (attempts.length >= ATTEMPTS) return Math.max(1, Math.ceil((attempts[0] + 60_000 - now) / 1000));
  attempts.push(now);
  return null;
}

export type Assertion = { sub: string; email?: string; jti: string };

/** Un refus vague pour l'app ; la vraie raison va au journal. */
function refused(reason: string): HttpError {
  console.error(`Inscription d'un appareil refusée : ${reason}.`);
  return new HttpError(401, "Ton serveur a refusé la connexion. Reconnecte-toi.", "invalid_assertion");
}

function decode(part: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Vérifie une attestation d'orionspace.ai : signature, `iss`, `aud`, `exp`, `sub`, puis `jti` jamais vu. */
export async function verifyAssertion(token: string): Promise<Assertion> {
  const parts = token.split(".");
  if (parts.length !== 3) throw refused("ce n'est pas un JWT");
  const [head, body, signature] = parts;
  const header = decode(head);
  if (header?.alg !== "ES256") throw refused(`algorithme ${JSON.stringify(header?.alg)}`);
  if (typeof header.kid !== "string" || !header.kid) throw refused("pas de kid");
  const key = await publicKey(header.kid);
  const sig = Buffer.from(signature, "base64url");
  if (sig.length !== 64 || !verify("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" }, sig)) throw refused("signature invalide");

  const claims = decode(body);
  if (!claims) throw refused("contenu illisible");
  const now = Date.now() / 1000;
  const iss = typeof claims.iss === "string" ? claims.iss.replace(/\/+$/, "") : claims.iss;
  if (iss !== ISSUER) throw refused(`iss ${JSON.stringify(claims.iss)}`);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(SERVER_ID)) throw refused(`aud ${JSON.stringify(claims.aud)}, ce serveur est ${SERVER_ID}`);
  if (typeof claims.exp !== "number" || claims.exp + LEEWAY_S < now) throw refused(`expirée (exp ${JSON.stringify(claims.exp)})`);
  if (typeof claims.nbf === "number" && claims.nbf - LEEWAY_S > now) throw refused(`pas encore valable (nbf ${claims.nbf})`);
  if (claims.sub !== OWNER) throw refused(`sub ${JSON.stringify(claims.sub)}, le propriétaire est ${OWNER}`);
  if (typeof claims.jti !== "string" || !claims.jti || claims.jti.length > 200) throw refused("pas de jti");
  if (!(await useAssertion(claims.jti, (claims.exp + LEEWAY_S) * 1000))) throw refused(`jti ${claims.jti} déjà vu`);
  return { sub: claims.sub, jti: claims.jti, ...(typeof claims.email === "string" ? { email: claims.email } : {}) };
}

let jwks: { keys: Map<string, KeyObject>; at: number } | null = null;

/** La clé publique `kid` d'orionspace.ai : en cache une heure, relue si elle est inconnue (changement de clé). */
async function publicKey(kid: string): Promise<KeyObject> {
  let reached = true;
  if (!jwks || Date.now() - jwks.at >= JWKS_MS || !jwks.keys.has(kid)) reached = await loadJwks();
  const key = jwks?.keys.get(kid);
  if (key) return key;
  if (!reached) throw new HttpError(503, "Le service des comptes ne répond pas : réessaie dans un instant.", "issuer_unavailable");
  throw refused(`clé de signature inconnue (kid ${kid})`);
}

/** Relit les clés publiques. false : injoignables (celles d'avant restent en cache). */
async function loadJwks(): Promise<boolean> {
  try {
    const res = await fetch(`${ISSUER}/.well-known/jwks.json`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`réponse ${res.status}`);
    const data = (await res.json()) as { keys?: Record<string, unknown>[] };
    const keys = new Map<string, KeyObject>();
    for (const jwk of Array.isArray(data.keys) ? data.keys : []) {
      const ok = jwk.kty === "EC" && jwk.crv === "P-256" && typeof jwk.kid === "string" && (jwk.alg ?? "ES256") === "ES256" && (jwk.use ?? "sig") === "sig";
      if (!ok) continue;
      try {
        keys.set(jwk.kid as string, createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x as string, y: jwk.y as string }, format: "jwk" }));
      } catch {
        /* clé illisible : ignorée */
      }
    }
    jwks = { keys, at: Date.now() };
    return true;
  } catch (e) {
    console.error(`Comptes : les clés publiques de ${ISSUER} sont injoignables (${(e as Error).message}).`);
    return false;
  }
}
