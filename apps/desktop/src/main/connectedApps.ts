/**
 * Les applications connectées de l'utilisateur, gardées ici pour la consigne de chaque tâche (persona.ts,
 * reflexText.ts) : l'agent sait où chercher avant de lui demander quoi que ce soit.
 *
 * La liste vient de ton serveur (`/orion/v1/apps/accounts`, docs/connecteurs.md). Elle est relue quand le service est
 * joint, puis avant une tâche si elle a plus de 2 minutes, sans retarder la tâche de plus d'une seconde et demie : si
 * le serveur tarde, la tâche part avec la liste d'avant. La fenêtre des applications la tient aussi à jour quand elle
 * relit les comptes, et un compte connecté, renommé ou retiré la fait relire à la tâche suivante.
 */
import type { ConnectedApp } from "../shared/types";
import { accountsFrom, catalogFrom } from "./account";
import { appsLine } from "./reflexText";
import { fetchService, onServiceReady, serviceHas } from "./sync";

const FRESH_MS = 2 * 60_000;
/** Un serveur qui n'a pas répondu n'est pas relu avant 30 secondes : les tâches suivantes partent sans attendre. */
const RETRY_MS = 30_000;
const WAIT_MS = 1_500;
const TIMEOUT_MS = 10_000;

let accounts: ConnectedApp[] | null = null;
/** Le nom de chaque application (`gmail` → Gmail), lu une fois dans le catalogue. */
const names = new Map<string, string>();
let readAt = 0;
let triedAt = 0;
let reading: Promise<void> | null = null;

async function read(): Promise<void> {
  const res = await fetchService("/apps/accounts", { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return;
  const body = (await res.json().catch(() => null)) as { accounts?: unknown } | null;
  // Une réponse illisible n'est pas « aucune application » : on garde la liste d'avant.
  if (!Array.isArray(body?.accounts)) return;
  rememberApps(accountsFrom(body));
  if (names.size > 0) return;
  const catalog = await fetchService("/apps/catalog", { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (catalog.ok) for (const app of catalogFrom(await catalog.json().catch(() => null))) names.set(app.toolkit, app.name);
}

/** Relit la liste en arrière-plan, une lecture à la fois ; une erreur garde la liste d'avant. */
function reread(): Promise<void> {
  triedAt = Date.now();
  reading ??= read()
    .catch(() => {})
    .finally(() => (reading = null));
  return reading;
}

/** Le service vient d'être joint (peut-être un autre serveur) : on oublie l'ancienne liste et on relit. */
export function startConnectedApps(): void {
  onServiceReady(() => {
    accounts = null;
    readAt = 0;
    if (serviceHas("apps")) void reread();
  });
}

/** La fenêtre vient de relire les comptes : la consigne suit. */
export function rememberApps(list: ConnectedApp[]): ConnectedApp[] {
  accounts = list;
  readAt = Date.now();
  return list;
}

/** Un compte a été connecté, renommé ou retiré : la tâche suivante relit la liste. */
export function appsChanged(): void {
  readAt = 0;
  triedAt = 0;
}

/** Avant une tâche : une liste de moins de 2 minutes, ou ce que le serveur donne en une seconde et demie. */
export async function freshApps(): Promise<void> {
  if (!serviceHas("apps")) return;
  const now = Date.now();
  // Une lecture déjà en cours (le service vient d'être joint) : on l'attend aussi, dans la même limite.
  const pending = now - readAt >= FRESH_MS && now - triedAt >= RETRY_MS ? reread() : reading;
  if (pending) await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, WAIT_MS))]);
}

/** Pour la consigne : où l'agent cherche en premier. Rien tant que la liste n'est pas connue. */
export function appsNotes(): string[] {
  return serviceHas("apps") ? [appsLine(accounts, names)] : [];
}
