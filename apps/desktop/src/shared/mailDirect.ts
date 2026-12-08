/**
 * La vue Mail sans passer par l'agent (ticket 29, fonction « mail-direct » d'Orion Sync, apps/sync/src/mailDirect.ts) :
 * ce que l'app sait d'un mail pour le lire ou le ranger elle-même, le fil tel que le service l'envoie (relu ici), et les
 * réponses du service qui la font retomber sur le message à l'agent.
 *
 * Le fil n'est jamais du HTML : des paragraphes de morceaux `{ text, url? }`, les liens en https seulement (revérifiés
 * ici). Il n'est gardé ni sur l'appareil ni dans les fiches : la vue le relit quand on le demande.
 */

export type MailSegment = { text: string; url?: string };
export type MailParagraph = MailSegment[];
export type MailAttachment = { name: string; mime?: string; size?: number };
export type MailThreadMessage = {
  id: string;
  from: string;
  to: string[];
  cc: string[];
  /** En millisecondes. */
  at: number;
  unread: boolean;
  parts: MailParagraph[];
  /** Ce que le message cite (les messages d'avant), replié dans la vue. */
  quote: MailParagraph[];
  attachments: MailAttachment[];
  truncated: boolean;
};
export type MailThread = { id: string; account: string; subject: string; inbox: boolean; unread: boolean; messages: MailThreadMessage[]; more: number };

/** Ce qui désigne un mail dans Gmail : son fil, son message, et la boîte que l'agent a nommée. */
export type MailRef = { account?: string; thread?: string; message?: string };
export type MailActionKind = "archive" | "read";
/** Un geste fait : son identifiant pour l'annuler, jusqu'à quand le service le permet. */
export type MailAction = { id: string; kind: MailActionKind; until: number };
/** Un appel au service : réussi, ou pourquoi pas ; `fallback` : demander à l'agent, comme avant. */
export type MailResult<T> = { ok: true; value: T } | { ok: false; error: string; fallback: boolean };

/** « Annuler » reste quelques secondes sous le mail (le service, lui, le permet 2 minutes). */
export const MAIL_UNDO_MS = 10_000;

/** Les identifiants de Gmail ; ceux d'Outlook (avec `=`, `/`, `+`) n'en sont pas. */
const GMAIL_ID = /^[A-Za-z0-9_-]{1,200}$/;

/** Ce qu'il faut pour lire ou ranger ce mail sans l'agent ; null : il n'a pas d'identifiant de Gmail. */
export function mailRef(mail: { id?: string; thread?: string; account?: string }): MailRef | null {
  const thread = mail.thread && GMAIL_ID.test(mail.thread) ? mail.thread : undefined;
  const message = mail.id && GMAIL_ID.test(mail.id) ? mail.id : undefined;
  if (!thread && !message) return null;
  return { ...(mail.account ? { account: mail.account } : {}), ...(thread ? { thread } : {}), ...(message ? { message } : {}) };
}

/**
 * Les réponses du service qui veulent dire « pas sans l'agent » : pas de boîte Gmail, un mail d'ailleurs (Outlook), un
 * mail introuvable par ses identifiants, une clé qui n'est pas celle d'un appareil, ou un service sans la fonction.
 */
const FALLBACK = new Set(["no_gmail", "not_gmail", "not_found", "device_only"]);

export function fallsBack(status: number, code: string | undefined): boolean {
  return FALLBACK.has(code ?? "") || (status === 404 && !code);
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 500): string => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Un lien qu'on peut ouvrir : https, sans identifiant dedans. */
function httpsOnly(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
}

function paragraphs(v: unknown): MailParagraph[] {
  return arr(v)
    .slice(0, 400)
    .map((p) =>
      arr(p).flatMap((s): MailSegment[] => {
        const text = str(obj(s).text, 40_000);
        if (!text) return [];
        const url = httpsOnly(obj(s).url);
        return [url ? { text, url } : { text }];
      }),
    )
    .filter((p) => p.length > 0);
}

/** `GET /orion/v1/mail/thread`, relu. */
export function mailThreadOf(raw: unknown): MailThread {
  const t = obj(obj(raw).thread ?? raw);
  return {
    id: str(t.id, 200),
    account: str(t.account, 200),
    subject: str(t.subject, 300),
    inbox: t.inbox === true,
    unread: t.unread === true,
    more: num(t.more),
    messages: arr(t.messages)
      .slice(-50)
      .map((x) => {
        const m = obj(x);
        return {
          id: str(m.id, 200),
          from: str(m.from, 300),
          to: arr(m.to).map((v) => str(v, 200)).filter(Boolean),
          cc: arr(m.cc).map((v) => str(v, 200)).filter(Boolean),
          at: num(m.at),
          unread: m.unread === true,
          parts: paragraphs(m.parts),
          quote: paragraphs(m.quote),
          attachments: arr(m.attachments).flatMap((a): MailAttachment[] => {
            const name = str(obj(a).name, 200);
            const mime = str(obj(a).mime, 100);
            const size = num(obj(a).size);
            return name ? [{ name, ...(mime ? { mime } : {}), ...(size > 0 ? { size } : {}) }] : [];
          }),
          truncated: m.truncated === true,
        };
      })
      .filter((m) => m.id),
  };
}

/** `POST /orion/v1/mail/actions`, relu ; null si la réponse n'en est pas une. */
export function mailActionOf(raw: unknown): MailAction | null {
  const a = obj(obj(raw).action);
  const id = str(a.id, 100);
  const kind = a.kind === "archive" || a.kind === "read" ? a.kind : null;
  return id && kind ? { id, kind, until: num(a.until) } : null;
}

/** Ce mail est-il encore non lu ? Le fil lu le dit pour son message ; sinon l'agent. Un geste l'emporte. */
export function stillUnread(mail: { id?: string; unread?: boolean }, thread: MailThread | null | undefined, markedRead: boolean | undefined): boolean {
  if (markedRead !== undefined) return !markedRead;
  if (thread?.messages.length) return thread.messages.find((m) => m.id === mail.id)?.unread ?? thread.unread;
  return mail.unread === true;
}

// ---------------------------------------------------------------- Les mots

const DAYS = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];
const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

/** L'heure d'un message du fil : « 9 h 20 » aujourd'hui, « lun. 3 nov., 18 h 05 » avant, l'année si ce n'est pas celle-ci. */
export function mailTime(at: number, now = Date.now()): string {
  if (!at) return "";
  const d = new Date(at);
  const n = new Date(now);
  const time = `${d.getHours()} h ${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === n.toDateString()) return time;
  const day = `${DAYS[d.getDay()]} ${d.getDate() === 1 ? "1er" : d.getDate()} ${MONTHS[d.getMonth()]}`;
  return `${day}${d.getFullYear() === n.getFullYear() ? "" : ` ${d.getFullYear()}`}, ${time}`;
}

/** « 12 Ko », « 3,4 Mo ». */
export function fileSize(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1000) return `${bytes} o`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} Ko`;
  return `${(bytes / 1_000_000).toFixed(1).replace(".", ",").replace(/,0$/, "")} Mo`;
}

/** Le nom d'un expéditeur ou d'un destinataire, sans son adresse. */
export const personName = (from: string) => from.replace(/<[^>]*>/g, "").replace(/"/g, "").trim() || from.replace(/[<>]/g, "").trim();

/** Ce que dit la vue après un geste, et après « Annuler ». */
export const MAIL_DONE: Record<MailActionKind, string> = { archive: "Archivé dans Gmail.", read: "Marqué comme lu dans Gmail." };
