/**
 * Les notifications sur iPhone et iPad, par APNs (le service de notifications d'Apple) : le service prévient quand une
 * réponse est prête, ou qu'un agent attend un feu vert ou pose une question, même app fermée. Hermes n'en envoie pas.
 *
 * - Chaque iPhone ou iPad donne son jeton APNs (`/push/register`), gardé dans la table push_devices (db.ts). Un appareil
 *   déconnecté (sa clé `ord_…` coupée, auth.ts) n'y est plus.
 * - Rien ne part tant qu'Orion est au premier plan sur un de tes appareils (`/presence`, il y a moins de 90 s) :
 *   l'app le montre déjà.
 * - La clé APNs (.p8, APNS_KEY_FILE) signe un jeton JWT (ES256), renouvelé toutes les 50 minutes. Elle reste ici.
 * - L'environnement d'un jeton (production pour TestFlight, sandbox pour un build installé depuis Xcode) se découvre
 *   au premier envoi : production d'abord, sandbox si Apple ne connaît pas le jeton.
 * - Sans clé APNs, un serveur peut passer par le relais d'un autre (PUSH_RELAY_URL, PUSH_RELAY_KEY) : le serveur de
 *   l'éditeur de l'app, seul à détenir la clé (relay.ts). Il ne garde rien ; la liste des appareils reste ici.
 * Ce que dit la notification (le nom de l'agent, le début de sa réponse) passe par les serveurs d'Apple.
 * Un feu vert ou un envoi retenu arrive avec des boutons (actions.ts) : une fois réglé, la notification est remplacée,
 * sans son, sur les appareils qui l'avaient reçue (`notifySettled`).
 */
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect, constants, type ClientHttp2Session, type ClientHttp2Stream } from "node:http2";
import { dropPushDevice, dropPushToken, pushDevices, putPushDevice, setPushEnvironment, type PushDevice } from "./db.ts";

const KEY_FILE = process.env.APNS_KEY_FILE ?? "";
const KEY_ID = process.env.APNS_KEY_ID ?? "";
const TEAM_ID = process.env.APNS_TEAM_ID ?? "";
const TOPIC = process.env.APNS_TOPIC ?? "io.github.thanhtran0302.orion";
/** Les adresses d'Apple ; les tests les remplacent par un faux APNs. */
const HOSTS = {
  production: process.env.APNS_URL ?? "https://api.push.apple.com",
  sandbox: process.env.APNS_SANDBOX_URL ?? "https://api.sandbox.push.apple.com",
} as const;
export type Environment = keyof typeof HOSTS;
const RELAY_URL = (process.env.PUSH_RELAY_URL ?? "").replace(/\/+$/, "");
const RELAY_KEY = process.env.PUSH_RELAY_KEY ?? "";

/** Un appareil au premier plan l'est encore 90 s après son dernier signe (les apps en envoient un par minute). */
const PRESENCE_MS = 90_000;
const JWT_MS = 50 * 60_000;
const BODY_MAX = 180;

const key = loadKey();

function loadKey(): KeyObject | null {
  if (!KEY_FILE && !KEY_ID && !TEAM_ID) return null;
  if (!KEY_FILE || !KEY_ID || !TEAM_ID) {
    console.error("Notifications : APNS_KEY_FILE, APNS_KEY_ID et APNS_TEAM_ID vont ensemble. Notifications désactivées.");
    return null;
  }
  try {
    return createPrivateKey(readFileSync(KEY_FILE, "utf8"));
  } catch (e) {
    console.error(`Notifications : clé APNs illisible (${KEY_FILE}) : ${(e as Error).message}. Notifications désactivées.`);
    return null;
  }
}

/** Le serveur sait envoyer des notifications : avec sa clé APNs, ou par un relais. */
export function pushAvailable(): boolean {
  return key !== null || relayed();
}

/** Les notifications partent par le relais (pas de clé APNs ici). */
function relayed(): boolean {
  return key === null && Boolean(RELAY_URL && RELAY_KEY);
}

/** Ce serveur a la clé APNs : il peut servir de relais (relay.ts). */
export function apnsKeyLoaded(): boolean {
  return key !== null;
}

// ---------------------------------------------------------------- Appareils

export async function registerDevice(device: string, token: string, platform: string): Promise<void> {
  await putPushDevice(device, token, platform);
}

export async function unregisterDevice(device: string): Promise<void> {
  await dropPushDevice(device);
}

const presence = new Map<string, number>();

/** Un appareil dit s'il est au premier plan (fenêtre active sur le Mac, app ouverte sur l'iPhone). */
export function setPresence(device: string, foreground: boolean): void {
  if (foreground) presence.set(device, Date.now());
  else presence.delete(device);
}

/** Orion est au premier plan sur cet appareil (il l'a dit il y a moins de 90 s). */
export function inForeground(device: string): boolean {
  const at = presence.get(device);
  return at !== undefined && Date.now() - at < PRESENCE_MS;
}

function someoneLooking(): boolean {
  const now = Date.now();
  for (const [device, at] of presence) {
    if (now - at < PRESENCE_MS) return true;
    presence.delete(device);
  }
  return false;
}

// ---------------------------------------------------------------- Prévenir

/**
 * Ce qu'on annonce. `id` : une seule notification par id (une réponse, une demande), qui remplace la précédente
 * sur l'iPhone si elle revient. `subtitle` : le nom du groupe. `open` : ce que le toucher ouvre, à la place d'une
 * conversation (« brief » : la page Aujourd'hui, brief.ts).
 * Les boutons (actions.ts, ticket 8) : `category` (`aps.category`, les boutons qu'iOS montre, enregistrés par l'app) et
 * `action` (la référence que l'app renvoie avec sa clé). `passive` : sans son ni vibration, l'écran ne s'allume pas.
 * `collapse` : l'`apns-collapse-id`, quand une notification doit remplacer les précédentes au lieu de s'y ajouter (les
 * envois partis sans fenêtre, regroupés par conversation, ticket 42) ; sinon `id`.
 */
export type Alert = {
  id: string;
  conversationId?: string;
  open?: "brief";
  title: string;
  subtitle?: string;
  body: string;
  category?: string;
  action?: Record<string, unknown>;
  passive?: boolean;
  collapse?: string;
};

const sent = new Set<string>();
/** Les appareils qu'une notification a atteints, par id : seuls eux reçoivent sa notification de remplacement. */
const reached = new Map<string, Set<string>>();

/** Prévient chaque iPhone et iPad, sauf si tu regardes déjà Orion. Ne rejette jamais. */
export async function notify(alert: Alert): Promise<void> {
  if (!pushAvailable() || sent.has(alert.id) || someoneLooking()) return;
  sent.add(alert.id);
  if (sent.size > 2000) sent.delete(sent.values().next().value!);
  const payload = payloadOf(alert);
  try {
    for (const device of await pushDevices()) {
      const delivery = await deliver(device, payload, alert.collapse ?? alert.id);
      if (delivery.ok && alert.action) reachedBy(alert.id).add(device.device);
    }
  } catch (e) {
    console.error("Notifications :", (e as Error).message);
  }
}

function payloadOf(alert: Alert) {
  return {
    aps: {
      alert: { title: alert.title, ...(alert.subtitle ? { subtitle: alert.subtitle } : {}), body: alert.body || "Ouvre la conversation pour voir." },
      ...(alert.passive ? { "interruption-level": "passive" } : { sound: "default" }),
      "thread-id": alert.conversationId ?? alert.open ?? "orion",
      ...(alert.category ? { category: alert.category } : {}),
    },
    ...(alert.conversationId ? { conversationId: alert.conversationId } : {}),
    ...(alert.open ? { open: alert.open } : {}),
    ...(alert.action ? { action: alert.action } : {}),
  };
}

function reachedBy(id: string): Set<string> {
  let devices = reached.get(id);
  if (!devices) {
    reached.set(id, (devices = new Set()));
    if (reached.size > 2000) reached.delete(reached.keys().next().value!);
  }
  return devices;
}

/**
 * La notification de remplacement d'une demande réglée depuis un bouton (« Feu vert donné », « Tu as refusé ») : le
 * même `id` (`apns-collapse-id`), sans son ni boutons, seulement aux appareils qui avaient reçu la demande, même si
 * Orion est au premier plan quelque part. `except` : l'appareil qui a répondu et remplace la sienne lui-même (un rappel,
 * reminders.ts). Ne rejette jamais.
 */
export async function notifySettled(alert: Pick<Alert, "id" | "conversationId" | "title" | "subtitle" | "body">, except?: string): Promise<void> {
  const devices = reached.get(alert.id);
  reached.delete(alert.id);
  if (!pushAvailable() || !devices?.size) return;
  const payload = payloadOf({ ...alert, passive: true });
  try {
    for (const device of await pushDevices()) if (devices.has(device.device) && device.device !== except) await deliver(device, payload, alert.id);
  } catch (e) {
    console.error("Notifications :", (e as Error).message);
  }
}

/**
 * Une alerte de sécurité (« Nouvel appareil connecté ») à chaque iPhone et iPad, sauf `except` (l'appareil concerné),
 * même si Orion est au premier plan. Ne rejette jamais.
 */
export async function announce(alert: { id: string; title: string; body: string }, except?: string): Promise<void> {
  if (!pushAvailable()) return;
  const payload = { aps: { alert: { title: alert.title, body: alert.body }, sound: "default" } };
  try {
    for (const device of await pushDevices()) if (device.device !== except) await deliver(device, payload, alert.id);
  } catch (e) {
    console.error("Notifications :", (e as Error).message);
  }
}

/** Ce qu'Apple a fait d'une notification pour un appareil. */
export type Delivery = { device: string; ok: boolean; environment?: Environment; reason?: string };

/** Une notification d'essai à chaque appareil inscrit, même si Orion est au premier plan (scripts/push-test.ts). */
export async function pushTest(): Promise<Delivery[]> {
  if (!pushAvailable()) throw new Error("Pas de clé APNs (APNS_KEY_FILE, APNS_KEY_ID, APNS_TEAM_ID) ni de relais (PUSH_RELAY_URL, PUSH_RELAY_KEY).");
  const payload = { aps: { alert: { title: "Orion", body: "Les notifications du serveur marchent." }, sound: "default" } };
  const results: Delivery[] = [];
  for (const device of await pushDevices()) results.push(await deliver(device, payload, `essai-${Date.now()}`));
  return results;
}

/** Une notification pour un appareil, puis ce qu'on en retient : son environnement, ou l'oubli de son jeton. */
async function deliver(device: PushDevice, payload: unknown, id: string): Promise<Delivery> {
  const sent = relayed() ? await viaRelay(device.token, device.environment, payload, id) : await sendApns(device.token, device.environment, payload, id);
  if (sent.ok && sent.environment && !device.environment) await setPushEnvironment(device.device, sent.environment);
  if (sent.gone) await dropPushToken(device.token);
  if (!sent.ok && !sent.gone) console.error(`Notifications : ${sent.reason} pour l'appareil ${device.device}.`);
  return { device: device.device, ok: sent.ok, environment: sent.environment, reason: sent.reason };
}

/** Ce qu'a donné un envoi. `gone` : Apple ne connaît plus ce jeton, il ne sert plus. */
export type Sent = { ok: boolean; environment?: Environment; gone?: boolean; reason?: string };

/**
 * Envoie à Apple, sans rien écrire (le relais s'en sert aussi). Environnement inconnu : production d'abord, sandbox
 * si Apple ne connaît pas le jeton.
 */
export async function sendApns(token: string, known: Environment | null, payload: unknown, id: string): Promise<Sent> {
  const tries: Environment[] = known ? [known] : ["production", "sandbox"];
  for (const environment of tries) {
    let res = await post(environment, token, payload, id);
    // Jeton JWT refusé (horloge, clé renouvelée) : un nouveau, une fois.
    if (res.status === 403 && res.reason === "ExpiredProviderToken") {
      cached = null;
      res = await post(environment, token, payload, id);
    }
    if (res.status === 200) return { ok: true, environment };
    if (res.status === 410 || (res.status === 400 && res.reason === "Unregistered")) {
      return { ok: false, environment, gone: true, reason: "jeton oublié par Apple (app supprimée)" };
    }
    // Jeton inconnu de cet environnement : on essaie l'autre ; inconnu des deux, il ne sert plus.
    if (res.status === 400 && res.reason === "BadDeviceToken") continue;
    return { ok: false, environment, reason: `Apple a répondu ${res.status}${res.reason ? ` (${res.reason})` : ""}` };
  }
  return { ok: false, gone: true, reason: "jeton inconnu d'Apple en production comme en sandbox" };
}

/** Envoie par le relais : il répond ce qu'Apple a répondu. */
async function viaRelay(token: string, environment: Environment | null, payload: unknown, id: string): Promise<Sent> {
  try {
    const res = await fetch(`${RELAY_URL}/orion/v1/relay/push`, {
      method: "POST",
      headers: { Authorization: `Bearer ${RELAY_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ token, environment, payload, id: id.slice(0, 64) }),
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<Sent> & { error?: { message?: string } };
    if (!res.ok) return { ok: false, reason: `le relais a répondu ${res.status}${data.error?.message ? ` : ${data.error.message}` : ""}` };
    return { ok: data.ok === true, environment: data.environment, gone: data.gone === true, reason: data.reason };
  } catch (e) {
    return { ok: false, reason: `relais injoignable : ${(e as Error).message}` };
  }
}

/** Le texte d'une réponse en une ligne, sans Markdown ni blocs de l'app (fiches, mémoire…). */
export function plain(text: string): string {
  const flat = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    // Jamais un chemin de l'ordinateur de l'agent : son nom de fichier (apps/desktop/src/shared/paths.ts).
    .replace(/(?<![\w/.:~\\-])(?:~\/|\/(?:home|root|tmp|var|srv|opt|mnt|data|Users|etc|usr|private|workspace|app|Volumes)\/)[^\s"'`<>()[\]{}*|]+/g, (path) => {
      const tail = /[.,;:!?»…]+$/.exec(path)?.[0] ?? "";
      return (path.slice(0, path.length - tail.length).split("/").pop() ?? "") + tail;
    })
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_`|~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > BODY_MAX ? `${flat.slice(0, BODY_MAX - 1)}…` : flat;
}

// ---------------------------------------------------------------- APNs (HTTP/2)

const sessions = new Map<Environment, ClientHttp2Session>();

function session(environment: Environment): ClientHttp2Session {
  const existing = sessions.get(environment);
  if (existing && !existing.closed && !existing.destroyed) return existing;
  const fresh = connect(HOSTS[environment]);
  fresh.on("error", () => sessions.delete(environment));
  fresh.on("close", () => sessions.delete(environment));
  // La connexion reste ouverte pour les envois suivants, sans empêcher le service de s'arrêter.
  fresh.unref();
  sessions.set(environment, fresh);
  return fresh;
}

function post(environment: Environment, token: string, payload: unknown, id: string): Promise<{ status: number; reason?: string }> {
  if (!key) return Promise.resolve({ status: 0, reason: "pas de clé APNs" });
  return new Promise((resolve) => {
    let req: ClientHttp2Stream;
    try {
      req = session(environment).request({
        ":method": "POST",
        ":path": `/3/device/${token}`,
        authorization: `bearer ${jwt()}`,
        "apns-topic": TOPIC,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-collapse-id": id.slice(0, 64),
        "content-type": "application/json",
      });
    } catch (e) {
      return resolve({ status: 0, reason: (e as Error).message });
    }
    let status = 0;
    let body = "";
    req.setEncoding("utf8");
    req.on("response", (headers) => (status = Number(headers[":status"])));
    req.on("data", (chunk: string) => (body += chunk));
    req.on("end", () => {
      let reason: string | undefined;
      try {
        reason = body ? (JSON.parse(body) as { reason?: string }).reason : undefined;
      } catch {
        /* corps illisible */
      }
      resolve({ status, reason });
    });
    req.on("error", (e) => resolve({ status: 0, reason: e.message }));
    req.setTimeout(10_000, () => req.close(constants.NGHTTP2_CANCEL));
    req.end(JSON.stringify(payload));
  });
}

let cached: { token: string; at: number } | null = null;

/** Le jeton d'authentification d'APNs : un JWT signé par la clé .p8 (ES256), valable une heure chez Apple. */
function jwt(): string {
  if (cached && Date.now() - cached.at < JWT_MS) return cached.token;
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "ES256", kid: KEY_ID })}.${part({ iss: TEAM_ID, iat: Math.floor(Date.now() / 1000) })}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key: key!, dsaEncoding: "ieee-p1363" }).toString("base64url");
  cached = { token: `${unsigned}.${signature}`, at: Date.now() };
  return cached.token;
}
