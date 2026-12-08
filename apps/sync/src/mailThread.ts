/**
 * Un fil Gmail tel que la vue Mail le montre (ticket 29, mailDirect.ts) : la réponse de GMAIL_FETCH_MESSAGE_BY_THREAD_ID
 * (Composio), relue sans rien supposer de sa forme (les champs de Composio, `messageText`, `sender`, `attachmentList`,
 * ou ceux de l'API de Gmail, `payload.headers`, `payload.parts`), devient des messages en paragraphes.
 *
 * - **Jamais de HTML** : le texte, découpé en paragraphes de morceaux `{ text, url? }`. Un lien n'a d'adresse que s'il
 *   est en https, sans identifiant dedans ; sinon il reste du texte. Pas d'image, de style, de script ni de texte caché.
 * - **Ce qu'il cite** (« Le 3 nov., Jean a écrit : », `gmail_quote`, `blockquote`) à part, dans `quote`, que la vue
 *   replie : le fil montre déjà les messages précédents.
 * - **Les pièces jointes** : leur nom, leur sorte et leur taille, rien d'autre.
 * - Plafonds : 20 messages (les plus récents), 300 paragraphes et 30 000 caractères par message.
 */

export type Segment = { text: string; url?: string };
export type Paragraph = Segment[];
export type Attachment = { name: string; mime?: string; size?: number };
export type ThreadMessage = {
  id: string;
  from: string;
  to: string[];
  cc: string[];
  at: number;
  unread: boolean;
  inbox: boolean;
  parts: Paragraph[];
  quote: Paragraph[];
  attachments: Attachment[];
  truncated?: true;
};
export type MailThread = {
  id: string;
  account: string;
  subject: string;
  /** Au moins un message du fil est dans la boîte de réception. */
  inbox: boolean;
  /** Au moins un message n'est pas lu. */
  unread: boolean;
  messages: ThreadMessage[];
  /** Les messages plus anciens, non montrés. */
  more?: number;
};

const MAX_MESSAGES = 20;
const MAX_PARAGRAPHS = 300;
const MAX_CHARS = 30_000;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

// ---------------------------------------------------------------- Le texte

const ENTITIES: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", laquo: "«",
  raquo: "»", hellip: "…", ndash: "–", mdash: "—", copy: "©", reg: "®", trade: "™", euro: "€", deg: "°", middot: "·",
  bull: "•", eacute: "é", egrave: "è", ecirc: "ê", euml: "ë", agrave: "à", acirc: "â", ccedil: "ç", icirc: "î", iuml: "ï",
  ocirc: "ô", ucirc: "û", ugrave: "ù", uuml: "ü", oelig: "œ", Eacute: "É", Egrave: "È", Agrave: "À", Ccedil: "Ç", zwnj: "", zwj: "", shy: "",
};

export function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? all;
  });
}

/** Ce qui ne se voit pas (les caractères de largeur nulle des lettres d'information) part. */
const INVISIBLE = /[​-‏͏­﻿⁠-⁤᠎]/g;

/** Une adresse qu'on peut ouvrir : https, sans identifiant dedans. */
export function safeUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** Ce qu'on montre d'une adresse écrite telle quelle dans le texte : courte, entière ; longue, son site. */
function urlLabel(url: string): string {
  const bare = url.replace(/^https:\/\//, "").replace(/\/$/, "");
  if (bare.length <= 50) return bare;
  try {
    return `${new URL(url).hostname.replace(/^www\./, "")}/…`;
  } catch {
    return bare.slice(0, 50) + "…";
  }
}

const BARE_URL = /https?:\/\/[^\s<>"'()[\]{}]+/gi;

/** Un morceau de texte, avec ses adresses écrites telles quelles devenues des liens (https seulement). */
function withBareLinks(text: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(BARE_URL)) {
    const raw = m[0].replace(/[.,;:!?]+$/, "");
    const url = safeUrl(raw);
    if (!url) continue;
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: urlLabel(url), url });
    last = m.index + raw.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** Les morceaux voisins sans lien se rejoignent ; les vides partent. */
function merged(segments: Segment[]): Paragraph {
  const out: Paragraph = [];
  for (const s of segments) {
    if (!s.text) continue;
    const prev = out.at(-1);
    if (prev && !prev.url && !s.url) prev.text += s.text;
    else out.push({ ...s });
  }
  if (out[0] && !out[0].url) out[0].text = out[0].text.trimStart();
  const end = out.at(-1);
  if (end && !end.url) end.text = end.text.trimEnd();
  return out.filter((s) => s.text);
}

const LINK = /\u0000L(\d+)\u0000/g;

/** Des lignes (les liens marqués `\u0000L<n>\u0000`) en paragraphes, sous les plafonds. */
function paragraphsOf(lines: string[], links: { label: string; url?: string }[], budget: { chars: number; truncated: boolean }): Paragraph[] {
  const out: Paragraph[] = [];
  for (const line of lines) {
    if (out.length >= MAX_PARAGRAPHS || budget.chars <= 0) {
      budget.truncated = true;
      break;
    }
    const segments: Segment[] = [];
    let last = 0;
    for (const m of line.matchAll(LINK)) {
      if (m.index > last) segments.push(...withBareLinks(line.slice(last, m.index)));
      const link = links[Number(m[1])];
      if (link?.label) segments.push(link.url ? { text: link.label, url: link.url } : { text: link.label });
      last = m.index + m[0].length;
    }
    if (last < line.length) segments.push(...withBareLinks(line.slice(last)));
    let p = merged(segments);
    const size = p.reduce((n, s) => n + s.text.length, 0);
    if (!size) continue;
    if (size > budget.chars) {
      p = merged([{ text: p.map((s) => s.text).join("").slice(0, budget.chars) + "…" }]);
      budget.truncated = true;
    }
    budget.chars -= size;
    out.push(p);
  }
  return out;
}

/**
 * Le début de ce qu'un mail en HTML cite : le bloc de Gmail, d'Outlook, de Yahoo, de Thunderbird, ou un `blockquote`.
 *
 * Partout ici, une balise se lit `<[^<>]*>` et jamais `<[^>]+>` : sur « <div <div <div… » sans `>`, la seconde forme
 * relit tout le reste du texte depuis chaque `<`, et un seul mail piégé de 1 Mo figeait le service des heures.
 */
const HTML_QUOTE = /<div[^<>]+class=["'][^"'<>]*gmail_quote|<blockquote\b|<div[^<>]+id=["']?(?:appendonsend|divRplyFwdMsg)|<div[^<>]+class=["'][^"'<>]*(?:yahoo_quoted|moz-cite-prefix)/i;

/** Au-delà, le HTML ou le texte d'un mail n'est pas lu : il n'en sort de toute façon que 30 000 caractères. */
const MAX_INPUT = 1_000_000;

/**
 * Chaque élément `open` (son nom en groupe 1) remplacé par `replace(attributs, contenu)`, jusqu'à sa balise de fin.
 * En un seul passage : la fin se cherche avec `indexOf`, et un nom qui n'a plus de fin n'est plus cherché. Sans fin,
 * la balise d'ouverture reste (elle partira avec les autres balises), comme avant.
 */
export function elements(s: string, open: RegExp, replace: (name: string, attrs: string, inner: string) => string | null): string {
  const lower = s.toLowerCase();
  const unclosed = new Set<string>();
  let out = "";
  let at = 0;
  open.lastIndex = 0;
  for (let m = open.exec(s); m; m = open.exec(s)) {
    const name = m[1].toLowerCase();
    const from = m.index + m[0].length;
    const end = unclosed.has(name) ? -1 : lower.indexOf(`</${name}`, from);
    if (end === -1) {
      unclosed.add(name);
      continue;
    }
    const gt = s.indexOf(">", end);
    const after = gt === -1 ? s.length : gt + 1;
    const replaced = replace(name, m[2] ?? "", s.slice(from, end));
    if (replaced === null) continue;
    out += s.slice(at, m.index) + replaced;
    at = after;
    open.lastIndex = after;
  }
  return out + s.slice(at);
}

/** Les commentaires `<!-- … -->` retirés, en un passage. Un commentaire jamais fermé reste (ses balises partiront). */
export function withoutComments(s: string): string {
  let out = "";
  let at = 0;
  for (let start = s.indexOf("<!--"); start !== -1; start = s.indexOf("<!--", at)) {
    const end = s.indexOf("-->", start + 4);
    if (end === -1) break;
    out += `${s.slice(at, start)} `;
    at = end + 3;
  }
  return out + s.slice(at);
}

const HIDDEN = /\bstyle\s*=\s*["'][^"'<>]*display\s*:\s*none/i;

/** Le HTML d'un mail en lignes de texte, ses liens à part. Rien du HTML ne sort d'ici. */
function htmlLines(html: string, links: { label: string; url?: string }[]): string[] {
  let s = elements(html, /<(style|script|head|title|noscript|template|svg|object|iframe|xml)\b()/gi, () => " ");
  s = withoutComments(s);
  // Le texte caché en tête des lettres d'information.
  s = elements(s, /<(span|div|p|td)\b([^<>]*)>/gi, (_name, attrs) => (HIDDEN.test(attrs) ? " " : null));
  s = elements(s, /<(a)\b([^<>]*)>/gi, (_name, attrs, inner) => {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const label = decode(inner.replace(/<[^<>]*>/g, " ")).replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
    if (!label) return " ";
    links.push({ label: label.slice(0, 300), url: href ? safeUrl(decode(href[1] ?? href[2] ?? href[3] ?? "")) : undefined });
    return `\u0000L${links.length - 1}\u0000`;
  });
  s = s
    .replace(/<li\b[^<>]*>/gi, "\n• ")
    .replace(/<(br|hr)\b[^<>]*>/gi, "\n")
    .replace(/<\/?(p|div|tr|table|h[1-6]|ul|ol|li|section|article|header|footer|center)\b[^<>]*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, " ")
    .replace(/<[^<>]*>/g, "");
  return decode(s)
    .replace(INVISIBLE, "")
    .replace(/[ \t \r]+/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

/** Une ligne qui annonce ce qui est cité : « Le … a écrit : », « On … wrote: », « ---- Message d'origine ---- ». */
const TEXT_QUOTE_HEAD = /^\s*(?:Le .{3,200} a écrit\s*:|On .{3,200} wrote\s*:|-{2,}\s*(?:Original Message|Message d'origine|Forwarded message|Message transféré)\s*-{2,}|De\s*:\s.+)\s*$/i;

/** Un texte en lignes, et l'endroit où commence ce qu'il cite (-1 : rien). */
function textQuoteStart(lines: string[]): number {
  // La dernière ligne écrite, une fois pour toutes (la chercher à chaque ligne relisait tout le texte).
  const lastFilled = lines.findLastIndex((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    if (TEXT_QUOTE_HEAD.test(lines[i]) && lastFilled > i) {
      // « De : » n'ouvre une citation que suivi d'un « Envoyé : » ou d'un « Objet : » (Outlook).
      if (/^\s*De\s*:/i.test(lines[i]) && !lines.slice(i + 1, i + 5).some((l) => /^\s*(Envoyé|Objet|Date|À)\s*:/i.test(l))) continue;
      return i;
    }
    if (/^\s*>/.test(lines[i])) return i;
  }
  return -1;
}

/**
 * Le corps d'un message en paragraphes : `html` s'il y en a (ses liens gardent leur texte), sinon `text`. Ce qu'il cite
 * part dans `quote`, sauf s'il n'y a rien d'autre (un transfert).
 */
export function bodyParts(body: { html?: string; text?: string }): { parts: Paragraph[]; quote: Paragraph[]; truncated: boolean } {
  const budget = { chars: MAX_CHARS, truncated: false };
  const links: { label: string; url?: string }[] = [];
  let main: string[] = [];
  let quoted: string[] = [];
  body = { html: body.html?.slice(0, MAX_INPUT), text: body.text?.slice(0, MAX_INPUT) };
  if (body.html && /<[a-z!][^<>]*>/i.test(body.html)) {
    const at = body.html.search(HTML_QUOTE);
    main = htmlLines(at >= 0 ? body.html.slice(0, at) : body.html, links);
    quoted = at >= 0 ? htmlLines(body.html.slice(at), links) : [];
  } else {
    const raw = (body.text ?? body.html ?? "").replace(/\r\n?/g, "\n").replace(INVISIBLE, "");
    // Un texte qui est en fait du HTML (certains `messageText`).
    if (/<(p|div|br|a|table|span)\b[^<>]*>/i.test(raw)) return bodyParts({ html: raw });
    const lines = raw.split("\n");
    const at = textQuoteStart(lines);
    const text = (at >= 0 ? lines.slice(0, at) : lines).join("\n");
    main = text.split(/\n\s*\n/).map((p) => p.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim());
    quoted = at >= 0 ? lines.slice(at).map((l) => l.replace(/^\s*(?:>\s?)+/, "").trim()) : [];
  }
  if (!main.some((l) => l.replace(LINK, "x").trim()) && quoted.length) {
    main = quoted;
    quoted = [];
  }
  const parts = paragraphsOf(main, links, budget);
  const quote = paragraphsOf(quoted, links, budget);
  return { parts, quote, truncated: budget.truncated };
}

// ---------------------------------------------------------------- Les messages

type Header = { name?: unknown; value?: unknown };
type Part = { mimeType?: unknown; filename?: unknown; headers?: Header[]; body?: { data?: unknown; size?: unknown; attachmentId?: unknown }; parts?: Part[] };

function header(part: Part | undefined, name: string): string {
  const h = (Array.isArray(part?.headers) ? part.headers : []).find((x) => str(x?.name).toLowerCase() === name.toLowerCase());
  return str(h?.value);
}

/**
 * Le texte d'une partie MIME (base64url), dans son jeu de caractères : Gmail rend les octets tels qu'ils sont arrivés, et
 * un mail en iso-8859-1 ou windows-1252 (banques, administrations) s'affichait avec des « � » à la place des accents.
 */
function partText(part: Part): string {
  const data = str(part.body?.data);
  if (!data) return "";
  try {
    const bytes = Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(header(part, "Content-Type"))?.[1];
    if (charset && !/^utf-?8$/i.test(charset)) {
      try {
        return new TextDecoder(charset).decode(bytes);
      } catch {
        /* un jeu inconnu : lu en UTF-8, comme avant */
      }
    }
    return bytes.toString("utf8");
  } catch {
    return "";
  }
}

/** Toutes les parties d'un message, à plat. */
function flatParts(part: Part | undefined, depth = 0): Part[] {
  if (!isObj(part) || depth > 8) return [];
  return [part, ...(Array.isArray(part.parts) ? part.parts.flatMap((p) => flatParts(p, depth + 1)) : [])];
}

/** Des destinataires : une liste, ou « a@x.fr, Jean <j@y.fr> ». */
function people(v: unknown): string[] {
  const list = Array.isArray(v) ? v.map(str) : str(v).split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  return list.map((x) => x.trim()).filter(Boolean).slice(0, 30).map((x) => x.slice(0, 200));
}

function dateOf(m: Record<string, unknown>, payload: Part | undefined): number {
  const ts = str(m.messageTimestamp);
  const internal = Number(m.internalDate);
  return (ts && Date.parse(ts)) || (Number.isFinite(internal) && internal > 0 ? internal : 0) || Date.parse(header(payload, "Date")) || 0;
}

/** Un message de la réponse de Composio (ou de Gmail) ; null s'il n'a pas d'identifiant. */
export function messageOf(raw: unknown): (ThreadMessage & { threadId?: string; subject: string; labels: string[] }) | null {
  if (!isObj(raw)) return null;
  const payload = isObj(raw.payload) ? (raw.payload as Part) : undefined;
  const id = str(raw.messageId) || str(raw.id);
  if (!id) return null;
  const labels = Array.isArray(raw.labelIds) ? raw.labelIds.map(str).filter(Boolean) : [];
  const parts = flatParts(payload);
  const html = parts.find((p) => str(p.mimeType).toLowerCase() === "text/html" && !str(p.filename));
  const plain = parts.find((p) => str(p.mimeType).toLowerCase() === "text/plain" && !str(p.filename));
  const messageText = str(raw.messageText);
  const body = html ? { html: partText(html), text: plain ? partText(plain) : messageText } : { text: plain ? partText(plain) || messageText : messageText || str((raw.preview as { body?: unknown } | undefined)?.body) || str(raw.snippet) };
  const { parts: paragraphs, quote, truncated } = bodyParts(body);
  const listed = Array.isArray(raw.attachmentList) ? (raw.attachmentList as Record<string, unknown>[]) : [];
  const attachments: Attachment[] = (listed.length ? listed.map((a) => ({ name: str(a?.filename) || str(a?.name), mime: str(a?.mimeType) || undefined, size: Number(a?.size) || undefined })) : parts.filter((p) => str(p.filename)).map((p) => ({ name: str(p.filename), mime: str(p.mimeType) || undefined, size: Number(p.body?.size) || undefined })))
    .filter((a) => a.name)
    .slice(0, 30)
    .map((a) => ({ name: a.name.slice(0, 200), ...(a.mime ? { mime: a.mime.slice(0, 100) } : {}), ...(a.size ? { size: a.size } : {}) }));
  return {
    id,
    threadId: str(raw.threadId) || undefined,
    subject: (str(raw.subject) || header(payload, "Subject")).slice(0, 300),
    labels,
    from: (str(raw.sender) || str(raw.from) || header(payload, "From")).slice(0, 300),
    to: people(raw.to ?? header(payload, "To")),
    cc: people(raw.cc ?? header(payload, "Cc")),
    at: dateOf(raw, payload),
    unread: labels.includes("UNREAD"),
    inbox: labels.includes("INBOX"),
    parts: paragraphs,
    quote,
    attachments,
    ...(truncated ? { truncated: true as const } : {}),
  };
}

/** La liste des messages d'une réponse : `messages`, `thread.messages`, ou un message seul. */
export function rawMessages(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (!isObj(data)) return [];
  if (Array.isArray(data.messages)) return data.messages;
  if (isObj(data.thread) && Array.isArray(data.thread.messages)) return data.thread.messages;
  if (isObj(data.data)) return rawMessages(data.data);
  return str(data.messageId) || str(data.id) ? [data] : [];
}

/** Ce qu'on retient des étiquettes d'un fil, pour défaire exactement : les messages et leurs étiquettes. */
export type Labels = { id: string; labels: string[] }[];

/** Le fil, les plus anciens d'abord, et les étiquettes de chacun de ses messages. */
export function threadOf(data: unknown, account: string, threadId: string): { thread: MailThread; labels: Labels } {
  const all = rawMessages(data).flatMap((m) => (messageOf(m) ? [messageOf(m)!] : []));
  all.sort((a, b) => a.at - b.at);
  const shown = all.slice(-MAX_MESSAGES);
  const subject = all.find((m) => m.subject)?.subject ?? "";
  return {
    thread: {
      id: threadId || all[0]?.threadId || all[0]?.id || "",
      account,
      subject,
      inbox: all.some((m) => m.inbox),
      unread: all.some((m) => m.unread),
      messages: shown.map(({ threadId: _t, subject: _s, labels: _l, ...m }) => m),
      ...(all.length > shown.length ? { more: all.length - shown.length } : {}),
    },
    labels: all.map((m) => ({ id: m.id, labels: m.labels })),
  };
}
