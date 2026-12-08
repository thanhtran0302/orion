/**
 * Les codes de connexion reçus par mail (ticket #41, fonction « codes-mail ») : quand le code d'un site n'arrive pas
 * par SMS, le Mac le cherche aussi dans les mails reçus depuis 5 minutes, par ce service, qui lit Gmail sans l'agent
 * (mail.ts, par Composio).
 *
 * - Une demande à la fois par appel de `device_login_code` (device.ts) : le service l'ouvre avant de passer la main au
 *   Mac, avec le site de la page, et la ferme quand le Mac a répondu (2 minutes au plus). Son identifiant ne part que
 *   vers le Mac, par le flux des appareils ; jamais vers l'agent.
 * - Le Mac la rappelle avec sa clé d'appareil (`POST /orion/v1/codes/mail { request }`), toutes les 10 secondes au plus
 *   pendant qu'il attend le SMS : une recherche par boîte Gmail (`after:` le début de la fenêtre), puis, pour les mails
 *   de ce site seulement, le texte entier si le code n'est pas dans le sujet ou l'aperçu.
 * - Les mêmes règles que pour les SMS (loginCodes.ts) : le site d'abord, puis le mail (son expéditeur, ce qui entoure le
 *   code) ; refusés, la banque, les paiements, la récupération de compte, Apple, Google, Microsoft, Orion, l'opérateur
 *   et l'identité numérique. Deux sites différents avec un code : on ne devine pas.
 * - Un lien de connexion (« magic link »), seulement d'un expéditeur du domaine du site, en https, sur ce domaine : le
 *   Mac l'ouvre dans la page des agents. Un lien qui mène ailleurs (un traceur) n'est jamais ouvert ; on dit où il mène.
 * - Le code (ou le lien) ne va qu'au Mac, qui le tape lui-même : jamais à l'agent, ni dans une fiche, ni au journal, ni
 *   dans une erreur. Un mail ne sert qu'une fois (gardé une heure), et une demande ne rend qu'un code.
 */
import { randomUUID } from "node:crypto";
import { macAvailable } from "./mac.ts";
import { addressOf, callApps, gmailAccounts, mailAvailable, searchMail, type Mail } from "./mail.ts";
import { aroundCode, htmlText, loginLink, mailCode as codeOfMail, mailFromSite, refusedCategory, senderName, sentFromDomain, siteOf, type Found, type Refusal, type Site } from "./loginCodes.ts";

/** La fenêtre : les mails arrivés depuis 5 minutes avant la demande, comme pour les SMS. */
const SINCE_MS = 5 * 60_000;
/** Une demande vit au plus le temps que le Mac attend (DEVICE_WAIT_MS), un peu plus. */
const OPEN_MS = Number(process.env.CODES_OPEN_MS ?? 2 * 60_000);
/** Une lecture de Gmail au plus toutes les 8 secondes par demande : chaque recherche compte chez Composio. */
const EVERY_MS = Number(process.env.CODES_MAIL_EVERY_MS ?? 8000);
const USED_MS = 60 * 60_000;
const PER_READ = 10;
const THOUGHT = "Orion Sync : une connexion en cours attend un code de connexion envoyé par mail.";

type Request = { site: Site; since: number; until: number; lastRead: number; reading: boolean; full: Map<string, string | null> };

const requests = new Map<string, Request>();
/** Les mails déjà rendus (leur identifiant Gmail), une heure. */
const used = new Map<string, number>();

/** Le service lit Gmail (les applications) et sert les outils du Mac. */
export function codesMailAvailable(): boolean {
  return macAvailable() && mailAvailable();
}

/** Ouvre une demande pour ce site ; undefined si le service ne lit pas les mails, ou si ce site ne se lit jamais. */
export function openCodeRequest(input: unknown, now = Date.now()): string | undefined {
  if (!codesMailAvailable() || typeof input !== "string") return undefined;
  const site = siteOf(input);
  if (!site || refusedCategory(site)) return undefined;
  for (const [id, r] of requests) if (r.until < now) requests.delete(id);
  const id = randomUUID();
  requests.set(id, { site, since: now - SINCE_MS, until: now + OPEN_MS, lastRead: 0, reading: false, full: new Map() });
  return id;
}

export function closeCodeRequest(id: string): void {
  requests.delete(id);
}

/** Qui l'a envoyé (son nom, son adresse : le Mac revérifie « Ne jamais lire les codes de… »), dans quelle boîte, quand. */
type From = { sender: string; address: string; account: string; at: number };

/** Ce que le Mac reçoit. Jamais le texte d'un mail. */
export type MailCodeReply =
  | { found: false; ambiguous?: true }
  | ({ found: true; code: string } & From)
  | ({ found: true; link: string } & From)
  | ({ found: false; elsewhere: string } & From)
  | ({ refused: Refusal } & From);

type Hit = { mail: Mail; at: number; code?: string; link?: string; elsewhere?: string; refused?: Refusal };

/**
 * Le Mac demande où en est le code de cette demande. null : plus personne ne l'attend (fermée, finie, ou un autre
 * appareil). `{ found: false }` : rien encore (ou trop tôt depuis la dernière lecture).
 */
export async function mailCodeFor(id: string, now = Date.now()): Promise<MailCodeReply | null> {
  const r = requests.get(id);
  if (!r || r.until < now) return null;
  if (r.reading || now - r.lastRead < EVERY_MS) return { found: false };
  r.reading = true;
  r.lastRead = now;
  try {
    const hits = await look(r);
    if (!requests.has(id)) return null;
    const reply = decide(hits);
    if ("found" in reply && reply.found === false && !("elsewhere" in reply)) return reply;
    // Une réponse qui compte (un code, un lien, un refus) : la demande est finie, et le mail ne resservira pas.
    requests.delete(id);
    for (const [key, at] of used) if (now - at > USED_MS) used.delete(key);
    for (const hit of hits) if (hit.code || hit.link) used.set(hit.mail.id, now);
    return reply;
  } finally {
    r.reading = false;
  }
}

/** Les mails récents de ce site, dans toutes les boîtes Gmail connectées, et ce qu'on y trouve. */
async function look(r: Request): Promise<Hit[]> {
  const mails: Mail[] = [];
  const query = `after:${Math.floor(r.since / 1000)} -from:me`;
  for (const account of await gmailAccounts().catch((e: Error) => (console.error(`Codes de connexion : ${e.message}`), [] as string[]))) {
    try {
      // Le service n'est pas l'utilisateur : un mail de sa propre boîte ne compte jamais.
      mails.push(...(await searchMail(account, query, PER_READ, THOUGHT)).filter((m) => addressOf(m.from) !== account.toLowerCase()));
    } catch (e) {
      console.error(`Codes de connexion : ${(e as Error).message}`);
    }
  }
  const hits: Hit[] = [];
  for (const mail of mails.sort((a, b) => b.at - a.at)) {
    // Gmail date à la seconde, et `after:` aussi : une minute de marge.
    if (used.has(mail.id) || (mail.at && mail.at < r.since - 60_000)) continue;
    const head = `${mail.subject}\n${mail.preview}`;
    let found: Found | null = codeOfMail(mail.subject, mail.preview);
    // Un mail d'un autre site : on ne lit pas plus loin que l'aperçu.
    if (!mailFromSite(mail, found, r.site)) {
      if (found || !mailFromSite(mail, null, r.site)) continue;
    }
    let body = head;
    let raw = "";
    // Le code n'est ni dans le sujet ni dans l'aperçu : le texte entier (une lecture de plus, seulement pour ce site).
    if (!found) {
      raw = (await fullText(r, mail)) ?? "";
      body = raw ? htmlText(raw) : head;
      found ??= codeOfMail(mail.subject, body);
      if (found && !mailFromSite(mail, found, r.site)) continue;
    }
    const at = mail.at || Date.now();
    if (found) {
      hits.push({ mail, at, code: found.code, ...refusal(r.site, mail, aroundCode(body, found.code)) });
      continue;
    }
    // Un lien, seulement d'une adresse du domaine du site.
    if (!raw || !sentFromDomain(mail, r.site)) continue;
    const link = loginLink(raw, r.site);
    if (link) hits.push({ mail, at, ...link, ...refusal(r.site, mail, body.slice(0, 600)) });
  }
  return hits;
}

/** Ce mail ne se lit jamais tout seul : son expéditeur (son nom, le domaine de son adresse), ou ce qui entoure le code. */
function refusal(site: Site, mail: Mail, around: string): { refused?: Refusal } {
  const domain = siteOf(addressOf(mail.from).split("@")[1] ?? "");
  const refused = refusedCategory(site, { sender: senderName(mail.from), text: `${mail.subject}\n${around}` }) ?? (domain ? refusedCategory(domain) : null);
  return refused ? { refused } : {};
}

/** Le plus récent l'emporte ; deux codes d'expéditeurs différents : on ne devine pas. */
function decide(hits: Hit[]): MailCodeReply {
  const first = hits[0];
  if (!first) return { found: false };
  const from: From = { sender: senderName(first.mail.from), address: addressOf(first.mail.from), account: first.mail.account, at: first.at };
  if (first.refused) return { refused: first.refused, ...from };
  if (first.code) {
    const other = hits.find((h) => h.code && h.code !== first.code && addressOf(h.mail.from) !== addressOf(first.mail.from));
    if (other) return { found: false, ambiguous: true };
    return { found: true, code: first.code, ...from };
  }
  if (first.link) return { found: true, link: first.link, ...from };
  return { found: false, elsewhere: first.elsewhere ?? "", ...from };
}

/** Le texte entier d'un mail (GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID), lu une fois par demande. null : pas de texte. */
async function fullText(r: Request, mail: Mail): Promise<string | null> {
  if (r.full.has(mail.id)) return r.full.get(mail.id) ?? null;
  let text: string | null = null;
  try {
    const out = (await callApps("COMPOSIO_MULTI_EXECUTE_TOOL", {
      tools: [{ tool_slug: "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", arguments: { message_id: mail.id }, account: mail.account }],
      thought: THOUGHT,
    })) as { data?: { results?: { error?: string; response?: { data?: Record<string, unknown> } }[] } } | null;
    const result = out?.data?.results?.[0];
    if (result?.error) throw new Error(`Gmail (${mail.account}) : ${String(result.error).slice(0, 200)}`);
    const data = result?.response?.data ?? {};
    const body = data.messageText ?? (data.preview as { body?: unknown } | undefined)?.body;
    text = typeof body === "string" && body.trim() ? body : null;
  } catch (e) {
    console.error(`Codes de connexion : ${(e as Error).message}`);
  }
  r.full.set(mail.id, text);
  return text;
}
