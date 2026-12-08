/**
 * Le compte orionspace.ai et les appareils, côté app : ce que le contrat des comptes (docs/comptes.md, « Le contrat »)
 * demande à orionspace.ai et au service Orion Sync de ton serveur.
 *
 * - Se connecter, sans quitter l'app : orionspace.ai envoie un code à 6 chiffres à l'adresse du client
 *   (`/api/app/code`), puis l'échange contre l'adresse de son serveur et une attestation (`/api/app/verify`). L'app
 *   vérifie que le serveur connaît les comptes (`accounts` dans `/orion/v1/health`), puis y inscrit cet appareil
 *   (`/orion/v1/auth/device`), qui reçoit sa clé `ord_…`.
 * - Les appareils connectés (`/orion/v1/devices`), et les clés des profils dédiés, gardées par le serveur.
 * - Les applications connectées (`/orion/v1/apps/…`, docs/connecteurs.md) : Gmail, Slack, Notion… Composio garde leurs
 *   jetons, derrière orionspace.ai ; l'app ne parle qu'à son serveur, sans passer par l'agent. Plusieurs comptes par
 *   application, chacun avec un nom (« Perso », « Travail ») que l'agent utilise pour choisir.
 * - Une clé refusée (`device_revoked`, `invalid_key`) : le message à afficher sur la page de connexion.
 *
 * Rien ici ne dépend d'Electron : test/account.test.ts le fait tourner contre un faux orionspace.ai et un faux
 * Orion Sync (test/fakes.ts).
 */
import type { CatalogApp, ConnectedApp, ConnectedDevice } from "../shared/types";

/** orionspace.ai, à l'adresse `compte.orionspace.app`. `ORION_ACCOUNT_URL` la remplace en développement. */
const ACCOUNT_URL = "https://compte.orionspace.app";
const TIMEOUT_MS = 30_000;

const UNREACHABLE_ACCOUNT = "Orion can't reach the sign-in service. Check your internet connection.";
const UNREACHABLE_SERVER = "Your server isn't responding right now. Try again in a moment.";

/** Les refus de clé qui déconnectent cet appareil, avec le texte que le contrat leur donne. */
const SIGNED_OUT: Record<string, string> = {
  invalid_key: "Your sign-in is no longer valid.",
  device_revoked: "This device was signed out.",
};

/** Quand le serveur ne donne pas de message (un relais qui répond en HTML, par exemple). */
const MESSAGES: Record<string, string> = {
  invalid_code: "This code doesn't work. Check it, or ask for a new one.",
  server_pending: "We're getting your server ready.",
  rate_limited: "Too many attempts at once. Try again in a few minutes.",
  unavailable: "The sign-in service isn't responding right now. Try again in a moment.",
  invalid_assertion: "Your server refused the sign-in. Sign in again.",
  accounts_disabled: "Your server isn't ready for accounts yet.",
  issuer_unavailable: "Your server can't verify your sign-in right now. Try again in a moment.",
  invalid_profile_key: "Your server refused this profile's key.",
};

export function accountUrl(): string {
  return (process.env.ORION_ACCOUNT_URL || ACCOUNT_URL).replace(/\/+$/, "");
}

/**
 * Une erreur du contrat : l'app décide sur `code` (`invalid_code`, `server_pending`…), `message` s'affiche tel quel.
 * `retryAfter` : dans combien de secondes réessayer (`Retry-After`, avec `rate_limited`).
 */
export class AccountError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfter?: number;
  constructor(code: string, message: string, status = 0, retryAfter?: number) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** Le message à afficher si cette réponse déconnecte cet appareil (401 `device_revoked` ou `invalid_key`) ; sinon null. */
export function signedOutBy(status: number, body: string): string | null {
  if (status !== 401) return null;
  try {
    const code = (JSON.parse(body) as { error?: { code?: unknown } }).error?.code;
    return typeof code === "string" && Object.hasOwn(SIGNED_OUT, code) ? SIGNED_OUT[code] : null;
  } catch {
    return null;
  }
}


// ---------------------------------------------------------------- Se connecter

/** Cet appareil : son identifiant de synchro (`deviceId()`, sync.ts), son nom (1 à 60 caractères), sa plateforme. */
export type ThisDevice = { id: string; name: string; platform: "mac" | "ios" | "web" };

export type SignedIn = {
  /** L'adresse de ton serveur, sans `/` final. */
  url: string;
  /** La clé de cet appareil, `ord_…`. */
  key: string;
  device: ConnectedDevice;
  email: string;
};

/** Fait envoyer un code à 6 chiffres à cette adresse (il vaut 10 minutes). Renvoie la date où il expire. */
export async function requestCode(account: string, email: string): Promise<number> {
  const res = await call(`${account}/api/app/code`, json("POST", { email }), "account");
  if (!res.ok) throw await failure(res, "The code couldn't be sent. Try again in a moment.", { invalid_request: "Check your email address." });
  const body = (await res.json().catch(() => null)) as { expiresAt?: unknown } | null;
  return typeof body?.expiresAt === "number" ? body.expiresAt : Date.now() + 10 * 60_000;
}

/** Vérifie le code reçu, puis inscrit cet appareil sur ton serveur, qui lui donne sa clé. */
export async function signIn(account: string, email: string, code: string, device: ThisDevice): Promise<SignedIn> {
  const grant = await verifyCode(account, email, code);
  const url = grant.server.url.replace(/\/+$/, "");
  await requireAccounts(url);
  const registered = await registerDevice(url, grant.assertion, device);
  return { url, key: registered.key, device: registered.device, email: grant.user.email };
}

/**
 * Ton propre serveur, sans compte : son adresse et la clé de Hermes (API_SERVER_KEY). Orion Sync l'échange une fois
 * contre la clé de cet appareil (`/orion/v1/auth/key`) ; l'app ne garde jamais la clé de Hermes.
 */
export async function signInWithKey(address: string, hermesKey: string, device: ThisDevice): Promise<SignedIn> {
  const url = serverUrl(address);
  if (!url) throw new AccountError("invalid_address", "Check the server address, for example https://orion.example.com.");
  const res = await call(`${url}/orion/v1/health`, {}, "server").catch(() => {
    throw new AccountError("server_unreachable", "No server responds at this address. Check it, and that the server is running.");
  });
  const health = (await res.json().catch(() => null)) as { service?: unknown; features?: unknown } | null;
  if (!res.ok || health?.service !== "orion-sync") {
    throw new AccountError("not_orion", "Orion Sync isn't responding at this address. Enter the address of Orion Sync, not Hermes (port 8642).", res.status);
  }
  const features = Array.isArray(health.features) ? health.features : [];
  if (!features.includes("key-signin")) {
    throw new AccountError("outdated", "This server doesn't accept sign-in with the Hermes key: update Orion Sync, or check KEY_SIGNIN and HERMES_API_KEY.");
  }
  const body = { key: hermesKey.trim(), device: device.id, name: device.name.trim().slice(0, 60), platform: device.platform };
  const enrolled = await call(`${url}/orion/v1/auth/key`, json("POST", body), "server");
  if (!enrolled.ok) throw await failure(enrolled, "Your server refused the sign-in.", { wrong_server_key: "This key doesn't match the Hermes key on this server." });
  const registered = (await enrolled.json().catch(() => null)) as { device?: ConnectedDevice; key?: unknown } | null;
  if (typeof registered?.key !== "string" || typeof registered.device?.id !== "string") {
    throw new AccountError("invalid_response", "Your server sent a bad response. Try again in a moment.");
  }
  return { url, key: registered.key, device: registered.device, email: "" };
}

/** « orion.exemple.fr », « https://orion.exemple.fr/ » : l'adresse sans `/` final, en https par défaut. Sinon "". */
export function serverUrl(address: string): string {
  const trimmed = address.trim();
  if (!trimmed) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    if (!parsed.hostname || parsed.search || parsed.hash) return "";
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

type Grant = { user: { id: string; email: string }; server: { id: string; url: string }; assertion: string; expiresAt: number };

/** Le code contre l'adresse de ton serveur et une attestation (2 minutes, pour ce serveur). */
async function verifyCode(account: string, email: string, code: string): Promise<Grant> {
  const res = await call(`${account}/api/app/verify`, json("POST", { email, code }), "account");
  if (!res.ok) throw await failure(res, "Sign-in didn't go through. Try again in a moment.", { invalid_request: "The code has 6 digits." });
  const grant = (await res.json().catch(() => null)) as Grant | null;
  if (!grant || typeof grant.assertion !== "string" || typeof grant.server?.url !== "string" || !/^https?:\/\//i.test(grant.server.url)) {
    throw new AccountError("invalid_response", "Sign-in didn't go through. Try again in a moment.");
  }
  return grant;
}

/** Sans `accounts` dans ce qu'annonce le service, l'app ne s'inscrit pas. */
async function requireAccounts(url: string): Promise<void> {
  const res = await call(`${url}/orion/v1/health`, {}, "server");
  if (res.status >= 500) throw new AccountError("server_unreachable", UNREACHABLE_SERVER, res.status);
  const health = (await res.json().catch(() => null)) as { features?: unknown } | null;
  const features = Array.isArray(health?.features) ? health.features : [];
  if (!res.ok || !features.includes("accounts")) throw new AccountError("outdated", "Your server needs to be updated.", res.status);
}

async function registerDevice(url: string, assertion: string, device: ThisDevice): Promise<{ device: ConnectedDevice; key: string }> {
  const body = { assertion, device: device.id, name: device.name.trim().slice(0, 60), platform: device.platform };
  const res = await call(`${url}/orion/v1/auth/device`, json("POST", body), "server");
  if (!res.ok) throw await failure(res, MESSAGES.invalid_assertion);
  const registered = (await res.json().catch(() => null)) as { device?: ConnectedDevice; key?: unknown } | null;
  if (typeof registered?.key !== "string" || typeof registered.device?.id !== "string") {
    throw new AccountError("invalid_response", "Your server sent a bad response. Try again in a moment.");
  }
  return { device: registered.device, key: registered.key };
}

// ---------------------------------------------------------------- Les appareils et les profils, sur ton serveur

/** Ton serveur et la clé de cet appareil (resolveSettings()). */
export type Access = { url: string; token: string };

export async function listDevices(access: Access): Promise<ConnectedDevice[]> {
  const res = await call(`${base(access)}/orion/v1/devices`, { headers: bearer(access) }, "server");
  if (!res.ok) throw await failure(res, "The list of your devices isn't available right now.");
  const body = (await res.json().catch(() => null)) as { devices?: unknown } | null;
  return Array.isArray(body?.devices) ? (body.devices as ConnectedDevice[]) : [];
}

/** Déconnecte un appareil (celui-ci compris). Déjà déconnecté (404) : c'est fait aussi. */
export async function removeDevice(access: Access, id: string): Promise<void> {
  const res = await call(`${base(access)}/orion/v1/devices/${encodeURIComponent(id)}`, { method: "DELETE", headers: bearer(access) }, "server");
  if (!res.ok && res.status !== 404) throw await failure(res, "The device couldn't be signed out. Try again in a moment.");
}

/** Les profils dédiés dont ton serveur a la clé (leurs noms, jamais leurs clés). */
export async function listProfiles(access: Access): Promise<string[]> {
  const res = await call(`${base(access)}/orion/v1/profiles`, { headers: bearer(access) }, "server");
  if (!res.ok) throw await failure(res, "Your server couldn't list its profiles. Try again in a moment.");
  const body = (await res.json().catch(() => null)) as { profiles?: { name?: unknown }[] } | null;
  return (Array.isArray(body?.profiles) ? body.profiles : []).flatMap((p) => (typeof p?.name === "string" ? [p.name] : []));
}

/** Confie la clé d'un profil dédié à ton serveur, qui l'essaie auprès de Hermes avant de la garder. */
export async function putProfile(access: Access, profile: string, key: string): Promise<void> {
  const init = { method: "PUT", headers: { ...bearer(access), "Content-Type": "application/json" }, body: JSON.stringify({ key }) };
  const res = await call(`${base(access)}/orion/v1/profiles/${encodeURIComponent(profile)}`, init, "server");
  if (!res.ok) throw await failure(res, "Your server didn't save this profile's key. Try again in a moment.");
}

/** Ton serveur oublie la clé d'un profil dont plus aucun agent ne se sert. */
export async function removeProfile(access: Access, profile: string): Promise<void> {
  const res = await call(`${base(access)}/orion/v1/profiles/${encodeURIComponent(profile)}`, { method: "DELETE", headers: bearer(access) }, "server");
  if (!res.ok && res.status !== 404) throw await failure(res, "Your server didn't forget this profile's key.");
}

// ---------------------------------------------------------------- Les applications connectées, sur ton serveur

/** Les catégories du catalogue, que le service de comptes donne encore en français : leur nom dans l'app. */
const CATEGORY_NAMES: Record<string, string> = {
  Agenda: "Calendar",
  "Projets et tâches": "Projects and tasks",
  "Ventes et support": "Sales and support",
  "Commerce et paiements": "Commerce and payments",
  "Design et médias": "Design and media",
  "Données et suivi": "Data and analytics",
  Développement: "Development",
  Autres: "Other",
};
const categoryOf = (category: string): string => (category ? (CATEGORY_NAMES[category] ?? category) : "Other");

const APPS_UNAVAILABLE = "Apps aren't responding right now. Try again in a moment.";
const APP_STATUSES = new Set<ConnectedApp["status"]>(["active", "pending", "failed", "expired"]);
/** Un nom de compte : 1 à 40 caractères (le contrat). */
export const ALIAS_MAX = 40;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Une requête à ton serveur, avec la clé de cet appareil, et du JSON s'il y a un corps. */
function onServer(access: Access, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = { ...bearer(access), ...(init.body === undefined ? {} : { "Content-Type": "application/json" }) };
  return call(`${base(access)}${path}`, { ...init, headers }, "server");
}

/** Le catalogue, que la fenêtre demande en premier. Un serveur d'avant les connecteurs n'a pas la route : 404. */
export async function appsCatalog(access: Access): Promise<CatalogApp[]> {
  const res = await onServer(access, "/orion/v1/apps/catalog");
  if (res.status === 404) throw new AccountError("outdated", "Your server needs to be updated to connect your apps.", 404);
  if (!res.ok) throw await failure(res, APPS_UNAVAILABLE);
  return catalogFrom(await res.json().catch(() => null));
}

/** Le catalogue tel que le serveur le donne (`{ toolkits }`), réduit aux applications lisibles. */
export function catalogFrom(raw: unknown): CatalogApp[] {
  const body = raw as { toolkits?: unknown } | null;
  const list = Array.isArray(body?.toolkits) ? (body.toolkits as Record<string, unknown>[]) : [];
  return list.flatMap((t): CatalogApp[] =>
    t && typeof t.toolkit === "string" && typeof t.name === "string"
      ? [{ toolkit: t.toolkit, name: t.name, hint: text(t.hint), category: categoryOf(text(t.category)), logo: text(t.logo), auth: t.auth === "key" ? "key" : "oauth" }]
      : [],
  );
}

function connectedApp(raw: Record<string, unknown> | null): ConnectedApp | null {
  if (!raw || typeof raw.id !== "string" || typeof raw.toolkit !== "string") return null;
  const status = APP_STATUSES.has(raw.status as ConnectedApp["status"]) ? (raw.status as ConnectedApp["status"]) : "failed";
  return { id: raw.id, toolkit: raw.toolkit, alias: text(raw.alias) || null, identity: text(raw.identity) || null, status, createdAt: typeof raw.createdAt === "number" ? raw.createdAt : 0 };
}

export async function appsAccounts(access: Access): Promise<ConnectedApp[]> {
  const res = await onServer(access, "/orion/v1/apps/accounts");
  if (!res.ok) throw await failure(res, APPS_UNAVAILABLE);
  return accountsFrom(await res.json().catch(() => null));
}

/** Les comptes connectés tels que le serveur les donne (`{ accounts }`), réduits à ceux qui sont lisibles. */
export function accountsFrom(raw: unknown): ConnectedApp[] {
  const body = raw as { accounts?: unknown } | null;
  return (Array.isArray(body?.accounts) ? (body.accounts as Record<string, unknown>[]) : []).flatMap((a) => connectedApp(a) ?? []);
}

/**
 * Ce que le serveur garde d'un lien ouvert depuis une carte « Connecter » (Orion Sync 0.47.0, fonction « apps-resume ») :
 * la conversation, la réponse de la carte, l'application, et de quoi relancer l'agent, comme pour une attente. Le
 * serveur relance l'agent si l'app ne l'a pas fait (fermée pendant l'autorisation).
 */
export type LinkResume = {
  conversationId: string;
  messageId: string;
  app: string;
  kind: "direct" | "group";
  title: string;
  sessionId: string;
  agent: { id?: string; name: string; instructions: string; profile?: string };
  names: { id: string; name: string }[];
};

/** Un lien d'autorisation pour `toolkit`, à ouvrir dans le navigateur. Le compte est en attente jusqu'au retour. */
export async function linkApp(access: Access, toolkit: string, alias?: string, resume?: LinkResume): Promise<{ id: string; url: string; expiresAt: number }> {
  const res = await onServer(access, "/orion/v1/apps/link", { method: "POST", body: JSON.stringify({ toolkit, ...(alias ? { alias } : {}), ...(resume ? { resume } : {}) }) });
  if (!res.ok) throw await failure(res, "The connection couldn't start. Try again in a moment.");
  const link = (await res.json().catch(() => null)) as { id?: unknown; url?: unknown; expiresAt?: unknown } | null;
  // https seulement ; en développement, le faux Orion Sync (test/fakes.ts) sert sa page sur 127.0.0.1.
  const url = text(link?.url);
  if (typeof link?.id !== "string" || !(/^https:\/\//i.test(url) || /^http:\/\/127\.0\.0\.1:\d+\//.test(url))) {
    throw new AccountError("invalid_response", "Your server sent a bad response. Try again in a moment.");
  }
  return { id: link.id, url, expiresAt: typeof link.expiresAt === "number" ? link.expiresAt : Date.now() + 10 * 60_000 };
}

export async function renameApp(access: Access, id: string, alias: string): Promise<ConnectedApp> {
  const res = await onServer(access, `/orion/v1/apps/accounts/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ alias }) });
  if (!res.ok) throw await failure(res, "This account couldn't be renamed. Try again in a moment.");
  const renamed = connectedApp((await res.json().catch(() => null)) as Record<string, unknown> | null);
  if (!renamed) throw new AccountError("invalid_response", "Your server sent a bad response. Try again in a moment.");
  return renamed;
}

/**
 * Le compte d'un lien ouvert depuis une carte est actif, et l'app va relancer l'agent : true si c'est bien à elle,
 * false si le serveur l'a déjà fait. Une seule reprise, celle de l'app ou celle du serveur (apps/sync/src/appLinks.ts).
 */
export async function claimResume(access: Access, id: string): Promise<boolean> {
  const res = await onServer(access, `/orion/v1/apps/links/${encodeURIComponent(id)}/resume`, { method: "POST", body: "{}" });
  if (!res.ok) throw await failure(res, APPS_UNAVAILABLE);
  return ((await res.json().catch(() => null)) as { resume?: unknown } | null)?.resume !== false;
}

/** « Annuler » sur la carte : le serveur ne relancera pas l'agent pour ce lien. */
export async function forgetResume(access: Access, id: string): Promise<void> {
  const res = await onServer(access, `/orion/v1/apps/links/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" });
  if (!res.ok) throw await failure(res, APPS_UNAVAILABLE);
}

/** Déconnecte un compte : l'accès est révoqué chez le fournisseur quand il le permet. Déjà parti (404) : c'est fait aussi. */
export async function removeApp(access: Access, id: string): Promise<void> {
  const res = await onServer(access, `/orion/v1/apps/accounts/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw await failure(res, "This account couldn't be disconnected. Try again in a moment.");
}

// ---------------------------------------------------------------- Requêtes

const base = (access: Access) => access.url.replace(/\/+$/, "");
const bearer = (access: Access) => ({ Authorization: `Bearer ${access.token}` });
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Injoignable : `unreachable` pour orionspace.ai (hors ligne, le plus souvent), `server_unreachable` pour ton serveur. */
async function call(url: string, init: RequestInit, to: "account" | "server"): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw to === "account" ? new AccountError("unreachable", UNREACHABLE_ACCOUNT) : new AccountError("server_unreachable", UNREACHABLE_SERVER);
  }
}

/**
 * L'erreur d'une réponse refusée : `{ "error": { "code", "message" } }`, le message tel quel quand il y en a un.
 * `messages` : ce qu'on dit, faute de message, pour un code propre à cette route.
 */
async function failure(res: Response, fallback: string, messages: Record<string, string> = {}): Promise<AccountError> {
  const body = (await res.json().catch(() => null)) as { error?: { code?: unknown; message?: unknown } } | null;
  const code = typeof body?.error?.code === "string" ? body.error.code : "";
  const given = typeof body?.error?.message === "string" ? body.error.message.trim() : "";
  const known = { ...MESSAGES, ...messages };
  const message = (Object.hasOwn(SIGNED_OUT, code) ? SIGNED_OUT[code] : given) || (Object.hasOwn(known, code) ? known[code] : fallback);
  const wait = Number(res.headers.get("retry-after"));
  return new AccountError(code, message, res.status, Number.isFinite(wait) && wait > 0 ? Math.ceil(wait) : undefined);
}

