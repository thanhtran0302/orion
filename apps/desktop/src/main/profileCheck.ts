/**
 * Le profil dédié d'une fiche d'agent (agents.ts), vérifié sans Electron ni réseau, pour ses tests : un nom valable, et
 * une clé, sauf si le serveur en a déjà une (`hasKey`). Celle qu'un appareil lui a confiée, ou celle d'un profil qu'il
 * tient lui-même : l'agent Dev des projets (projects.ts) se crée ainsi sans qu'on demande de clé.
 */
import type { AgentEngine, AgentInput } from "../shared/types";

/** Le profil que le serveur tient lui-même (celui de l'agent Dev, dit par projects.ts) : sa clé n'est jamais oubliée d'ici. */
let serverOwned: string | null = null;

export function keepServerProfile(profile: string | null): void {
  serverOwned = profile;
}

export function serverProfile(): string | null {
  return serverOwned;
}

/** Un nom de profil Hermes sert de dossier sur le serveur et de préfixe d'URL (/p/<profil>/). */
export function profileNameError(profile: string): string | undefined {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(profile)) return "Nom de profil invalide : lettres, chiffres, - et _ seulement.";
  if (profile.toLowerCase() === "default") return "« default » est l'agent par défaut du serveur : laisse le nom du profil vide.";
  return undefined;
}

/**
 * Profil dédié (seul son nom va dans agents.json) et nouvelle clé éventuelle. Sans nom : l'agent Hermes par défaut.
 * `previous` : le profil de l'agent jusqu'ici ; `hasKey(profil, gardé)` : le serveur a-t-il déjà sa clé.
 */
export async function checkEngine(
  input: AgentInput["engine"],
  previous: string | undefined,
  hasKey: (profile: string, kept: boolean) => Promise<boolean>,
): Promise<{ engine?: AgentEngine; key?: string }> {
  const profile = input?.profile?.trim() ?? "";
  if (!profile) return {};
  const invalid = profileNameError(profile);
  if (invalid) throw new Error(invalid);
  const key = input?.key?.trim() ?? "";
  if (/\s/.test(key) || key.length > 512) throw new Error("Clé du profil invalide.");
  if (!key && !(await hasKey(profile, profile === previous))) throw new Error(`Donne la clé du profil « ${profile} ».`);
  return { engine: { profile }, key: key || undefined };
}
