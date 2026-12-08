/**
 * La vue Mail sans passer par l'agent (ticket 29, fonction « mail-direct ») : l'app lit un fil entier, l'archive ou le
 * marque comme lu dans Gmail par ce service, qui appelle lui-même les outils Gmail de Composio (mail.ts, `callApps`),
 * comme le brief et les attentes. Avant, chaque geste partait en message à l'agent.
 *
 *   GET  /orion/v1/mail/thread?account=&thread=&message=   le fil (mailThread.ts) → { thread }
 *   POST /orion/v1/mail/actions          { kind: "archive" | "read", account?, thread?, message?, from?, subject?,
 *                                        conversationId? } → { action: { id, kind, until } }
 *   POST /orion/v1/mail/actions/:id/undo  « Annuler » : remettre dans la boîte de réception, remettre non lu → { undone }
 *
 * - **Un geste de l'utilisateur, pas d'un agent** : la clé d'un appareil seulement, jamais celle de Hermes (403
 *   `device_only`). Ni carte ni niveau de confiance (ticket 7) : c'est lui qui touche, comme sur la page Projets. Les
 *   agents gardent leurs outils et leurs niveaux. Une ligne au journal pour archiver, marquer comme lu, et chaque
 *   annulation (« Tu as archivé le mail de Jean « Devis » (Gmail « Perso ») ») ; rien pour une lecture.
 * - **Le compte** : celui que l'agent a nommé (`account`) ; sinon la seule boîte Gmail ; sinon celle où se trouve le fil.
 *   Un compte d'une autre application (Outlook) : 409 `not_gmail`. Aucune boîte : 409 `no_gmail`. À reconnecter : 409
 *   `reconnect`. L'app retombe alors sur le message à l'agent.
 * - **Annuler** : le service garde 2 minutes (`MAIL_UNDO_MS`, en mémoire) ce qu'il a changé, et le défait une fois.
 *   Quand il a lu le fil juste avant (10 minutes), il sait quels messages avaient l'étiquette, et ne remet qu'eux.
 *   Sinon : tout le fil revient dans la boîte de réception ; pour « lu », le message montré redevient non lu.
 * - Chaque lecture et chaque geste comptent comme un appel d'outil chez Composio (un ou deux par geste).
 */
import { randomUUID } from "node:crypto";
import { HttpError } from "./errors.ts";
import { log } from "./journal.ts";
import { senderName } from "./loginCodes.ts";
import { callApps, connectedAccounts, mailAvailable } from "./mail.ts";
import { rawMessages, threadOf, type Labels, type MailThread } from "./mailThread.ts";
import { trustAvailable } from "./trust.ts";

const THOUGHT = "Orion Sync : l'utilisateur lit ou range lui-même un mail depuis la vue Mail d'Orion.";
const UNDO_MS = Number(process.env.MAIL_UNDO_MS ?? 2 * 60_000);
const KNOWN_MS = 10 * 60_000;
/** Au-delà, on remet l'étiquette au fil entier plutôt que message par message. */
const MAX_RESTORE = 20;
/** Les identifiants de Gmail ; ceux d'Outlook (avec `=`, `/`, `+`) n'en sont pas. */
const GMAIL_ID = /^[A-Za-z0-9_-]{1,200}$/;

export type MailKind = "archive" | "read";
export type MailRef = { account?: string; thread?: string; message?: string };
/** Ce que le journal dit du mail : l'app le donne, le fil lu le complète. */
type Words = { from?: string; subject?: string };

export function mailDirectAvailable(): boolean {
  return mailAvailable();
}

const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** Le mail visé, d'une requête : au moins un identifiant de Gmail (le fil, ou le message). */
export function refOf(input: unknown): MailRef {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const thread = str(o.thread, 300);
  const message = str(o.message, 300);
  if (!thread && !message) throw new HttpError(400, "Quel mail ?");
  if ((thread && !GMAIL_ID.test(thread)) || (message && !GMAIL_ID.test(message))) throw new HttpError(409, "Ce mail ne se lit pas directement dans Gmail.", "not_gmail");
  const account = str(o.account, 200);
  return { ...(account ? { account } : {}), ...(thread ? { thread } : {}), ...(message ? { message } : {}) };
}

// ---------------------------------------------------------------- Gmail

/** Une erreur de Gmail en mots : le mail n'y est plus, la boîte est à reconnecter, ou Gmail ne répond pas. */
export function gmailError(text: string): HttpError {
  if (/not\s*found|notfound|requested entity was not found|invalid id|\b404\b/i.test(text)) return new HttpError(404, "Ce mail n'est plus dans ta boîte Gmail.", "not_found");
  if (/unauthori[sz]ed|\b40[13]\b|expired|reconnect|credential|no connected account|not connected|insufficient|permission/i.test(text)) {
    return new HttpError(409, "Ta boîte Gmail est à reconnecter, dans Applications.", "reconnect");
  }
  return new HttpError(502, "Gmail ne répond pas pour le moment. Réessaie dans un instant.", "gmail");
}

type Tool = { slug: string; args: Record<string, unknown> };
type Results = { successful?: boolean; error?: unknown; data?: { results?: { error?: unknown; response?: { successful?: boolean; error?: unknown; data?: unknown } }[] } } | null;

/** Des outils Gmail sur une boîte, en un appel ; les données de chacun, ou l'erreur du premier qui échoue. */
async function gmail(box: string, tools: Tool[]): Promise<unknown[]> {
  let out: unknown;
  try {
    out = await callApps("COMPOSIO_MULTI_EXECUTE_TOOL", { tools: tools.map((t) => ({ tool_slug: t.slug, arguments: t.args, account: box })), thought: THOUGHT });
  } catch (e) {
    console.error("Vue Mail :", (e as Error).message);
    throw new HttpError(502, "Les applications ne répondent pas pour le moment. Réessaie dans un instant.", "apps");
  }
  const fail = (text: string) => {
    console.error(`Vue Mail : Gmail (${box}) : ${text.slice(0, 300)}`);
    return gmailError(text);
  };
  if (typeof out === "string") throw fail(out);
  const results = (out as Results)?.data?.results;
  if (!Array.isArray(results) || results.length < tools.length) throw fail(String((out as Results)?.error ?? "réponse vide"));
  return results.map((r) => {
    const error = r?.error ?? (r?.response?.successful === false ? (r.response.error ?? "échec") : undefined);
    if (error) throw fail(typeof error === "string" ? error : JSON.stringify(error));
    return r?.response?.data ?? null;
  });
}

/** Les boîtes où chercher : celle qui est nommée, ou toutes les boîtes Gmail actives. */
async function boxes(account?: string): Promise<string[]> {
  let all: Awaited<ReturnType<typeof connectedAccounts>>;
  try {
    all = await connectedAccounts();
  } catch (e) {
    console.error("Vue Mail :", (e as Error).message);
    throw new HttpError(502, "Les applications ne répondent pas pour le moment. Réessaie dans un instant.", "apps");
  }
  const wanted = account?.toLowerCase();
  const named = wanted ? all.find((a) => a.name.toLowerCase() === wanted || a.id.toLowerCase() === wanted) : undefined;
  if (named && named.toolkit !== "gmail") throw new HttpError(409, "Ce mail n'est pas dans Gmail.", "not_gmail");
  if (named && named.status !== "active") throw new HttpError(409, `Ta boîte Gmail « ${named.name} » est à reconnecter, dans Applications.`, "reconnect");
  if (named) return [named.name];
  const gmailBoxes = all.filter((a) => a.toolkit === "gmail");
  const active = gmailBoxes.filter((a) => a.status === "active").map((a) => a.name);
  if (active.length) return active;
  if (gmailBoxes.length) throw new HttpError(409, "Ta boîte Gmail est à reconnecter, dans Applications.", "reconnect");
  throw new HttpError(409, "Aucune boîte Gmail n'est connectée à Orion.", "no_gmail");
}

// ---------------------------------------------------------------- Ce qu'on sait d'un fil

/** La boîte d'un fil (ou d'un message) déjà trouvé, et les étiquettes de ses messages, lues il y a moins de 10 minutes. */
const known = new Map<string, { box: string; threadId: string; labels?: Labels; words?: Words; at: number }>();

function remember(ref: MailRef, box: string, threadId: string, labels?: Labels, words?: Words): void {
  const now = Date.now();
  for (const [k, v] of known) if (now - v.at > KNOWN_MS) known.delete(k);
  const entry = { box, threadId, ...(labels ? { labels } : {}), ...(words ? { words } : {}), at: now };
  for (const key of [ref.thread, ref.message, threadId, ...(labels ?? []).map((m) => m.id)]) if (key) known.set(key, entry);
}

function recall(ref: MailRef) {
  const entry = known.get(ref.thread ?? "") ?? known.get(ref.message ?? "");
  return entry && Date.now() - entry.at <= KNOWN_MS ? entry : undefined;
}

/** Le fil d'une boîte ; null s'il n'y est pas. Sans son identifiant, celui du message le donne (une lecture de plus). */
async function fetchThread(box: string, ref: MailRef): Promise<{ threadId: string; data: unknown } | null> {
  try {
    let threadId = ref.thread ?? "";
    if (!threadId && ref.message) {
      const [message] = await gmail(box, [{ slug: "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", args: { message_id: ref.message } }]);
      if (!rawMessages(message).length) return null;
      threadId = typeof (message as { threadId?: unknown })?.threadId === "string" ? (message as { threadId: string }).threadId : "";
      if (!threadId || !GMAIL_ID.test(threadId)) return { threadId: "", data: message };
    }
    const [data] = await gmail(box, [{ slug: "GMAIL_FETCH_MESSAGE_BY_THREAD_ID", args: { thread_id: threadId } }]);
    return rawMessages(data).length ? { threadId, data } : null;
  } catch (e) {
    if (e instanceof HttpError && e.code === "not_found") return null;
    throw e;
  }
}

/** La boîte où est le fil, et le fil lu ; la boîte déjà connue d'abord. */
async function locate(asked: MailRef): Promise<{ box: string; thread: MailThread; labels: Labels; threadId: string }> {
  const candidates = await boxes(asked.account);
  const entry = recall(asked);
  // Un message d'un fil déjà lu : son fil, sans relire le message.
  const ref = !asked.thread && entry?.threadId ? { ...asked, thread: entry.threadId } : asked;
  const before = entry?.box;
  const order = before && candidates.includes(before) ? [before, ...candidates.filter((b) => b !== before)] : candidates;
  let failure: unknown = null;
  for (const box of order) {
    try {
      const found = await fetchThread(box, ref);
      if (!found) continue;
      const { thread, labels } = threadOf(found.data, box, found.threadId);
      if (!thread.messages.length) continue;
      const last = thread.messages.at(-1);
      remember(ref, box, found.threadId, labels, { from: last?.from, subject: thread.subject });
      return { box, thread, labels, threadId: found.threadId };
    } catch (e) {
      // Une boîte en panne n'empêche pas de chercher dans les autres.
      failure ??= e;
    }
  }
  if (failure) throw failure;
  throw new HttpError(404, "Ce mail n'est plus dans ta boîte Gmail.", "not_found");
}

// ---------------------------------------------------------------- Lire

/** `GET /mail/thread` : le fil entier, en texte. */
export async function readThread(ref: MailRef): Promise<MailThread> {
  return (await locate(ref)).thread;
}

// ---------------------------------------------------------------- Archiver, marquer comme lu, annuler

const LABEL: Record<MailKind, string> = { archive: "INBOX", read: "UNREAD" };
const DONE: Record<MailKind, string> = { archive: "archivé", read: "marqué comme lu" };
const WANTED: Record<MailKind, string> = { archive: "archiver", read: "marquer comme lu" };
const UNDONE: Record<MailKind, string> = { archive: "remis dans la boîte de réception", read: "remis en non lu" };

type Undo = { kind: MailKind; box: string; threadId: string; message?: string; had: string[] | null; until: number; words: Words; conversationId?: string };
const undos = new Map<string, Undo>();

/** « le mail de Jean Dupont « Devis » (Gmail « Perso ») ». */
export function mailWords(words: Words, box: string): string {
  const name = words.from ? senderName(words.from) : "";
  const subject = words.subject?.replace(/\s+/g, " ").trim().slice(0, 120);
  return `${name ? `le mail de ${name}` : "un mail"}${subject ? ` « ${subject} »` : ""} (Gmail « ${box} »)`;
}

function note(summary: string, decision: "changed" | "failed", u: Pick<Undo, "box" | "words" | "conversationId">, tool: string, device?: string): void {
  if (!trustAvailable()) return;
  void log({
    ...(u.conversationId ? { conversationId: u.conversationId } : {}),
    area: "apps",
    action: "write",
    summary,
    decision,
    ...(device ? { device } : {}),
    detail: { app: "Gmail", tool, account: u.box, ...(u.words.subject ? { title: u.words.subject.slice(0, 200) } : {}) },
  });
}

/** Les étiquettes connues du fil, après le geste : la vue relue juste après reste juste. */
function relabel(ref: MailRef, ids: string[] | null, label: string, add: boolean): void {
  const entry = recall(ref);
  if (!entry?.labels) return;
  for (const m of entry.labels) {
    if (ids && !ids.includes(m.id)) continue;
    m.labels = add ? [...new Set([...m.labels, label])] : m.labels.filter((l) => l !== label);
  }
}

/**
 * `POST /mail/actions` : archiver le fil (sans l'étiquette INBOX) ou le marquer comme lu (sans UNREAD), tout de suite.
 * Ce qu'il faut pour l'annuler est gardé 2 minutes.
 */
export async function mailAction(kind: MailKind, ref: MailRef, context: { from?: string; subject?: string; conversationId?: string }, device?: string): Promise<{ id: string; kind: MailKind; until: number }> {
  const candidates = await boxes(ref.account);
  let entry = recall(ref);
  let box: string;
  let threadId: string;
  if (entry && candidates.includes(entry.box)) {
    box = entry.box;
    threadId = entry.threadId;
  } else if (candidates.length === 1 && ref.thread) {
    box = candidates[0];
    threadId = ref.thread;
  } else {
    const found = await locate(ref);
    box = found.box;
    threadId = found.threadId;
    entry = recall(ref);
  }
  const label = LABEL[kind];
  // Les messages qui avaient l'étiquette : exactement eux la retrouveront avec « Annuler ». Aucun : ce qu'on sait est
  // sans doute dépassé (changé dans Gmail depuis), on ne s'y fie pas.
  const had = entry?.labels?.filter((m) => m.labels.includes(label)).map((m) => m.id) ?? [];
  const words: Words = { from: context.from ?? entry?.words?.from, subject: context.subject ?? entry?.words?.subject };
  const u = { box, words, ...(context.conversationId ? { conversationId: context.conversationId } : {}) };
  const tool: Tool = threadId
    ? { slug: "GMAIL_MODIFY_THREAD_LABELS", args: { thread_id: threadId, remove_label_ids: [label] } }
    : { slug: "GMAIL_ADD_LABEL_TO_EMAIL", args: { message_id: ref.message, remove_label_ids: [label] } };
  try {
    await gmail(box, [tool]);
  } catch (e) {
    note(`Tu as voulu ${WANTED[kind]} ${mailWords(words, box)}`, "failed", u, tool.slug, device);
    throw e;
  }
  relabel(ref, threadId ? null : [ref.message ?? ""], label, false);
  const now = Date.now();
  for (const [k, v] of undos) if (v.until < now) undos.delete(k);
  const id = randomUUID();
  undos.set(id, { kind, threadId, ...(ref.message ? { message: ref.message } : {}), had: had.length ? had : null, until: now + UNDO_MS, ...u });
  note(`Tu as ${DONE[kind]} ${mailWords(words, box)}`, "changed", u, tool.slug, device);
  return { id, kind, until: now + UNDO_MS };
}

/** Ce qui remet l'étiquette : les messages qui l'avaient, sinon le message montré (« lu »), sinon le fil entier. */
function restoreTools(u: Undo): Tool[] {
  const label = LABEL[u.kind];
  const onMessage = (id: string): Tool => ({ slug: "GMAIL_ADD_LABEL_TO_EMAIL", args: { message_id: id, add_label_ids: [label] } });
  const onThread: Tool = { slug: "GMAIL_MODIFY_THREAD_LABELS", args: { thread_id: u.threadId, add_label_ids: [label] } };
  if (u.had && u.had.length <= MAX_RESTORE) return u.had.map(onMessage);
  if (u.had) return [onThread];
  if (u.kind === "read" && u.message) return [onMessage(u.message)];
  return u.threadId ? [onThread] : u.message ? [onMessage(u.message)] : [];
}

/** `POST /mail/actions/:id/undo` : défaire, une fois, dans les 2 minutes. */
export async function undoMailAction(id: string, device?: string): Promise<{ undone: true }> {
  const u = undos.get(id);
  if (!u || u.until < Date.now()) throw new HttpError(409, "C'est trop tard pour annuler. Tu peux le faire dans Gmail.", "too_late");
  undos.delete(id);
  const tools = restoreTools(u);
  try {
    if (tools.length) await gmail(u.box, tools);
  } catch (e) {
    // Gmail n'a pas répondu : on peut réessayer, tant que le délai court.
    undos.set(id, u);
    throw e;
  }
  const ref = { thread: u.threadId || undefined, message: u.message };
  const onMessages = tools.every((t) => t.slug === "GMAIL_ADD_LABEL_TO_EMAIL");
  relabel(ref, onMessages ? tools.map((t) => String(t.args.message_id)) : null, LABEL[u.kind], true);
  note(`Tu as ${UNDONE[u.kind]} ${mailWords(u.words, u.box)}`, "changed", u, tools[0]?.slug ?? "", device);
  return { undone: true };
}
