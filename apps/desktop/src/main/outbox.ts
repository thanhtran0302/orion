/**
 * La boîte d'envoi (ticket #15) : un message écrit sans réseau (métro, avion, serveur qui redémarre) attend ici au lieu
 * d'échouer, puis part seul au retour du réseau, une seule fois, dans l'ordre d'écriture. Le même code sur le Mac et
 * sur l'iPhone. Les règles (quelle erreur, combien de temps, dans quel ordre) : shared/outbox.ts.
 *
 * - Le message porte `outbox: "waiting"` (« Envoi dès que tu as du réseau ») ; sa réponse, qui n'a pas pu partir,
 *   s'efface. Il reste sur cet appareil (sync.ts ne l'envoie pas) tant qu'il attend.
 * - Ce que l'agent reçoit avec lui (images, textes des documents) et les pièces jointes que les documents n'ont pas pu
 *   garder sont dans userData, sous son identifiant (`outbox-<id>.json`) ; la liste, dans `outbox.json`. Effacés à
 *   l'envoi ou à l'annulation.
 * - Il part quand le serveur répond de nouveau : essais réguliers (2 s, puis jusqu'à 1 min), retour au premier plan,
 *   synchro retrouvée. Après 12 h (30 min pour une demande qui a pu arriver chez Hermes), il ne part plus seul :
 *   « Pas envoyé · Réessayer ».
 * - « Annuler » le retire, « Réessayer » le remet en route.
 *
 * Sans Electron (le dossier et le reste arrivent par `startOutbox`), pour être testé.
 */
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Attachment, AttachmentUpload, ChatMessage, Conversation } from "../shared/types";
import { expired, heads, retryDelay, WAIT_MS, type OutboxEntry, type SendFailure } from "../shared/outbox";

/** Ce que l'agent reçoit avec le message (attachments.ts, `Payload`). */
export type HeldPayload = { images: string[]; documents: string[] };

/** Une pièce jointe que les documents n'ont pas pu garder (pas de réseau) : ses octets, pour la garder au renvoi. */
export type HeldFile = { attachmentId: string; name: string; mime: string; size: number; data: string };

/** Ce qui est gardé avec un message qui attend. `texts` : le texte tiré de chaque document, par pièce jointe. */
export type Held = { payload: HeldPayload; texts?: Record<string, string>; files?: HeldFile[] };

/** Un message à renvoyer, avec ce qui est gardé pour lui. */
export type Leaving = { message: ChatMessage; entry: OutboxEntry; held?: Held };

/** `sent` : parti (ou déjà reçu) ; `held` : toujours pas de réseau, il attend encore ; `failed` : une autre erreur, sa réponse la dit. */
export type Outcome = "sent" | "held" | "failed";

export type OutboxDeps = {
  /** userData. */
  dir: string;
  conversation: (id: string) => Conversation | undefined;
  conversations: () => Conversation[];
  publish: (conversation: Conversation, message: ChatMessage) => void;
  /** Retire un message de la conversation et de l'écran (la réponse qui n'a pas pu partir, un envoi annulé). */
  remove: (conversation: Conversation, message: ChatMessage) => void;
  /** Le serveur de cette conversation répond-il ? (Un groupe y lit aussi ce que le service a déjà reçu.) */
  reachable: (conversation: Conversation, entry: OutboxEntry) => Promise<boolean>;
  /** Renvoie le premier message (et ceux partis avec lui la première fois). */
  send: (conversation: Conversation, leaving: Leaving[]) => Promise<Outcome>;
  now?: () => number;
};

/** Au-delà, les octets des pièces jointes ne sont pas gardés : l'agent reçoit quand même leur contenu (images, textes). */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

let deps: OutboxDeps | null = null;
let entries: OutboxEntry[] = [];
/** Ce qui est gardé pour chaque message, en mémoire, en attendant d'être écrit (ou relu). */
const cache = new Map<string, Held>();
const writing = new Map<string, Promise<void>>();
let timer: ReturnType<typeof setTimeout> | undefined;
let attempt = 0;
let flushing: Promise<void> | null = null;
let again = false;

const now = () => (deps?.now ?? Date.now)();
const listFile = () => join(deps!.dir, "outbox.json");
/** Un fichier par message, à plat : le `fs` d'iOS ne connaît que les fichiers de userData, sans dossier. */
const heldFile = (id: string) => join(deps!.dir, `outbox-${id}.json`);

export function startOutbox(next: OutboxDeps): void {
  deps = next;
  entries = load();
  // Ce qui a changé pendant que l'app était fermée : un message parti ailleurs, supprimé, trop vieux.
  for (const entry of [...entries]) {
    const found = locate(entry);
    if (!found || !found.message.outbox) drop(entry);
  }
  adopt();
  expire();
  for (const entry of entries) mark(deps.conversation(entry.conversationId), entry);
  save();
  schedule();
}

/** Des messages attendent le réseau dans cette conversation : un nouveau message passe derrière eux. */
export function waitingIn(conversationId: string): boolean {
  return entries.some((e) => e.conversationId === conversationId && !e.failed);
}

export type HoldOptions = {
  failure: SendFailure;
  /** La réponse dont le run n'a pas pu partir : elle s'efface, son identifiant resservira de clé. */
  reply?: ChatMessage;
  /** Les autres messages de la même demande (chacun mis en attente lui aussi) : ils repartiront avec celui-ci. */
  together?: ChatMessage[];
  group?: boolean;
  queue?: boolean;
  payload: HeldPayload;
  texts?: Record<string, string>;
  /** Les pièces jointes que les documents n'ont pas gardées, à lire pour les garder aussi. */
  uploads?: { attachment: Attachment; upload: AttachmentUpload; read: () => Promise<Uint8Array> }[];
};

/**
 * Le message ne part pas, faute de réseau : il attend ici. Tout de suite (sa réponse s'efface, la bulle le dit) ; ce
 * qui est gardé pour lui s'écrit ensuite. Un message qui attendait déjà (renvoi raté) garde sa date de premier essai.
 */
export function hold(conversation: Conversation, message: ChatMessage, options: HoldOptions): void {
  if (!deps) throw new Error("La boîte d'envoi n'est pas prête.");
  if (options.reply && conversation.messages.includes(options.reply)) deps.remove(conversation, options.reply);
  const before = entries.find((e) => e.id === message.id);
  const entry: OutboxEntry = {
    id: message.id,
    conversationId: conversation.id,
    createdAt: message.createdAt,
    since: before?.since ?? now(),
    failure: before?.failure === "unknown" ? "unknown" : options.failure,
    ...((options.reply?.id ?? before?.replyId) ? { replyId: options.reply?.id ?? before?.replyId } : {}),
    ...(options.together?.length ? { together: options.together.map((m) => m.id) } : before?.together ? { together: before.together } : {}),
    ...(options.group ? { group: true as const } : {}),
    ...(options.queue ? { queue: true as const } : {}),
  };
  entries = [...entries.filter((e) => e.id !== message.id), entry];
  delete message.delivery;
  message.outbox = "waiting";
  deps.publish(conversation, message);
  save();
  if (!cache.has(message.id) && !existsSync(heldFile(message.id))) keep(message.id, options);
  // Un nouveau message : premier essai dans 2 s. Un renvoi raté garde son délai, qui s'allonge.
  if (!before) attempt = 0;
  schedule();
}

/** Garde sur disque ce qui part avec le message : le contenu pour l'agent, et les pièces jointes non gardées. */
function keep(id: string, options: HoldOptions): void {
  const held: Held = { payload: options.payload, ...(options.texts && Object.keys(options.texts).length ? { texts: options.texts } : {}) };
  cache.set(id, held);
  const task = (async () => {
    let total = 0;
    const files: HeldFile[] = [];
    for (const { attachment, upload, read } of options.uploads ?? []) {
      total += upload.size;
      if (total > MAX_FILE_BYTES) break;
      try {
        files.push({ attachmentId: attachment.id, name: upload.name, mime: upload.mime, size: upload.size, data: Buffer.from(await read()).toString("base64") });
      } catch (e) {
        console.warn(`Boîte d'envoi : « ${upload.name} » n'a pas pu être gardé :`, (e as Error).message);
      }
    }
    if (files.length) held.files = files;
    // Envoyé ou annulé pendant la lecture : plus rien à écrire.
    if (!entries.some((e) => e.id === id)) return;
    write(heldFile(id), held);
  })().catch((e: Error) => console.error("Boîte d'envoi :", e.message));
  writing.set(id, task);
  void task.finally(() => writing.get(id) === task && writing.delete(id));
}

/** Ce qui est gardé pour ce message (vide si le fichier s'est perdu : le texte part quand même). */
async function heldFor(id: string): Promise<Held | undefined> {
  await writing.get(id);
  const cached = cache.get(id);
  if (cached) return cached;
  try {
    const held = JSON.parse(readFileSync(heldFile(id), "utf8")) as Held;
    cache.set(id, held);
    return held;
  } catch {
    return undefined;
  }
}

/** Les octets d'une pièce jointe gardée, prêts pour les documents (documents.ts, `keepAttachments`). */
export function savedUploads(message: ChatMessage, held: Held | undefined): { uploads: AttachmentUpload[]; attachments: Attachment[] } {
  const uploads: AttachmentUpload[] = [];
  const attachments: Attachment[] = [];
  for (const file of held?.files ?? []) {
    const attachment = message.attachments?.find((a) => a.id === file.attachmentId);
    if (!attachment || attachment.documentId) continue;
    uploads.push({ name: file.name, mime: file.mime, size: file.size, data: new Uint8Array(Buffer.from(file.data, "base64")) });
    attachments.push(attachment);
  }
  return { uploads, attachments };
}

/** « Annuler » : le message ne partira pas ; il disparaît de la conversation. */
export function cancelSend(conversationId: string, messageId: string): void {
  if (!deps) return;
  const entry = entries.find((e) => e.id === messageId && e.conversationId === conversationId);
  const conversation = deps.conversation(conversationId);
  const message = conversation?.messages.find((m) => m.id === messageId);
  if (!entry && !message?.outbox) return;
  if (entry) {
    // Ceux qui devaient partir avec lui partiront seuls, à leur tour ; lui ne part plus avec un autre.
    drop(entry);
    for (const other of entries) if (other.together?.includes(messageId)) other.together = other.together.filter((id) => id !== messageId);
    save();
  }
  if (conversation && message) deps.remove(conversation, message);
  schedule();
}

/** « Réessayer » : les messages de la conversation qui ne partaient plus seuls repartent, dans l'ordre. */
export function resendHeld(conversationId: string): void {
  if (!deps) return;
  const conversation = deps.conversation(conversationId);
  for (const entry of entries.filter((e) => e.conversationId === conversationId && e.failed)) {
    delete entry.failed;
    entry.since = now();
    mark(conversation, entry);
  }
  save();
  attempt = 0;
  void flushOutbox();
}

/**
 * Essaie d'envoyer ce qui attend (le réseau est peut-être revenu). Un seul passage à la fois : demandé pendant un
 * passage, un autre suit. La promesse tient jusqu'à la fin du passage en cours.
 */
export function flushOutbox(): Promise<void> {
  if (!deps) return Promise.resolve();
  if (flushing) {
    again = true;
    return flushing;
  }
  clearTimeout(timer);
  const pass = flushAll()
    .catch((e: Error) => console.error("Boîte d'envoi :", e.message))
    .finally(() => {
      flushing = null;
      if (again) {
        again = false;
        attempt = 0;
        void flushOutbox();
      } else schedule();
    });
  flushing = pass;
  return pass;
}

/** Le réseau est revenu (le service répond) : on essaie tout de suite, et les essais suivants repartent de 2 s. */
export function networkBack(): void {
  attempt = 0;
  void flushOutbox();
}

async function flushAll(): Promise<void> {
  expire();
  const conversations = [...new Set(heads(entries).map((e) => e.conversationId))];
  let progress = false;
  for (const id of conversations) progress = (await flushConversation(id)) || progress;
  if (progress) attempt = 0;
}

/** Les messages d'une conversation, un par un, dans l'ordre ; on s'arrête au premier qui ne part pas. */
async function flushConversation(conversationId: string): Promise<boolean> {
  let progress = false;
  for (;;) {
    const head = heads(entries).find((e) => e.conversationId === conversationId);
    if (!head || !deps) return progress;
    const found = locate(head);
    if (!found || !found.message.outbox) {
      // Supprimé, ou parti entre-temps (le service l'avait reçu).
      drop(head);
      save();
      progress = true;
      continue;
    }
    if (!(await deps.reachable(found.conversation, head))) return progress;
    // La synchro a pu dire, pendant ce temps, que le service l'avait déjà reçu.
    const still = locate(head);
    if (!still || !still.message.outbox || !entries.includes(head)) continue;
    const leaving: Leaving[] = [];
    for (const id of [head.id, ...(head.together ?? [])]) {
      const message = still.conversation.messages.find((m) => m.id === id);
      const entry = entries.find((e) => e.id === id);
      if (message?.outbox && entry) leaving.push({ message, entry, held: await heldFor(id) });
    }
    const outcome = await deps.send(still.conversation, leaving);
    if (outcome === "held") return progress;
    for (const { entry } of leaving) drop(entry);
    save();
    progress = true;
  }
}

/** Trop vieux pour partir seul : toute la conversation attend « Réessayer », pour que rien ne passe devant. */
function expire(): void {
  if (!deps) return;
  const t = now();
  let changed = false;
  for (const head of heads(entries)) {
    if (!expired(head, t)) continue;
    const conversation = deps.conversation(head.conversationId);
    for (const entry of entries.filter((e) => e.conversationId === head.conversationId)) {
      entry.failed = true;
      mark(conversation, entry);
    }
    changed = true;
  }
  if (changed) save();
}

/** Des messages marqués « en attente » sans rien dans la liste (fichier perdu) : ils attendent « Réessayer ». */
function adopt(): void {
  if (!deps) return;
  for (const conversation of deps.conversations()) {
    for (const message of conversation.messages) {
      if (!message.outbox || entries.some((e) => e.id === message.id)) continue;
      entries.push({ id: message.id, conversationId: conversation.id, createdAt: message.createdAt, since: now() - WAIT_MS - 1, failure: "unsent", failed: true });
    }
  }
}

/** La bulle dit où en est le message. */
function mark(conversation: Conversation | undefined, entry: OutboxEntry): void {
  const message = conversation?.messages.find((m) => m.id === entry.id);
  const next = entry.failed ? "failed" : "waiting";
  if (!conversation || !message || message.outbox === next) return;
  message.outbox = next;
  deps?.publish(conversation, message);
}

function locate(entry: OutboxEntry): { conversation: Conversation; message: ChatMessage } | undefined {
  const conversation = deps?.conversation(entry.conversationId);
  const message = conversation?.messages.find((m) => m.id === entry.id);
  return conversation && message ? { conversation, message } : undefined;
}

/** Retire un message de la liste, et ce qui était gardé pour lui. */
function drop(entry: OutboxEntry): void {
  entries = entries.filter((e) => e.id !== entry.id);
  cache.delete(entry.id);
  try {
    if (deps && existsSync(heldFile(entry.id))) unlinkSync(heldFile(entry.id));
  } catch {
    /* déjà effacé */
  }
}

function schedule(): void {
  clearTimeout(timer);
  if (!entries.some((e) => !e.failed)) {
    attempt = 0;
    return;
  }
  timer = setTimeout(() => void flushOutbox(), retryDelay(attempt++));
  (timer as { unref?: () => void }).unref?.();
}

/** Les essais s'arrêtent (les tests, entre deux essais). */
export function stopOutbox(): void {
  clearTimeout(timer);
  deps = null;
  entries = [];
  cache.clear();
}

function load(): OutboxEntry[] {
  try {
    const list = JSON.parse(readFileSync(listFile(), "utf8")) as unknown;
    return Array.isArray(list) ? list.filter((e): e is OutboxEntry => typeof e?.id === "string" && typeof e?.conversationId === "string") : [];
  } catch {
    return [];
  }
}

function save(): void {
  if (!deps) return;
  if (entries.length === 0 && !existsSync(listFile())) return;
  write(listFile(), entries);
}

function write(path: string, data: unknown): void {
  const tmp = path + ".tmp";
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  renameSync(tmp, path);
}
