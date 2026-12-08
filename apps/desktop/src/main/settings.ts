/**
 * Réglages : le serveur d'Orion et la clé qui l'ouvre, reçus en se connectant (signin.ts) avec son compte, ou avec
 * l'adresse de son propre serveur et la clé de Hermes (`server`, l'auto-hébergement). Avec un compte, l'adresse vient
 * d'orionspace.ai. Dans les deux cas, la clé est celle de cet appareil (`ord_…`), donnée par le serveur, qui garde aussi
 * les clés des profils dédiés ; la clé de Hermes n'est jamais gardée. La clé est chiffrée avec le Trousseau macOS (safeStorage).
 *
 * Des réglages d'avant les comptes (`mode` `manual` : l'adresse et la clé de Hermes) ne servent plus : sans clé
 * d'appareil, l'app montre la page de connexion. Le reste du code lit l'adresse et la clé par resolveSettings().
 */
import { app, safeStorage } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Settings } from "../shared/types";
import { listProfiles, putProfile, removeProfile, type SignedIn } from "./account";

type Stored = {
  /**
   * `account` : connecté avec un compte. `server` : avec l'adresse de son serveur et la clé de Hermes. `manual` vient
   * d'une version d'avant (la clé de Hermes gardée ici) et ne compte plus.
   */
  mode?: "account" | "server" | "manual";
  url?: string;
  /** La clé de cet appareil, chiffrée. */
  tokenEncrypted?: string;
  /** Cet appareil sur le serveur (`dev_…`), l'e-mail du compte, l'adresse d'orionspace.ai. */
  device?: string;
  email?: string;
  account?: string;
  /** Pourquoi la clé a été oubliée : affiché sur la page de connexion jusqu'à la connexion suivante. */
  notice?: string;
};
type Resolved = { url: string; token: string; device?: string };

const file = () => join(app.getPath("userData"), "settings.json");

function readStored(): Stored {
  try {
    const stored = JSON.parse(readFileSync(file(), "utf8")) as Stored;
    return stored.mode === "account" || stored.mode === "server" ? stored : {};
  } catch {
    return {};
  }
}

function writeStored(stored: Stored): void {
  writeFileSync(file(), JSON.stringify(stored, null, 2), { mode: 0o600 });
}

/** En développement, apps/desktop/.env (ORION_ACCOUNT_URL, par exemple). */
export function loadDevEnv(): void {
  if (app.isPackaged) return;
  const path = join(app.getAppPath(), ".env");
  if (existsSync(path)) process.loadEnvFile(path);
}

export function resolveSettings(): Resolved {
  const stored = readStored();
  if (stored.url && stored.tokenEncrypted && safeStorage.isEncryptionAvailable()) {
    try {
      return { url: stored.url, token: safeStorage.decryptString(Buffer.from(stored.tokenEncrypted, "base64")), device: stored.device };
    } catch {
      /* clé illisible : il faut se reconnecter */
    }
  }
  return { url: stored.url ?? "", token: "" };
}

export function publicSettings(): Settings {
  const { email, notice, mode } = readStored();
  const { url, token } = resolveSettings();
  return { url, hasToken: Boolean(token), mode: mode === "server" ? "server" : "account", ...(email ? { email } : {}), ...(notice ? { notice } : {}) };
}

/** Connecté : l'adresse du serveur, la clé de cet appareil et son identifiant, l'e-mail du compte. */
export function saveAccount(signed: SignedIn, account: string): Settings {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Le Trousseau n'est pas disponible pour chiffrer la clé.");
  const tokenEncrypted = safeStorage.encryptString(signed.key).toString("base64");
  writeStored({ mode: "account", url: signed.url, tokenEncrypted, device: signed.device.id, email: signed.email, account });
  return publicSettings();
}

/** Connecté à son propre serveur, avec la clé de Hermes : l'adresse, la clé de cet appareil et son identifiant. */
export function saveServer(signed: SignedIn): Settings {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Le Trousseau n'est pas disponible pour chiffrer la clé.");
  const tokenEncrypted = safeStorage.encryptString(signed.key).toString("base64");
  writeStored({ mode: "server", url: signed.url, tokenEncrypted, device: signed.device.id });
  return publicSettings();
}

/** Oublie la clé de cet appareil (déconnecté d'ailleurs, ou Se déconnecter) : la page de connexion revient, avec `notice`. */
export function forgetKey(notice?: string): Settings {
  const { tokenEncrypted: _key, device: _device, notice: _notice, ...kept } = readStored();
  // Le mode reste : la page de connexion revient sur l'e-mail, ou sur l'adresse du serveur.
  writeStored({ ...kept, mode: kept.mode === "server" ? "server" : "account", ...(notice ? { notice } : {}) });
  for (const listener of forgotten) listener();
  return publicSettings();
}

/** Prévenus quand la clé est oubliée : sur iPhone, la copie du Trousseau qui sert aux boutons des notifications (push.ts). */
const forgotten = new Set<() => void>();

export function onKeyForgotten(listener: () => void): void {
  forgotten.add(listener);
}

// ---------------------------------------------------------------- Clés des profils dédiés, gardées par le serveur

/**
 * Le profil a-t-il une clé sur le serveur ? Elle sert à tous tes appareils : un agent qui reste sur son profil
 * (`kept`) n'a pas à la redonner.
 */
export async function hasProfileKey(profile: string, kept = false): Promise<boolean> {
  return kept || (await listProfiles(resolveSettings())).includes(profile);
}

/** Confie la clé d'un profil au serveur, qui l'essaie auprès de Hermes avant de la garder. */
export function saveProfileKey(profile: string, key: string): Promise<void> {
  return putProfile(resolveSettings(), profile, key);
}

/**
 * Le serveur oublie la clé de `left`, le profil qu'un agent vient de quitter ici, si plus aucun agent ne s'en sert.
 * Seulement celui-là : un autre appareil a peut-être un agent tout neuf sur un profil que celui-ci ne connaît pas encore.
 */
export function pruneProfileKeys(inUse: Set<string>, left?: string): void {
  if (!left || inUse.has(left)) return;
  void removeProfile(resolveSettings(), left).catch((e: Error) => console.error(`Clé du profil « ${left} » : ${e.message}`));
}
