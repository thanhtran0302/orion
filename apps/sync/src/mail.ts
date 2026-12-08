/**
 * Lire les mails de l'utilisateur sans faire travailler l'agent (ticket 12, les attentes) : le service cherche dans ses
 * boîtes Gmail connectées par le même chemin que l'agent, le serveur MCP des applications de compte.orionspace.app
 * (`/api/connect/mcp`, avec la clé de ce serveur ; apps.ts), en appelant lui-même l'outil GMAIL_FETCH_EMAILS de
 * Composio. Une recherche par boîte, en métadonnées seulement (expéditeur, sujet, aperçu, date).
 *
 * Chaque appel compte comme un appel d'outil chez Composio : les attentes et les routines sur événement cherchent toutes
 * ensemble (`watchMail`), une recherche par boîte, au plus toutes les 10 minutes quand une routine écoute les mails,
 * toutes les 30 minutes quand seules des attentes sont ouvertes, et pas du tout sinon.
 */
import { appsAvailable } from "./apps.ts";
import { mailCursors, saveMailCursor } from "./db.ts";

const ISSUER = (process.env.ACCOUNT_ISSUER ?? "").replace(/\/+$/, "");
const SERVER_KEY = process.env.ACCOUNT_SERVER_KEY ?? "";
const TIMEOUT_MS = 60_000;
const PROTOCOL = "2025-06-18";

/** `to` : les destinataires, quand Gmail les donne (un mail envoyé, pour le cerveau la nuit : brainMail.ts). */
export type Mail = { id: string; threadId?: string; from: string; to?: string; subject: string; preview: string; at: number; account: string };

let session = "";

async function rpc(method: string, params: unknown, id?: number): Promise<unknown> {
  const res = await fetch(`${ISSUER}/api/connect/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${SERVER_KEY}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "Mcp-Protocol-Version": PROTOCOL,
      ...(session ? { "Mcp-Session-Id": session } : {}),
    },
    body: JSON.stringify(id === undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  session = res.headers.get("mcp-session-id") ?? session;
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`Applications : ${res.status} ${text.slice(0, 200)}`), { status: res.status });
  // Streamable HTTP : du JSON, ou un flux d'événements dont les lignes `data:` portent le JSON.
  const body = text.trimStart().startsWith("{") ? text : text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("");
  return body ? JSON.parse(body) : null;
}

async function open(): Promise<void> {
  session = "";
  await rpc("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "orion-sync", version: "1" } }, 1);
  await rpc("notifications/initialized", {});
}

/**
 * Un outil, dans la session gardée (rouverte une fois si Composio l'a oubliée). `once` : un envoi, qui ne se relance
 * que si l'appel a été refusé avant de rien faire (une session oubliée : 4xx, ou une erreur JSON-RPC). Un délai dépassé,
 * un 5xx ou une réponse illisible ne disent pas si le mail est parti : le relancer pouvait l'envoyer deux fois.
 */
async function call(name: string, args: Record<string, unknown>, once = false): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!session) await open();
    let refused = false;
    try {
      const reply = (await rpc("tools/call", { name, arguments: args }, 2)) as { result?: { content?: { text?: string }[] }; error?: { message?: string } };
      if (reply?.error) {
        refused = true;
        throw new Error(reply.error.message ?? "erreur");
      }
      const text = reply?.result?.content?.[0]?.text ?? "null";
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    } catch (e) {
      session = "";
      const status = (e as { status?: number }).status;
      if (attempt === 1 || (once && !refused && !(status !== undefined && status >= 400 && status < 500))) throw e;
    }
  }
  return null;
}

/** Un outil des applications connectées, appelé par le service lui-même (le brief, la vue Mail, l'agenda). */
export const callApps = (name: string, args: Record<string, unknown>): Promise<unknown> => call(name, args);
/** Un envoi accepté plus tard (sends.ts) : jamais relancé s'il a pu partir. */
export const sendApps = (name: string, args: Record<string, unknown>): Promise<unknown> => call(name, args, true);

export function mailAvailable(): boolean {
  return appsAvailable();
}

/** Un compte connecté chez compte.orionspace.app : `name`, ce que l'outil reçoit en `account` (l'adresse le plus souvent). */
export type Account = { id: string; toolkit: string; name: string; status: string };

/** Les comptes connectés de ce serveur, actifs ou non (un compte à reconnecter n'est pas `active`). */
export async function connectedAccounts(): Promise<Account[]> {
  const res = await fetch(`${ISSUER}/api/connect/accounts`, { headers: { Authorization: `Bearer ${SERVER_KEY}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Applications : ${res.status}`);
  const { accounts = [] } = (await res.json()) as { accounts?: { id: string; toolkit: string; alias: string | null; status: string }[] };
  return accounts.map((a) => ({ id: a.id, toolkit: a.toolkit, name: a.alias ?? a.id, status: a.status }));
}

/** Les boîtes Gmail connectées (leur nom, l'adresse le plus souvent), pour les chercher une à une. */
export async function gmailAccounts(): Promise<string[]> {
  return (await connectedAccounts()).filter((a) => a.toolkit === "gmail" && a.status === "active").map((a) => a.name);
}

/** Les mails d'une boîte qui répondent à `query` (la recherche de Gmail : `from:… after:…`), du plus récent au plus ancien. */
export async function searchMail(account: string, query: string, max = 20, thought = "Orion Sync : une attente vérifie si la réponse est arrivée."): Promise<Mail[]> {
  const out = (await call("COMPOSIO_MULTI_EXECUTE_TOOL", {
    tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: { query, max_results: max, verbose: false }, account }],
    thought,
  })) as { data?: { results?: { error?: string; response?: { data?: { messages?: Record<string, unknown>[] } } }[] } } | null;
  const result = out?.data?.results?.[0];
  if (result?.error) throw new Error(`Gmail (${account}) : ${String(result.error).slice(0, 200)}`);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return (result?.response?.data?.messages ?? [])
    .map((m) => ({
      id: str(m.messageId),
      threadId: str(m.threadId) || undefined,
      from: str(m.sender),
      ...(str(m.to) ? { to: str(m.to).slice(0, 600) } : {}),
      subject: str(m.subject),
      // L'aperçu : `{ body, subject }`.
      preview: str((m.preview as { body?: unknown } | undefined)?.body ?? m.preview).replace(/\s+/g, " ").trim().slice(0, 600),
      at: Date.parse(str(m.messageTimestamp)) || 0,
      account,
    }))
    .filter((m) => m.id)
    .sort((a, b) => b.at - a.at);
}

/**
 * Tous les mails de `query` (une recherche `after:…`), page par page, du plus récent au plus ancien : `before:` le plus
 * ancien déjà rendu. Une seule page (les `perPage` plus récents) faisait perdre les plus anciens quand il en était
 * arrivé davantage depuis la lecture d'avant (un service arrêté quelques heures). `complete` : faux quand la dernière
 * page permise était encore pleine (au-delà de `pages`, les plus anciens restent de côté).
 */
export async function searchAllMail(account: string, query: string, perPage: number, pages: number, thought?: string): Promise<{ mails: Mail[]; complete: boolean }> {
  const found = new Map<string, Mail>();
  let before: number | undefined;
  for (let page = 0; page < pages; page++) {
    const mails = await searchMail(account, before === undefined ? query : `${query} before:${before}`, perPage, thought);
    let added = 0;
    for (const m of mails) {
      if (found.has(m.id)) continue;
      found.set(m.id, m);
      added++;
    }
    const all = () => [...found.values()].sort((a, b) => b.at - a.at);
    if (mails.length < perPage) return { mails: all(), complete: true };
    // La seconde du plus ancien est relue (Gmail date à la seconde) ; les doublons sont écartés par leur identifiant.
    const oldest = Math.min(...mails.map((m) => m.at).filter((at) => at > 0));
    const next = Number.isFinite(oldest) ? Math.floor(oldest / 1000) + 1 : undefined;
    if (!added || next === undefined || (before !== undefined && next >= before)) return { mails: all(), complete: false };
    before = next;
  }
  return { mails: [...found.values()].sort((a, b) => b.at - a.at), complete: false };
}

/**
 * Le texte entier d'un mail (GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID, une lecture), pour le brouillon de sa réponse (drafts.ts)
 * ou le cerveau, la nuit (brainMail.ts).
 * null : la réponse n'a pas de texte qu'on sache lire.
 */
export async function readMessage(account: string, messageId: string, thought = "Orion Sync : le brief du matin lit un mail important pour préparer le brouillon de sa réponse."): Promise<string | null> {
  const out = (await call("COMPOSIO_MULTI_EXECUTE_TOOL", {
    tools: [{ tool_slug: "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", arguments: { message_id: messageId }, account }],
    thought,
  })) as { data?: { results?: { error?: string; response?: { data?: Record<string, unknown> } }[] } } | null;
  const result = out?.data?.results?.[0];
  if (result?.error) throw new Error(`Gmail (${account}) : ${String(result.error).slice(0, 200)}`);
  const data = result?.response?.data ?? {};
  const text = data.messageText ?? (data.preview as { body?: unknown } | undefined)?.body;
  return typeof text === "string" && text.trim() ? text : null;
}

// ---------------------------------------------------------------- L'expéditeur

/** `from` : un domaine ou une adresse, sans « @ » devant (« hexa.com », « jean@hexa.com »). */
export function senderOf(from: unknown): string | undefined {
  if (typeof from !== "string") return undefined;
  const s = from.trim().toLowerCase().replace(/^.*<([^>]+)>.*$/, "$1").replace(/^@/, "");
  return /^([a-z0-9._%+-]+@)?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) ? s : undefined;
}

/**
 * L'adresse d'un expéditeur (« Hexa RH <rh@hexa.com> » → rh@hexa.com), jamais son nom affiché : la dernière, en fin de
 * ligne. Un nom affiché « <rh@hexa.com> » devant <a@evil.com> ne se fait pas passer pour rh@hexa.com.
 */
export function addressOf(from: string): string {
  return (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
}

/** Le mail vient-il de cet expéditeur (l'adresse, ou le domaine et ses sous-domaines) ? */
export function sentBy(m: Pick<Mail, "from">, sender: string): boolean {
  const address = addressOf(m.from);
  return sender.includes("@") ? address === sender : address.endsWith(`@${sender}`) || address.endsWith(`.${sender}`);
}

/** Le mail est-il de l'expéditeur attendu, et arrivé après l'attente ? */
export function fromSender(m: Mail, sender: string, since: number): boolean {
  return sentBy(m, sender) && m.at >= since - 60_000;
}

// ---------------------------------------------------------------- La lecture commune (attentes et routines)

/**
 * Ce qu'un lecteur (les attentes, les routines sur événement) veut voir passer : des termes de recherche de Gmail
 * (`from:hexa.com`, `subject:"sortie"`), depuis quand au plus tôt, et tous les combien. null : rien à chercher.
 */
export type MailWatcher = {
  wants: () => Promise<{ terms: string[]; since: number; every: number } | null>;
  /** Les nouveaux mails de la lecture (toutes les boîtes), du plus ancien au plus récent. */
  seen: (mails: Mail[]) => Promise<void>;
};

const TICK_MS = Number(process.env.MAIL_TICK_MS ?? 60_000);
/** Gmail date ses mails à la seconde, et un mail arrive parfois en retard : chaque lecture reprend 2 minutes en arrière. */
const OVERLAP_MS = 2 * 60_000;
/** Une boîte jamais lue ne remonte pas plus loin que 30 jours. */
const MAX_BACK_MS = 30 * 86_400_000;
const PER_READ = 25;
/** Au plus 4 pages par lecture (100 mails) : au-delà, les plus anciens d'un très long arrêt restent de côté. */
const READ_PAGES = 4;

const watchers = new Map<string, MailWatcher>();
let lastRead = 0;
let ticking = false;

/** Un lecteur de plus ; la lecture commence avec le premier. */
export function watchMailFor(name: string, watcher: MailWatcher): void {
  watchers.set(name, watcher);
  if (ticking || !mailAvailable()) return;
  ticking = true;
  const tick = () => {
    void watchMail()
      .catch((e: unknown) => console.error("Mails :", (e as Error).message))
      .finally(() => setTimeout(tick, TICK_MS).unref());
  };
  setTimeout(tick, Math.min(TICK_MS, 10_000)).unref();
}

/** La recherche d'une boîte : les nouveaux mails des autres (`-from:me`) qui répondent à l'un des termes (`{…}` : ou). */
export function watchQuery(terms: string[], since: number): string {
  return `after:${Math.floor(since / 1000)} -from:me {${[...new Set(terms)].join(" ")}}`;
}

/**
 * Une lecture, si elle est due : une recherche par boîte pour tous les lecteurs à la fois, puis chacun reçoit les mails
 * et garde ceux qui le concernent. `force` : maintenant, même si la dernière est récente.
 */
export async function watchMail(now = Date.now(), force = false): Promise<void> {
  const wanted: { watcher: MailWatcher; terms: string[]; since: number; every: number }[] = [];
  for (const watcher of watchers.values()) {
    const w = await watcher.wants().catch(() => null);
    if (w && w.terms.length) wanted.push({ watcher, ...w });
  }
  if (wanted.length === 0) return;
  const every = Math.min(...wanted.map((w) => w.every));
  if (!force && now - lastRead < every) return;
  lastRead = now;
  const terms = wanted.flatMap((w) => w.terms);
  const earliest = Math.max(Math.min(...wanted.map((w) => w.since)), now - MAX_BACK_MS);
  const cursors = await mailCursors();
  const mails: Mail[] = [];
  for (const account of await gmailAccounts()) {
    const since = (cursors.get(account) ?? earliest) - OVERLAP_MS;
    try {
      const { mails: found } = await searchAllMail(account, watchQuery(terms, since), PER_READ, READ_PAGES, "Orion Sync : les attentes et les routines regardent les nouveaux mails.");
      // Le service n'est pas l'utilisateur : un mail de sa propre boîte ne compte jamais.
      mails.push(...found.filter((m) => addressOf(m.from) !== account.toLowerCase()));
      await saveMailCursor(account, now);
    } catch (e) {
      console.error("Mails :", (e as Error).message);
    }
  }
  mails.sort((a, b) => a.at - b.at);
  for (const w of wanted) await w.watcher.seen(mails).catch((e: unknown) => console.error("Mails :", e));
}
