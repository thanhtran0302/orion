/**
 * Le coffre de ton serveur (ticket 6 ; apps/sync/src/vault.ts) : tes connexions (le site, l'identifiant, le mot de
 * passe) et tes adresses, rangées chiffrées sur ton serveur. Les agents s'en servent pour se connecter et pour remplir
 * une commande : ils voient le site et l'identifiant, ou le nom de l'adresse, jamais le mot de passe. Sur cet appareil,
 * ce qui est tapé passe une fois de l'interface au service, sans être gardé ni écrit nulle part ; rien n'arrive par la
 * synchro.
 */
import type { VaultAddress, VaultAddressInput, VaultLogin, VaultLoginInput } from "../shared/types";
import { fetchService, serviceHas } from "./sync";

/** Le serveur garde les connexions (Orion Sync 0.28.0 et un Hermes 0.22.5 ou plus récent). */
export function vaultAvailable(): boolean {
  return serviceHas("vault");
}

/** Le serveur garde aussi les adresses (Orion Sync 0.47.0). */
export function addressesAvailable(): boolean {
  return serviceHas("vault-addresses");
}

export async function listVault(): Promise<VaultLogin[]> {
  if (!vaultAvailable()) return [];
  return (await call<{ logins: VaultLogin[] }>("/vault/logins")).logins;
}

export async function addToVault(input: VaultLoginInput): Promise<VaultLogin> {
  return (await call<{ login: VaultLogin }>("/vault/logins", "POST", input)).login;
}

export async function replaceInVault(id: string, password: string): Promise<VaultLogin> {
  return (await call<{ login: VaultLogin }>(`/vault/logins/${encodeURIComponent(id)}/password`, "POST", { password })).login;
}

export async function removeFromVault(id: string): Promise<void> {
  await call(`/vault/logins/${encodeURIComponent(id)}`, "DELETE");
}

export async function listAddresses(): Promise<VaultAddress[]> {
  if (!addressesAvailable()) return [];
  return (await call<{ addresses: VaultAddress[] }>("/vault/addresses", "GET", undefined, true)).addresses;
}

export async function addAddress(input: VaultAddressInput): Promise<VaultAddress> {
  return (await call<{ address: VaultAddress }>("/vault/addresses", "POST", input, true)).address;
}

export async function replaceAddress(id: string, input: VaultAddressInput): Promise<VaultAddress> {
  return (await call<{ address: VaultAddress }>(`/vault/addresses/${encodeURIComponent(id)}`, "POST", input, true)).address;
}

export async function removeAddress(id: string): Promise<void> {
  await call(`/vault/addresses/${encodeURIComponent(id)}`, "DELETE", undefined, true);
}

async function call<T>(path: string, method = "GET", body?: unknown, addresses = false): Promise<T> {
  if (!vaultAvailable()) throw new Error("Ton serveur ne sait pas encore garder tes mots de passe.");
  if (addresses && !addressesAvailable()) throw new Error("Ton serveur ne sait pas encore garder tes adresses.");
  let res: Response;
  try {
    res = await fetchService(path, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Error("Ton coffre ne répond pas. Vérifie ta connexion à Internet.");
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!res.ok || !data) throw new Error(data?.error?.message ?? "Ton coffre ne répond pas pour le moment. Réessaie dans un instant.");
  return data;
}
