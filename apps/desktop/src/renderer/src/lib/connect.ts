/**
 * La carte « Connecter » d'une réponse (bloc ```orion-connect```) : l'agent a besoin d'une application qui n'est pas
 * connectée, ou dont le compte a expiré. Ici, la logique sans interface : trouver l'application dans le catalogue de ton
 * serveur, savoir quoi proposer d'après tes comptes, et le texte qui relance l'agent une fois connecté.
 * L'interface est dans Proposals.tsx, le suivi de l'autorisation dans connections.tsx.
 */
import type { CatalogApp, ConnectedApp } from "@shared/types";

/** Ce que l'agent écrit dans le bloc. Les anciens blocs (d'avant les connecteurs) n'avaient que `app`. */
export type ConnectBlock = {
  /** Le slug de l'application chez Composio : `gmail`, `googlecalendar`, `notion`… */
  toolkit?: string;
  /** Son nom, en secours si le slug ne correspond à rien. */
  app?: string;
  /** Pourquoi l'agent en a besoin, en une phrase. */
  why?: string;
  /** Le nom d'un compte à reconnecter, ou à créer sous ce nom (« Travail »). */
  account?: string;
};

/** Ce que la carte propose. */
export type CardState =
  | { kind: "connect"; alias?: string }
  | { kind: "reconnect"; account: ConnectedApp }
  | { kind: "connected"; account: ConnectedApp };

/** Le bloc, s'il est complet : du JSON avec au moins un slug ou un nom. null : encore en cours d'écriture, ou illisible. */
export function parseBlock(json: string): ConnectBlock | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object") return null;
  const text = (key: string) => {
    const value = (raw as Record<string, unknown>)[key];
    return typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : undefined;
  };
  const block: ConnectBlock = { toolkit: text("toolkit"), app: text("app"), why: text("why"), account: text("account") };
  return block.toolkit || block.app ? block : null;
}

/** Pour comparer des noms : sans casse, sans accents, sans espaces ni ponctuation (« Google Agenda » = « googleagenda »). */
function key(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** L'application du bloc dans le catalogue : par son slug, sinon par son nom. null : ton serveur ne la propose pas. */
export function resolveApp(block: ConnectBlock, catalog: CatalogApp[]): CatalogApp | null {
  const wanted = [block.toolkit, block.app].filter((v): v is string => !!v).map(key);
  for (const value of wanted) {
    const hit = catalog.find((app) => key(app.toolkit) === value) ?? catalog.find((app) => key(app.name) === value);
    if (hit) return hit;
  }
  return null;
}

/**
 * Quoi proposer, d'après tes comptes de cette application. Un compte nommé dans le bloc passe d'abord : à reconnecter
 * s'il a expiré, connecté s'il marche, sinon un nouveau compte sous ce nom. Sans nom : un compte qui marche suffit ;
 * sinon on reconnecte celui qui a expiré ; sinon on en connecte un.
 */
export function cardState(toolkit: string, accounts: ConnectedApp[], alias?: string): CardState {
  const mine = accounts.filter((a) => a.toolkit === toolkit);
  const broken = (a: ConnectedApp) => a.status === "expired" || a.status === "failed";
  if (alias) {
    const named = mine.find((a) => a.alias !== null && key(a.alias) === key(alias));
    if (named && named.status === "active") return { kind: "connected", account: named };
    if (named && broken(named)) return { kind: "reconnect", account: named };
    if (!named) return { kind: "connect", alias };
  }
  const active = mine.find((a) => a.status === "active");
  if (active) return { kind: "connected", account: active };
  const expired = mine.find(broken);
  if (expired) return { kind: "reconnect", account: expired };
  return { kind: "connect" };
}

/** Un compte à clé créé un peu avant le clic, d'après l'horloge de Composio, compte quand même. */
const CLOCK_MS = 60_000;

/**
 * Le compte d'une autorisation suivie : le même identifiant ; ou, pour une application à clé (un formulaire, `kl_…`),
 * le compte actif de la même application créé depuis le clic, qui en prend la place une fois le formulaire envoyé.
 */
export function linkedAccount(waited: { accountId: string; toolkit: string; since: number }, accounts: ConnectedApp[]): ConnectedApp | undefined {
  const same = accounts.find((a) => a.id === waited.accountId);
  if (same || !waited.accountId.startsWith("kl_")) return same;
  return accounts.find((a) => a.toolkit === waited.toolkit && a.status === "active" && a.createdAt >= waited.since - CLOCK_MS);
}

/** Le nom d'un compte à l'écran : son nom à lui, et son adresse quand on la connaît (« Perso, moi@gmail.com »). */
export function accountLabel(account: ConnectedApp): string {
  return [account.alias, account.identity].filter(Boolean).join(", ");
}

/** Ce que l'app répond à l'agent quand le compte est connecté : il reprend la tâche. */
export function continueText(app: CatalogApp, account?: ConnectedApp): string {
  const label = account ? accountLabel(account) : "";
  return `C'est connecté : ${app.name}${label ? ` (${label})` : ""}. Tu peux continuer.`;
}

/** Une application connectée qu'on peut @mentionner (« @Replicate ») : son slug, son nom, son logo et ses comptes. */
export type MentionApp = { toolkit: string; name: string; logo?: string; accounts: ConnectedApp[] };

/**
 * Les applications qu'on peut @mentionner : une par application, avec ses comptes qui marchent ou qui ont expiré
 * (l'agent propose alors de le reconnecter), comme dans la consigne de l'agent. Rien tant que le catalogue n'est pas
 * lu : c'est lui qui donne le nom (« Google Drive », pas « googledrive »).
 */
export function mentionApps(accounts: readonly ConnectedApp[] | null, catalog: readonly CatalogApp[] | null): MentionApp[] {
  if (!accounts || !catalog) return [];
  const byToolkit = new Map<string, MentionApp>();
  for (const account of accounts) {
    if (account.status !== "active" && account.status !== "expired") continue;
    const known = byToolkit.get(account.toolkit);
    if (known) {
      known.accounts.push(account);
      continue;
    }
    const app = catalog.find((c) => c.toolkit === account.toolkit);
    byToolkit.set(account.toolkit, { toolkit: account.toolkit, name: app?.name ?? account.toolkit, logo: app?.logo || undefined, accounts: [account] });
  }
  return [...byToolkit.values()].sort((a, b) => a.name.localeCompare(b.name, "fr"));
}
