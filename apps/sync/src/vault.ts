/**
 * Le coffre (ticket 6) : les connexions de l'utilisateur (le site, l'identifiant, le mot de passe) et ses adresses,
 * rangées dans le coffre chiffré de Hermes (`<HERMES_HOME>/vault/`). L'agent s'en sert avec son outil `browser_vault` :
 * pour une connexion, il voit le site et l'identifiant, et Hermes remplit le mot de passe dans la page sans qu'il le lise ;
 * pour une adresse, il voit son nom et son site, et Hermes remplit les champs de la page (rue, code postal, ville, pays).
 *
 * Le service y range ce que l'utilisateur tape dans l'app, par les méthodes `vault.*` du tableau de bord de Hermes
 * (JSON-RPC, hermes/dashboard.ts) : celles que l'app Hermes Desktop utilise pour ses réglages, depuis Hermes 0.22.5. Ce
 * qui est tapé ne passe ni par l'agent, ni par la synchro : il est relayé tel quel, sans être gardé, journalisé ni mis
 * dans une erreur. Le service ne peut pas le relire : aucune méthode ne rend un mot de passe ni le contenu d'une adresse.
 *
 * Ce que Hermes sait faire, et donc ce qu'on lui confie (agent/vault_store.py, tools/browser_vault_tool.py) :
 * - une adresse n'est remplie que sur le site où elle a été rangée (son origine exacte, comme un mot de passe) : sans
 *   site, l'agent ne peut pas s'en servir. Hermes n'y garde ni le nom de la personne ni son téléphone ;
 * - Hermes ne sait pas changer un élément : modifier, c'est ranger le nouveau puis retirer l'ancien ;
 * - pas de clé d'accès (clé API) : le coffre n'a que des connexions, des cartes et des adresses, et une clé dans le
 *   `.env` de Hermes se lit depuis le terminal de l'agent. Les cartes viendront avec les achats (#45).
 *
 * Seulement le coffre de Hermes (pas 1Password ou Bitwarden, qu'il sait aussi lire).
 */
import { HttpError } from "./errors.ts";
import { dashboardAvailable, RpcError, vaultAddAddress, vaultAddLogin, vaultItems, vaultRemove, vaultSources, type VaultItem } from "./hermes/dashboard.ts";

/** Une connexion du coffre, telle que l'app la montre : jamais le mot de passe. */
export type VaultLogin = { id: string; label: string; origin: string; username: string; addedAt: number };
/** Une adresse du coffre, telle que l'app la montre : son nom et son site. Le service ne connaît pas son contenu. */
export type VaultAddress = { id: string; label: string; origin: string; addedAt: number };

/** Le coffre est relu toutes les 5 minutes, et toutes les minutes tant que le tableau de bord ne répond pas. */
const CHECK_MS = 5 * 60_000;
const RETRY_MS = 60_000;
/** Au plus 30 écritures par minute : un appareil (ou un agent qui aurait sa clé) ne remplit pas le coffre à la chaîne. */
const WRITES_PER_MINUTE = 30;
const MAX_FIELD = 1000;
/** Une ligne d'adresse, un code postal, une ville, un pays. */
const MAX_ADDRESS_FIELD = 200;

let available = false;
let writes: number[] = [];

/** Le tableau de bord de Hermes est là, et il a le coffre (Hermes 0.22.5 et plus récent). */
export function vaultAvailable(): boolean {
  return available;
}

export function startVault(): void {
  if (!dashboardAvailable()) return;
  const check = async () => {
    let next = CHECK_MS;
    try {
      await vaultSources();
      available = true;
    } catch (e) {
      // Hermes trop ancien : la méthode n'existe pas. Injoignable un moment : on garde ce qu'on savait, et on réessaie.
      if (e instanceof RpcError && e.kind === "refused") available = false;
      else next = RETRY_MS;
    }
    setTimeout(() => void check(), next).unref();
  };
  void check();
}

/** Les éléments rangés dans le coffre de Hermes lui-même, d'une sorte, le plus récent d'abord. */
async function localItems(kind: "login" | "address"): Promise<VaultItem[]> {
  const items = await call("la liste", () => vaultItems());
  return items.filter((i) => i.kind === kind && (i.backend ?? "local") === "local" && i.id && i.origin).sort((a, b) => addedAt(b) - addedAt(a));
}

// ---------------------------------------------------------------- Les connexions

/** Les connexions du coffre de Hermes, la plus récente d'abord. */
export async function vaultLogins(): Promise<VaultLogin[]> {
  return (await localItems("login")).map(shownLogin);
}

/** Range une connexion. `input` est le corps de la requête de l'app : il n'est gardé nulle part. */
export async function addVaultLogin(input: unknown): Promise<VaultLogin> {
  const login = validLogin(input);
  return add(login.origin, login.label, login.username, login.password);
}

/**
 * Remplace le mot de passe d'une connexion. Hermes ne sait pas changer un élément : on range la nouvelle (même site,
 * même nom, même identifiant), puis on retire l'ancienne.
 */
export async function replaceVaultPassword(id: string, input: unknown): Promise<VaultLogin> {
  const password = (input as { password?: unknown } | null)?.password;
  if (!validText(password)) throw new HttpError(400, "Écris le nouveau mot de passe.");
  const old = (await vaultLogins()).find((l) => l.id === id);
  if (!old) throw new HttpError(404, "Cette connexion n'est plus dans ton coffre.");
  const login = await add(old.origin, old.label, old.username, password);
  await remove(id, "connexion");
  return login;
}

export async function removeVaultLogin(id: string): Promise<void> {
  if (!(await remove(id, "connexion"))) throw new HttpError(404, "Cette connexion n'est plus dans ton coffre.");
}

async function add(origin: string, label: string, username: string, password: string): Promise<VaultLogin> {
  throttle();
  const secret = { identifier_type: identifierType(username), identifier: username, password };
  const id = await call("l'ajout", () => vaultAddLogin(label, origin, secret), { secret: true });
  console.log(`Coffre : connexion rangée (${new URL(origin).host}).`);
  return { id, label, origin, username, addedAt: Date.now() };
}

// ---------------------------------------------------------------- Les adresses

/** Les adresses du coffre de Hermes, la plus récente d'abord : leur nom et leur site, jamais leur contenu. */
export async function vaultAddresses(): Promise<VaultAddress[]> {
  return (await localItems("address")).map(shownAddress);
}

/** Range une adresse. `input` est le corps de la requête de l'app : il n'est gardé nulle part. */
export async function addVaultAddress(input: unknown): Promise<VaultAddress> {
  const address = validAddress(input);
  return addAddress(address);
}

/**
 * Modifie une adresse : le service ne peut pas relire l'ancienne, l'app envoie donc l'adresse entière. Comme pour un mot
 * de passe, on range la nouvelle, puis on retire l'ancienne.
 */
export async function replaceVaultAddress(id: string, input: unknown): Promise<VaultAddress> {
  const address = validAddress(input);
  if (!(await vaultAddresses()).some((a) => a.id === id)) throw new HttpError(404, "Cette adresse n'est plus dans ton coffre.");
  const saved = await addAddress(address);
  await remove(id, "adresse");
  return saved;
}

export async function removeVaultAddress(id: string): Promise<void> {
  // Seulement une adresse : un identifiant de connexion envoyé ici par erreur ne la retire pas.
  if (!(await vaultAddresses()).some((a) => a.id === id) || !(await remove(id, "adresse"))) throw new HttpError(404, "Cette adresse n'est plus dans ton coffre.");
}

async function addAddress({ origin, label, secret }: AddressInput): Promise<VaultAddress> {
  throttle();
  const id = await call("l'ajout", () => vaultAddAddress(label, origin, secret), { secret: true, missing: "Ton serveur ne sait pas encore garder tes adresses." });
  console.log(`Coffre : adresse rangée (${new URL(origin).host}).`);
  return { id, label, origin, addedAt: Date.now() };
}

// ---------------------------------------------------------------- Commun

async function remove(id: string, what: "connexion" | "adresse"): Promise<boolean> {
  throttle();
  const removed = await call("le retrait", () => vaultRemove(id));
  if (removed) console.log(`Coffre : ${what} retirée.`);
  return removed;
}

function throttle(): void {
  const now = Date.now();
  writes = writes.filter((t) => now - t < 60_000);
  if (writes.length >= WRITES_PER_MINUTE) throw new HttpError(429, "Trop de changements dans ton coffre : réessaie dans une minute.");
  writes.push(now);
}

// ---------------------------------------------------------------- Ce que l'app envoie

type LoginInput = { origin: string; label: string; username: string; password: string };

function validLogin(input: unknown): LoginInput {
  const raw = (input ?? {}) as { kind?: unknown; origin?: unknown; label?: unknown; username?: unknown; password?: unknown };
  if (raw.kind !== undefined && raw.kind !== "login") throw new HttpError(400, "Ici, ton coffre ne range que des connexions.");
  const origin = originOf(raw.origin);
  if (!validText(raw.username)) throw new HttpError(400, "Écris ton identifiant.");
  if (!validText(raw.password)) throw new HttpError(400, "Écris ton mot de passe.");
  const label = typeof raw.label === "string" && raw.label.trim() ? raw.label.trim().slice(0, 80) : new URL(origin).host.replace(/^www\./, "");
  return { origin, label, username: raw.username.trim(), password: raw.password };
}

/** Une adresse à ranger : son site, son nom, et ses champs sous les noms de Hermes (`ADDRESS_FIELDS`). */
type AddressInput = { origin: string; label: string; secret: Record<string, string> };

/**
 * Ce que l'app envoie (`{ origin, label?, line1, line2?, postalCode, city, country }`), vérifié, et traduit vers les
 * champs de Hermes. Les quatre que Hermes exige (rue, code postal, ville, pays) sont demandés ici, en mots simples.
 */
export function validAddress(input: unknown): AddressInput {
  const raw = (input ?? {}) as Record<string, unknown>;
  const origin = originOf(raw.origin, "ton adresse");
  const field = (key: string, missing: string | null): string => {
    const value = raw[key];
    if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
      if (missing) throw new HttpError(400, missing);
      return "";
    }
    if (typeof value !== "string" || value.length > MAX_ADDRESS_FIELD) throw new HttpError(400, "Une ligne de ton adresse a trop de caractères.");
    return value.trim().replace(/\s+/g, " ");
  };
  const line1 = field("line1", "Écris le numéro et la rue.");
  const line2 = field("line2", null);
  const postalCode = field("postalCode", "Écris le code postal.");
  const city = field("city", "Écris la ville.");
  const country = field("country", "Écris le pays.");
  const label = typeof raw.label === "string" && raw.label.trim() ? raw.label.trim().replace(/\s+/g, " ").slice(0, 80) : "Mon adresse";
  return { origin, label, secret: { address_line1: line1, ...(line2 ? { address_line2: line2 } : {}), postal_code: postalCode, city, country } };
}

/**
 * L'origine exacte d'un site (`https://cfspart.impots.gouv.fr`) : Hermes ne remplit un mot de passe ou une adresse que
 * sur celle-là. Une adresse sans `https://` (« edf.fr ») est prise en https ; une page en http n'en reçoit pas.
 */
export function originOf(value: unknown, what = "de mot de passe"): string {
  if (typeof value !== "string" || !value.trim() || value.length > 2000) throw new HttpError(400, "Écris l'adresse du site.");
  const text = value.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new HttpError(400, "Cette adresse de site n'est pas valide.");
  }
  if (url.protocol !== "https:") throw new HttpError(400, `Ce site n'est pas sécurisé (pas de cadenas dans ton navigateur) : Orion n'y range pas ${what}.`);
  if (!url.hostname.includes(".") || url.username || url.password) throw new HttpError(400, "Cette adresse de site n'est pas valide.");
  return url.origin;
}

function validText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_FIELD;
}

/** Comme Hermes quand il range une connexion lui-même (`browser_vault_save_login`). */
function identifierType(username: string): "email" | "phone" | "username" {
  return username.includes("@") ? "email" : /^\+?[\d\s.]+$/.test(username) ? "phone" : "username";
}

function addedAt(i: VaultItem): number {
  const at = Date.parse(i.created_at ?? "");
  return Number.isNaN(at) ? 0 : at;
}

function shownLogin(i: VaultItem): VaultLogin {
  return { id: i.id!, label: i.label || new URL(i.origin!).host, origin: i.origin!, username: i.identifier ?? "", addedAt: addedAt(i) };
}

function shownAddress(i: VaultItem): VaultAddress {
  return { id: i.id!, label: i.label || "Mon adresse", origin: i.origin!, addedAt: addedAt(i) };
}

/**
 * Le coffre de Hermes, avec des erreurs prêtes à afficher. Celles de Hermes ne contiennent jamais de secret (il les
 * nettoie). `what` : ce qui est demandé, pour le journal.
 */
async function call<T>(what: string, task: () => Promise<T>, { secret = false, missing = "Ton serveur ne sait pas encore garder tes mots de passe." } = {}): Promise<T> {
  if (!available) throw new HttpError(404, missing);
  try {
    return await task();
  } catch (e) {
    if (!(e instanceof RpcError)) throw e;
    if (e.kind !== "refused") throw new HttpError(503, "Ton coffre ne répond pas pour le moment. Réessaie dans un instant.");
    // Le texte de Hermes aide à comprendre, sauf pour un ajout (`secret`) : par prudence, rien de ce qui y touche.
    console.error(`Coffre : Hermes a refusé ${what} (code ${e.code ?? "?"}${secret ? "" : `, ${e.message.slice(0, 200)}`}).`);
    throw new HttpError(502, "Ton coffre n'a pas pu faire ce changement. Réessaie, ou vérifie l'adresse du site.");
  }
}
