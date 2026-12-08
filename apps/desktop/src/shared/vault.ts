/**
 * Le coffre de ton serveur, côté app (ticket 6 ; apps/sync/src/vault.ts) : ce que l'agent demande par un bloc
 * ```orion-secret```, ce que l'app lui dit quand c'est rangé, et l'adresse qui part au serveur. Rien ici ne touche au
 * réseau : tout se teste (test/vault.test.ts).
 *
 * Ce que le coffre de Hermes sait remplir sans que l'agent ait à lire la valeur : le mot de passe d'une connexion et
 * les champs d'une adresse (rue, complément, code postal, ville, pays), chacun seulement sur son site exact. Pas les clés
 * d'accès (clé API, jeton) : Hermes n'a aucun moyen de s'en servir sans que l'agent puisse les lire. Pas encore les
 * cartes bancaires : elles viendront avec les achats (#45).
 */
import type { VaultAddress, VaultAddressInput, VaultLogin } from "./types";

/** Ce qu'un bloc ```orion-secret``` demande. Il ne contient jamais de secret : seulement de quoi afficher la carte. */
export type SecretBlock =
  | { kind: "login"; origin: string | null; label: string; username: string }
  | { kind: "address"; origin: string | null; label: string }
  | { kind: "payment"; origin: string | null; label: string }
  | { kind: "key"; service: string }
  | { kind: "other"; label: string };

/** Les noms qu'un agent donne à une clé d'accès, d'après l'ancienne proposition du ticket (`api_key`) et ses variantes. */
const KEY_KINDS = new Set(["api_key", "apikey", "api-key", "key", "token", "cle", "clé"]);

/** Le bloc lu ; `null` tant qu'il s'écrit (du JSON pas encore complet). */
export function secretBlock(json: string): SecretBlock | null {
  let raw: Record<string, unknown>;
  try {
    const parsed = JSON.parse(json) as unknown;
    raw = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return null;
  }
  const text = (value: unknown, max = 80) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "");
  const kind = text(raw.kind, 40).toLowerCase();
  const origin = secureOrigin(raw.origin);
  const label = text(raw.label) || (origin ? hostOf(origin).replace(/^www\./, "") : "");
  if (kind === "login") return { kind, origin, label, username: text(raw.username, 1000) };
  if (kind === "address") return { kind, origin, label };
  if (kind === "payment" || kind === "card") return { kind: "payment", origin, label };
  if (KEY_KINDS.has(kind)) return { kind: "key", service: text(raw.service) || label };
  return { kind: "other", label };
}

/** L'origine d'une adresse en https (`https://cfspart.impots.gouv.fr`), ou null : jamais un site en http. */
export function secureOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && url.hostname.includes(".") && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

export function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** Ce que l'app dit à l'agent quand une connexion est rangée : jamais le mot de passe, seulement le site. */
export function loginSavedText(login: VaultLogin): string {
  return `C'est rangé dans ton coffre : la connexion à ${login.label} (${hostOf(login.origin)}). Tu peux continuer.`;
}

/** Ce que l'app dit à l'agent quand une adresse est rangée : son nom et son site, jamais son contenu. */
export function addressSavedText(address: VaultAddress): string {
  return `C'est rangé dans ton coffre : l'adresse « ${address.label} » pour ${hostOf(address.origin)}. Tu peux continuer.`;
}

/** Les champs du formulaire d'une adresse, tels qu'on les tape. */
export type AddressFields = { label: string; line1: string; line2: string; postalCode: string; city: string; country: string };

export const EMPTY_ADDRESS: AddressFields = { label: "", line1: "", line2: "", postalCode: "", city: "", country: "France" };

/** Les quatre champs que le coffre de Hermes exige sont remplis (le complément et le nom sont facultatifs). */
export function addressReady(fields: AddressFields): boolean {
  return Boolean(fields.line1.trim() && fields.postalCode.trim() && fields.city.trim() && fields.country.trim());
}

/** Ce qui part au serveur : le formulaire, sans espaces en trop, et sans les champs facultatifs vides. */
export function addressOf(origin: string, fields: AddressFields): VaultAddressInput {
  const clean = (value: string) => value.trim().replace(/\s+/g, " ");
  return {
    origin: origin.trim(),
    ...(clean(fields.label) ? { label: clean(fields.label) } : {}),
    line1: clean(fields.line1),
    ...(clean(fields.line2) ? { line2: clean(fields.line2) } : {}),
    postalCode: clean(fields.postalCode),
    city: clean(fields.city),
    country: clean(fields.country),
  };
}

/** Une ligne au plus de 200 caractères, comme le service. */
const MAX_FIELD = 200;

/**
 * Une adresse reçue de l'interface (IPC) : seulement les champs attendus, en texte. Le service vérifie le site et le
 * reste ; ici, juste de quoi ne rien envoyer d'autre.
 */
export function addressInput(raw: unknown): VaultAddressInput {
  const value = (raw ?? {}) as Record<string, unknown>;
  const text = (key: string, required: boolean): string => {
    const v = value[key];
    if (v === undefined || v === null) {
      if (required) throw new Error("Remplis le site, la rue, le code postal, la ville et le pays.");
      return "";
    }
    if (typeof v !== "string" || v.length > (key === "origin" ? 2000 : MAX_FIELD)) throw new Error("Une ligne de ton adresse a trop de caractères.");
    return v;
  };
  const origin = text("origin", true);
  const label = text("label", false).slice(0, 80);
  const line2 = text("line2", false);
  return {
    origin,
    ...(label.trim() ? { label } : {}),
    line1: text("line1", true),
    ...(line2.trim() ? { line2 } : {}),
    postalCode: text("postalCode", true),
    city: text("city", true),
    country: text("country", true),
  };
}
