/**
 * Messages (iMessage, SMS) et appels du Mac, lus dans leurs bases (deviceNative.ts) : `~/Library/Messages/chat.db` et
 * `~/Library/Application Support/CallHistoryDB/CallHistory.storedata` (les appels de l'iPhone y arrivent par iCloud).
 * macOS les protège : il faut l'accès complet au disque, qu'aucune fenêtre ne demande (l'utilisateur l'active dans
 * Réglages Système). Lecture seule, par `node:sqlite`, sans rien de l'app : tout se teste avec de fausses bases
 * (test/macMessages.test.ts).
 *
 * - Les dates de Messages sont en nanosecondes depuis le 1er janvier 2001 (en secondes avant 2017) ; celles des appels,
 *   en secondes depuis la même date.
 * - Depuis macOS 13, le texte d'un message est souvent dans `attributedBody` (une NSAttributedString archivée) et plus
 *   dans `text` : `typedText` l'en sort.
 * - Ni les réactions (tapbacks), ni les événements de groupe : seulement les vrais messages.
 * - Les codes à usage unique (connexion, paiement, porte) ne sortent jamais d'ici : `maskCodes` les remplace dans tout
 *   message lu, et une recherche ne rend pas un message qu'elle n'a trouvé que dans un code (sinon un agent pourrait
 *   deviner un code chiffre par chiffre).
 */
import { closeSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const APPLE_EPOCH = 978_307_200_000;

/** Les bases, que les tests remplacent par les leurs. */
export const messagesDb = () => process.env.ORION_MESSAGES_DB || join(homedir(), "Library/Messages/chat.db");
export const callsDb = () => process.env.ORION_CALLS_DB || join(homedir(), "Library/Application Support/CallHistoryDB/CallHistory.storedata");

/** macOS laisse Orion lire ce fichier (l'accès complet au disque) ; false s'il refuse, ou si le fichier manque. */
export function canRead(path: string): boolean {
  try {
    closeSync(openSync(path, "r"));
    return true;
  } catch {
    return false;
  }
}

export function open(path: string): DatabaseSync {
  return new DatabaseSync(path, { readOnly: true });
}

/** Une date de Messages (ns ou s depuis 2001) en millisecondes depuis 1970. */
export function appleDate(value: unknown): number {
  const n = Number(value ?? 0);
  return Math.round((n > 1e12 ? n / 1e6 : n * 1000) + APPLE_EPOCH);
}

/** Le texte d'un `attributedBody` (typedstream de NSAttributedString) : la chaîne qui suit « NSString ». */
export function typedText(blob: Uint8Array | null | undefined): string | null {
  if (!blob || blob.length === 0) return null;
  const buf = Buffer.from(blob);
  const at = buf.indexOf("NSString");
  if (at < 0) return null;
  let i = at + "NSString".length + 5;
  if (i >= buf.length) return null;
  let length = buf[i];
  i += 1;
  if (length === 0x81) {
    length = buf.readUInt16LE(i);
    i += 2;
  } else if (length === 0x82) {
    length = buf.readUInt32LE(i);
    i += 4;
  }
  return buf.subarray(i, i + length).toString("utf8");
}

/** Le texte lisible d'un message : sans le caractère qui marque une pièce jointe. */
function messageText(text: unknown, body: unknown): string {
  const raw = typeof text === "string" && text ? text : (typedText(body as Uint8Array | null) ?? "");
  return raw.replace(/￼/g, "").trim();
}

/** Les chiffres d'un numéro, sans le 0 ni l'indicatif : les 9 derniers suffisent à le reconnaître. */
export function phoneKey(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  return digits.length >= 6 ? digits.slice(-9) : null;
}

/** La clé d'un identifiant de Messages (numéro ou e-mail), pour les comparer. */
export function handleKey(value: string): string {
  return value.includes("@") ? value.trim().toLowerCase() : (phoneKey(value) ?? value.trim().toLowerCase());
}

const REAL = "m.item_type = 0 AND m.associated_message_type = 0";
/** La date d'un message en millisecondes depuis 1970, calculée par SQLite : en nanosecondes, elle dépasse ce que JavaScript sait tenir. */
const AT = `((CASE WHEN m.date > 1000000000000 THEN m.date / 1000000 ELSE m.date * 1000 END) + ${APPLE_EPOCH}) AS at`;

export type Chat = { id: number; guid: string; title: string; service: string; members: string[]; group: boolean };
export type Message = { at: number; fromMe: boolean; sender?: string; text: string; attachment: boolean; chat: number };

function chatOf(db: DatabaseSync, row: Record<string, unknown>): Chat {
  const members = (db.prepare("SELECT h.id FROM chat_handle_join chj JOIN handle h ON h.ROWID = chj.handle_id WHERE chj.chat_id = ?").all(row.id as number) as { id: string }[]).map((r) => r.id);
  return {
    id: row.id as number,
    guid: String(row.guid ?? ""),
    title: String(row.title ?? ""),
    service: String(row.service ?? ""),
    members,
    group: members.length > 1,
  };
}

// ---------------------------------------------------------------- Les codes

/*
 * Les codes de connexion reçus par SMS ou iMessage (ticket #41, version courte, sur le Mac) : quand l'agent se connecte
 * à un site pour l'utilisateur et que la page demande le code qu'elle vient d'envoyer, le Mac le retrouve ici et le tape
 * lui-même dans la page (deviceNative.ts, `loginCode`). Ici, seulement reconnaître :
 *
 * - le code d'un message (`extractCode`) : d'abord la ligne « @site.fr #482913 » que les sites ajoutent pour Safari,
 *   sinon un code à côté d'un mot qui l'annonce ;
 * - s'il vient du site où l'agent se connecte (`belongsTo`) : la ligne « @site », l'expéditeur (« LUMEN »), ou le nom du
 *   site dans le message ;
 * - ce qui ne se lit jamais tout seul (`refusedCategory`) : banque et paiement, récupération de compte, Apple, Google,
 *   Microsoft et Orion lui-même, opérateur, identité numérique. C'est alors à l'utilisateur de le taper.
 *
 * Partout ailleurs (device_messages), les codes sont masqués (`maskCodes`).
 */

export type Site = { domain: string; host: string; names: string[] };
export type Found = { code: string; bound?: string };
/** `user` : un site de « Ne jamais lire les codes de… », dans les Réglages (`neverListed`). */
export type Refusal = "bank" | "payment" | "recovery" | "platform" | "telecom" | "identity" | "user";

/** Les suffixes à deux étiquettes ou plus, où le domaine enregistrable en a une de plus. */
const SUFFIXES = ["co.uk", "org.uk", "ac.uk", "com.au", "co.jp", "com.br", "gouv.fr", "asso.fr", "workers.dev", "pages.dev", "github.io", "vercel.app", "netlify.app", "herokuapp.com"];
/** Des étiquettes qui ne disent rien du site. */
const GENERIC = new Set(["www", "m", "app", "apps", "web", "login", "auth", "account", "accounts", "compte", "comptes", "connexion", "secure", "my", "mon", "id", "sso", "demo", "fr", "com", "net", "org"]);

/** « https://www.lumen-demo.fr/connexion » → le domaine (lumen-demo.fr), l'hôte, et les noms qui le désignent (lumen, demo…). */
export function siteOf(input: string): Site | null {
  let host = input.trim().toLowerCase();
  if (!host) return null;
  try {
    host = new URL(/^[a-z]+:\/\//.test(host) ? host : `https://${host}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
  const labels = host.split(".");
  const suffix = SUFFIXES.find((s) => host === s || host.endsWith(`.${s}`));
  const keep = suffix ? suffix.split(".").length + 1 : 2;
  const domain = labels.slice(-keep).join(".");
  const tail = suffix ? suffix.split(".").length : 1;
  const names = [...new Set(labels.slice(0, labels.length - tail).flatMap((l) => [l.replace(/-/g, ""), ...l.split("-")]).filter((n) => n.length >= 3 && !GENERIC.has(n)))];
  return { domain, host, names };
}

/** Ce qui annonce un code dans un message (pour le lire, ou pour le masquer). */
export const CODE_WORD = /(?<!\p{L})(?:(?:codes?|otp|pin|2fa|digicode|passcode|password)(?!\p{L})|mot de passe|v[ée]rif|connexion|connecter|confirm|s[ée]curit|usage unique|one[- ]time|sign[- ]?in|log[- ]?in|authenti)/iu;
export const DIGITS = /(?<![\p{L}\p{N}.,/:])(?:\d{3,4}[ -]\d{3,4}|\d{4,8})(?!\p{N}|[.,/:]\d|\s?(?:€|eur|\$|%))/giu;
export const MIXED = /(?<![\p{L}\p{N}])(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,10}(?![\p{L}\p{N}])/gu;
/** La ligne des codes liés à un site (WebKit) : « @lumen-demo.fr #482913 ». */
const BOUND = /^@([a-z0-9.-]+\.[a-z]{2,})\s+#([A-Za-z0-9-]{4,12})\s*$/im;

/** Le code d'un message, s'il en a un (sans espace ni tiret) ; `bound` : le site de la ligne « @site #code ». */
export function extractCode(text: string): Found | null {
  if (!text) return null;
  const bound = BOUND.exec(text);
  if (bound) return { code: bound[2].replace(/-/g, ""), bound: bound[1].toLowerCase() };
  if (!CODE_WORD.test(text)) return null;
  const tokens = [...new Set([...(text.match(DIGITS) ?? []), ...(text.match(MIXED) ?? [])].map((t) => t.replace(/[ -]/g, "")))];
  // Deux codes différents dans le même message : on ne devine pas.
  return tokens.length === 1 ? { code: tokens[0] } : null;
}

/** Pour comparer sans majuscules ni accents. */
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Le message vient-il du site ? La ligne « @site », l'expéditeur, ou le nom ou le domaine du site dans le texte. */
export function belongsTo(message: { sender?: string; text: string }, found: Found, site: Site): boolean {
  if (found.bound) {
    const bound = siteOf(found.bound);
    return Boolean(bound && bound.domain === site.domain && (bound.host === site.host || site.host.endsWith(`.${bound.host}`) || bound.host.endsWith(`.${site.host}`) || bound.host === site.domain));
  }
  const sender = fold(message.sender ?? "").replace(/[^a-z0-9]/g, "");
  if (sender && /[a-z]/.test(sender) && site.names.some((n) => sender === n || sender.startsWith(n) || n.startsWith(sender))) return true;
  const text = fold(message.text);
  if (text.includes(site.domain) || text.includes(site.host)) return true;
  return site.names.some((n) => n.length >= 4 && new RegExp(`(?<![a-z0-9])${n}(?![a-z0-9])`).test(text));
}

const BANKS = [
  "bnp", "bnpparibas", "societegenerale", "creditagricole", "lcl", "caisseepargne", "banquepopulaire", "cic", "creditmutuel",
  "labanquepostale", "laposte", "boursobank", "boursorama", "fortuneo", "hellobank", "monabanq", "ing", "axa", "revolut", "n26", "qonto",
  "shine", "nickel", "paypal", "lydia", "sumeria", "wise", "klarna", "alma", "oney", "cofidis", "cetelem", "floa", "younited", "coinbase",
  "binance", "kraken", "stripe", "amex", "americanexpress", "visa", "mastercard", "paylib",
];
const PLATFORMS = ["apple", "icloud", "google", "gmail", "microsoft", "outlook", "hotmail", "1password", "bitwarden", "dashlane", "lastpass", "orionspace", "orion"];
const PAYMENT = /paiement|payer|achat|virement|b[ée]n[ée]ficiaire|3d ?secure|transaction|pr[ée]l[èe]vement|iban|montant|carte bancaire|\d+[,.]\d{2}\s?(?:€|eur)|€\s?\d/iu;
const RECOVERY = /mot de passe oubli|r[ée]initialis|r[ée]cup[ée]ration|nouvelle adresse|nouveau num[ée]ro|changement d'adresse|d[ée]sactiv|reset|recover|forgot/iu;
const TELECOM = /code rio|carte sim|e-?sim|portabilit/iu;
const IDENTITY = /france ?identit|franceconnect|identit[ée] num[ée]rique/iu;

/** Pourquoi ce code ne doit jamais se lire tout seul ; null s'il peut. `site` seul : on vérifie avant de lire. */
export function refusedCategory(site: Site, message?: { sender?: string; text: string }): Refusal | null {
  const sender = fold(message?.sender ?? "").replace(/[^a-z0-9]/g, "");
  // Toutes les étiquettes de l'adresse, jusqu'à la dernière (« mabanque.bnpparibas »), et l'expéditeur.
  const names = [...site.names, ...site.host.split(/[.-]/), site.host.replace(/[.-]/g, ""), ...(sender && /[a-z]/.test(sender) ? [sender] : [])];
  if (names.some((n) => BANKS.includes(n))) return "bank";
  if (names.some((n) => PLATFORMS.includes(n))) return "platform";
  if (IDENTITY.test(site.host)) return "identity";
  const text = message?.text ?? "";
  if (IDENTITY.test(text)) return "identity";
  if (PAYMENT.test(text)) return "payment";
  if (RECOVERY.test(text)) return "recovery";
  if (TELECOM.test(text)) return "telecom";
  return null;
}

/**
 * « Ne jamais lire les codes de… » (Réglages, deviceAccess.ts) : le site lui-même, ou l'expéditeur du code, son nom
 * (« LUMEN ») ou le domaine de son adresse (« Lumen <no-reply@lumen.fr> »). Chaque entrée est un domaine (lumen.fr).
 */
export function neverListed(never: string[], site: Site, sender = ""): boolean {
  const address = /@([a-z0-9.-]+\.[a-z]{2,})>?\s*$/i.exec(sender)?.[1]?.toLowerCase() ?? "";
  const name = fold(sender.replace(/<[^>]*>|\S+@\S+/g, "")).replace(/[^a-z0-9]/g, "");
  return never.some((entry) => {
    const listed = siteOf(entry);
    if (!listed) return false;
    const inside = (host: string) => host === listed.domain || host.endsWith(`.${listed.domain}`);
    return inside(site.host) || (address !== "" && inside(address)) || (name.length >= 3 && listed.names.includes(name));
  });
}

/** Au plus 10 codes tapés (ou liens ouverts) par heure sur ce Mac, et 3 pour un même site. */
export const CODES_PER_HOUR = 10;
export const CODES_PER_SITE = 3;

/** La limite atteinte (`hour` : tous sites ; `site` : celui-ci), ou null. `typed` : ce que le Mac a déjà tapé, et pour quel domaine. */
export function codeLimit(typed: { at: number; domain: string }[], domain: string, now = Date.now()): "hour" | "site" | null {
  const hour = typed.filter((t) => now - t.at < 60 * 60_000);
  if (hour.length >= CODES_PER_HOUR) return "hour";
  if (hour.filter((t) => t.domain === domain).length >= CODES_PER_SITE) return "site";
  return null;
}

export const CODE_MASK = "[code masqué]";

/** Le message, ses codes remplacés quand il parle d'un code ; tel quel sinon. */
export function maskCodes(text: string): string {
  if (!text || !CODE_WORD.test(text)) return text;
  return text.replace(DIGITS, CODE_MASK).replace(MIXED, CODE_MASK);
}

function messageOf(row: Record<string, unknown>): Message {
  return {
    at: Number(row.at),
    fromMe: Number(row.fromMe) === 1,
    ...(row.sender ? { sender: String(row.sender) } : {}),
    text: maskCodes(messageText(row.text, row.body)),
    attachment: Number(row.att) === 1,
    chat: Number(row.chat ?? 0),
  };
}

/** Les dernières conversations, avec leur dernier message et ce qui n'est pas lu. */
export function recentChats(db: DatabaseSync, options: { unread?: boolean; limit: number }): { chat: Chat; last: Message; unread: number }[] {
  const rows = db
    .prepare(
      `SELECT c.ROWID AS id, c.guid, c.display_name AS title, c.service_name AS service,
         ${AT}, m.is_from_me AS fromMe, m.text, m.attributedBody AS body, m.cache_has_attachments AS att, h.id AS sender, c.ROWID AS chat,
         (SELECT count(*) FROM chat_message_join j2 JOIN message m2 ON m2.ROWID = j2.message_id
            WHERE j2.chat_id = c.ROWID AND m2.is_read = 0 AND m2.is_from_me = 0 AND m2.item_type = 0 AND m2.associated_message_type = 0) AS unread
       FROM chat c
       JOIN message m ON m.ROWID = (SELECT max(j.message_id) FROM chat_message_join j JOIN message mm ON mm.ROWID = j.message_id
                                     WHERE j.chat_id = c.ROWID AND mm.item_type = 0 AND mm.associated_message_type = 0)
       LEFT JOIN handle h ON h.ROWID = m.handle_id
       ORDER BY m.date DESC LIMIT ?`,
    )
    .all(options.unread ? 500 : options.limit) as Record<string, unknown>[];
  return rows
    .map((row) => ({ chat: chatOf(db, row), last: messageOf(row), unread: Number(row.unread) }))
    .filter((c) => !options.unread || c.unread > 0)
    .slice(0, options.limit);
}

/** Les conversations de ces personnes (leurs numéros ou e-mails), ou celle de cet identifiant ; les tête-à-tête d'abord. */
export function chatsWith(db: DatabaseSync, handles: string[], guid?: string): Chat[] {
  const all = db.prepare("SELECT ROWID AS id, guid, display_name AS title, service_name AS service, chat_identifier AS ident FROM chat").all() as Record<string, unknown>[];
  if (guid) {
    const exact = all.find((c) => c.guid === guid || c.ident === guid);
    return exact ? [chatOf(db, exact)] : [];
  }
  const keys = new Set(handles.map(handleKey));
  const found = all.map((row) => chatOf(db, row)).filter((c) => c.members.some((m) => keys.has(handleKey(m))));
  const alone = found.filter((c) => !c.group);
  return alone.length ? alone : found;
}

/** Les conversations dont le nom (un groupe nommé) contient ce texte. */
export function chatsNamed(db: DatabaseSync, name: string): Chat[] {
  const rows = db.prepare("SELECT ROWID AS id, guid, display_name AS title, service_name AS service FROM chat WHERE display_name LIKE ? ESCAPE '\\'").all(`%${like(name)}%`) as Record<string, unknown>[];
  return rows.map((row) => chatOf(db, row));
}

/** Les derniers messages de ces conversations, du plus ancien au plus récent. */
export function chatMessages(db: DatabaseSync, chats: number[], limit: number): Message[] {
  if (chats.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT ${AT}, m.is_from_me AS fromMe, m.text, m.attributedBody AS body, m.cache_has_attachments AS att, h.id AS sender, j.chat_id AS chat
       FROM chat_message_join j JOIN message m ON m.ROWID = j.message_id LEFT JOIN handle h ON h.ROWID = m.handle_id
       WHERE j.chat_id IN (${chats.map(() => "?").join(",")}) AND ${REAL}
       ORDER BY m.date DESC LIMIT ?`,
    )
    .all(...chats, limit) as Record<string, unknown>[];
  return rows.map(messageOf).reverse();
}

/** Les messages qui contiennent ce texte, les plus récents d'abord. */
export function searchMessages(db: DatabaseSync, query: string, limit: number): Message[] {
  // `text` se cherche sans majuscules ; `attributedBody` octet par octet : on essaie aussi l'écriture la plus courante.
  const variants = [...new Set([query, query.toLowerCase(), query.charAt(0).toUpperCase() + query.slice(1).toLowerCase()])];
  const rows = db
    .prepare(
      `SELECT ${AT}, m.is_from_me AS fromMe, m.text, m.attributedBody AS body, m.cache_has_attachments AS att, h.id AS sender, j.chat_id AS chat
       FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID LEFT JOIN handle h ON h.ROWID = m.handle_id
       WHERE ${REAL} AND (m.text LIKE ? ESCAPE '\\' OR ${variants.map(() => "instr(m.attributedBody, CAST(? AS BLOB)) > 0").join(" OR ")})
       ORDER BY m.date DESC LIMIT ?`,
    )
    .all(`%${like(query)}%`, ...variants, limit * 2) as Record<string, unknown>[];
  // Trouvé seulement dans un code masqué : on ne le rend pas, sinon chercher « 4 », « 45 »… dévoilerait le code.
  const wanted = fold(query);
  return rows
    .map(messageOf)
    .filter((m) => fold(m.text).includes(wanted))
    .slice(0, limit);
}

export function chatById(db: DatabaseSync, id: number): Chat | undefined {
  const row = db.prepare("SELECT ROWID AS id, guid, display_name AS title, service_name AS service FROM chat WHERE ROWID = ?").get(id) as Record<string, unknown> | undefined;
  return row ? chatOf(db, row) : undefined;
}

/** Le message que tu viens d'envoyer dans cette conversation, s'il est déjà dans la base : envoyé, ou en erreur. */
/**
 * Les messages reçus depuis `since` (ms), le plus récent d'abord, avec leur texte entier : seulement pour y chercher un
 * code de connexion (deviceNative.ts, `loginCode`), jamais pour les montrer à un agent.
 */
export function receivedSince(db: DatabaseSync, since: number, limit = 30): { id: number; at: number; sender: string; service: string; text: string }[] {
  const rows = db
    .prepare(
      `SELECT m.ROWID AS id, ${AT}, m.text, m.attributedBody AS body, h.id AS sender, COALESCE(h.service, '') AS service
       FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id
       WHERE ${REAL} AND m.is_from_me = 0 AND ((CASE WHEN m.date > 1000000000000 THEN m.date / 1000000 ELSE m.date * 1000 END) + ${APPLE_EPOCH}) >= ?
       ORDER BY m.date DESC LIMIT ?`,
    )
    .all(since, limit) as Record<string, unknown>[];
  return rows.map((r) => ({ id: Number(r.id), at: Number(r.at), sender: String(r.sender ?? ""), service: String(r.service ?? ""), text: messageText(r.text, r.body) }));
}

export type Incoming = { rowid: number; guid: string; at: number; sender: string; text: string };

/**
 * Les messages reçus après `rowid` (le curseur des routines « Quand un message arrive », messageTriggers.ts), du plus
 * ancien au plus récent : jamais les siens, ni les réactions, ni les événements de groupe. Le texte, ses codes masqués.
 */
export function messagesAfter(db: DatabaseSync, rowid: number, limit = 200): Incoming[] {
  const rows = db
    .prepare(
      `SELECT m.ROWID AS id, m.guid, ${AT}, m.text, m.attributedBody AS body, h.id AS sender
       FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id
       WHERE m.ROWID > ? AND m.is_from_me = 0 AND ${REAL}
       ORDER BY m.ROWID LIMIT ?`,
    )
    .all(rowid, limit) as Record<string, unknown>[];
  return rows.map((r) => ({ rowid: Number(r.id), guid: String(r.guid ?? r.id), at: Number(r.at), sender: String(r.sender ?? ""), text: maskCodes(messageText(r.text, r.body)) }));
}

/** Le dernier message de la base : là où un curseur neuf commence. */
export function lastRowid(db: DatabaseSync): number {
  return Number((db.prepare("SELECT max(ROWID) AS id FROM message").get() as { id: number | null } | undefined)?.id ?? 0);
}

export function sentSince(db: DatabaseSync, target: string, text: string, since: number): { error: boolean } | null {
  const rows = db
    .prepare(
      `SELECT m.text, m.attributedBody AS body, m.error, ${AT}, c.guid, c.chat_identifier AS ident, h.id AS handle
       FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID JOIN chat c ON c.ROWID = j.chat_id LEFT JOIN handle h ON h.ROWID = m.handle_id
       WHERE m.is_from_me = 1 ORDER BY m.date DESC LIMIT 20`,
    )
    .all() as Record<string, unknown>[];
  const key = handleKey(target);
  const mine = rows.find(
    (r) =>
      Number(r.at) >= since - 5000 &&
      messageText(r.text, r.body) === text.trim() &&
      (r.guid === target || r.ident === target || handleKey(String(r.ident ?? "")) === key || handleKey(String(r.handle ?? "")) === key),
  );
  return mine ? { error: Number(mine.error ?? 0) !== 0 } : null;
}

// ---------------------------------------------------------------- Les appels

export type Call = { at: number; duration: number; outgoing: boolean; answered: boolean; number: string; name?: string; kind: string };

const PROVIDERS: Record<string, string> = { "com.apple.Telephony": "téléphone", "com.apple.FaceTime": "FaceTime", "net.whatsapp.WhatsApp": "WhatsApp" };

function callKind(type: number, provider: string): string {
  if (type === 8) return "FaceTime vidéo";
  if (type === 16) return "FaceTime audio";
  if (PROVIDERS[provider]) return PROVIDERS[provider];
  if (type === 1 || !provider) return "téléphone";
  return provider.split(".").pop() ?? provider;
}

/** Les appels entre deux dates, les plus récents d'abord. Les colonnes manquantes (selon la version de macOS) restent vides. */
export function callHistory(db: DatabaseSync, options: { from: number; to: number; limit: number }): Call[] {
  const columns = new Set((db.prepare("PRAGMA table_info(ZCALLRECORD)").all() as { name: string }[]).map((c) => c.name));
  const col = (name: string, as: string, expr = name) => (columns.has(name) ? `${expr} AS ${as}` : `NULL AS ${as}`);
  const rows = db
    .prepare(
      `SELECT ${col("ZDATE", "date")}, ${col("ZDURATION", "duration")}, ${col("ZORIGINATED", "outgoing")}, ${col("ZANSWERED", "answered")},
         ${col("ZADDRESS", "address", "CAST(ZADDRESS AS TEXT)")}, ${col("ZNAME", "name")}, ${col("ZCALLTYPE", "type")}, ${col("ZSERVICE_PROVIDER", "provider")}
       FROM ZCALLRECORD WHERE ZDATE >= ? AND ZDATE < ? ORDER BY ZDATE DESC LIMIT ?`,
    )
    .all((options.from - APPLE_EPOCH) / 1000, (options.to - APPLE_EPOCH) / 1000, options.limit) as Record<string, unknown>[];
  return rows.map((r) => ({
    at: Math.round(Number(r.date) * 1000 + APPLE_EPOCH),
    duration: Math.round(Number(r.duration ?? 0)),
    outgoing: Number(r.outgoing) === 1,
    answered: Number(r.answered) === 1,
    number: String(r.address ?? "").trim(),
    ...(r.name ? { name: String(r.name) } : {}),
    kind: callKind(Number(r.type ?? 0), String(r.provider ?? "")),
  }));
}

function like(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}
