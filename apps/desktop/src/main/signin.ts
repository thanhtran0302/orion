/**
 * Cet appareil et son compte : se connecter, les appareils, se déconnecter, et une clé refusée.
 * Le contrat avec orionspace.ai et le serveur est dans account.ts ; ce qui est gardé, dans settings.ts.
 *
 * - La page de connexion : l'e-mail, puis le code à 6 chiffres reçu, sans quitter l'app. Une fois le code vérifié, cet
 *   appareil s'inscrit sur ton serveur et y reçoit sa clé. Ou, sans compte, l'adresse de ton serveur et la clé de
 *   Hermes, que le serveur échange contre la clé de cet appareil.
 * - Réglages, « Compte » et « Appareils » : la liste, Déconnecter un autre appareil, Se déconnecter pour celui-ci.
 * - Une clé refusée : toutes les requêtes du processus principal (hermes.ts, sync.ts, mac.ts, files.ts, documents.ts…)
 *   passent par `fetch`, avec la clé de resolveSettings(). C'est donc là, une fois pour toutes, qu'un 401
 *   `device_revoked` ou `invalid_key` avec la clé de cet appareil est remarqué : l'app oublie la clé et montre la page
 *   de connexion, avec le message du contrat.
 */
import type { AccountFailure, CodeResult, ConnectedDevice, Settings, SignInResult } from "../shared/types";
import { AccountError, accountUrl, listDevices, removeDevice, requestCode, signedOutBy, signIn, signInWithKey } from "./account";
import { thisDevice } from "./device";
import { getPreferences } from "./preferences";
import { forgetKey, resolveSettings, saveAccount, saveServer } from "./settings";
import { deviceId } from "./sync";

/** Appelé quand les réglages viennent de changer : connecté, ou clé oubliée. */
let changed: (settings: Settings) => void = () => {};

export function startSignIn(onChanged: (settings: Settings) => void): void {
  changed = onChanged;
  watchRefusals();
}

/** « Recevoir un code », et « Renvoyer le code ». */
export async function sendCode(email: string): Promise<CodeResult> {
  try {
    return { ok: true, expiresAt: await requestCode(accountUrl(), email) };
  } catch (e) {
    return failed(e);
  }
}

/** Le code est vérifié, puis cet appareil s'inscrit sur ton serveur : renvoie les nouveaux réglages. */
export async function signInWith(email: string, code: string): Promise<SignInResult> {
  const device = deviceId();
  if (!device) return { ok: false, code: "starting", message: "Orion démarre encore. Réessaie dans un instant." };
  try {
    const account = accountUrl();
    const signed = await signIn(account, email, code, { id: device, ...thisDevice(getPreferences().name.trim()) });
    const settings = saveAccount(signed, account);
    changed(settings);
    return { ok: true, settings };
  } catch (e) {
    return failed(e);
  }
}

/** Ton propre serveur, sans compte : l'adresse et la clé de Hermes, échangée contre la clé de cet appareil. */
export async function signInWithServerKey(url: string, key: string): Promise<SignInResult> {
  const device = deviceId();
  if (!device) return { ok: false, code: "starting", message: "Orion démarre encore. Réessaie dans un instant." };
  try {
    const signed = await signInWithKey(url, key, { id: device, ...thisDevice(getPreferences().name.trim()) });
    const settings = saveServer(signed);
    changed(settings);
    return { ok: true, settings };
  } catch (e) {
    return failed(e);
  }
}

function failed(e: unknown): AccountFailure {
  if (e instanceof AccountError) return { ok: false, code: e.code, message: e.message, ...(e.retryAfter ? { retryAfter: e.retryAfter } : {}) };
  console.error(`Connexion : ${(e as Error)?.stack ?? String(e)}`);
  return { ok: false, code: "error", message: "La connexion n'a pas abouti. Réessaie dans un instant." };
}

/** Les appareils connectés à ton serveur ; null si cet appareil n'est pas connecté. */
export async function devices(): Promise<ConnectedDevice[] | null> {
  const access = resolveSettings();
  return access.url && access.token ? listDevices(access) : null;
}

/** Déconnecte un autre appareil (Réglages, « Appareils »). Celui-ci passe par signOut(). */
export async function disconnect(id: string): Promise<void> {
  const access = resolveSettings();
  if (!access.url || !access.token) throw new Error("Cet appareil n'est pas connecté.");
  if (id === access.device) return signOut();
  await removeDevice(access, id);
}

/**
 * Se déconnecter : le serveur coupe la clé de cet appareil, puis l'app l'oublie et montre la page de connexion. Serveur
 * injoignable : la clé est oubliée quand même ; l'appareil reste dans la liste, d'où un autre peut le déconnecter.
 */
export async function signOut(): Promise<void> {
  const access = resolveSettings();
  const self = access.device ?? (access.token ? (await listDevices(access).catch(() => [])).find((d) => d.current)?.id : undefined);
  if (self) await removeDevice(access, self).catch((e: Error) => console.error(`Se déconnecter : ${e.message}`));
  changed(forgetKey());
}

function watchRefusals(): void {
  const original = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await original(input, init);
    if (res.status === 401) void noticeRefusal(res.clone(), input, init);
    return res;
  };
}

async function noticeRefusal(res: Response, input: RequestInfo | URL, init?: RequestInit): Promise<void> {
  const current = resolveSettings();
  if (!current.token) return;
  // Seulement la clé de cet appareil : pas une requête vers orionspace.ai.
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  if (headers.get("authorization") !== `Bearer ${current.token}`) return;
  const notice = signedOutBy(res.status, await res.text().catch(() => ""));
  if (!notice || resolveSettings().token !== current.token) return;
  console.error(`Connexion : ${notice}`);
  changed(forgetKey(notice));
}
