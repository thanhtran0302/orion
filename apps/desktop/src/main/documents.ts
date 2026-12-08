/**
 * Les documents de l'utilisateur, gardés sur le serveur par le service (apps/sync/src/documents.ts) : chaque pièce
 * jointe envoyée à Orion y va, et ses agents s'en resservent (un CV pour une candidature, une pièce d'identité…).
 *
 * - Les fiches arrivent par la synchro (sync.ts, sorte `document`) et sont gardées ici (userData/documents.json), pour
 *   la page Documents et la consigne des agents (persona.ts). Seul le service les écrit : l'app lui demande d'envoyer,
 *   renommer, décrire ou supprimer, et range tout de suite la fiche qu'il renvoie (la synchro la confirme ensuite).
 * - Un fichier part par morceaux, lus sur le disque au moment de partir (`sendFile`) : il peut peser plusieurs Go,
 *   seul compte le plafond de tous les documents. Un service d'avant (sans « uploads ») le prend d'un bloc, 25 Mo au plus.
 * - Ce que l'agent dit d'un document en le lisant (bloc ```orion-document```) devient sa catégorie et sa description.
 * - Sans le service (ou avec un service trop ancien), rien ne change : les pièces jointes partent comme avant.
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Attachment, AttachmentUpload, DocumentsUsage, UploadProgress, UserDocument } from "../shared/types";
import { prepareAttachments, readUpload, type Texts } from "./attachments";
import { saveFromService } from "./downloads";
import { fetchService, serviceHas, serviceRequest } from "./sync";

/** Au plus autant de documents dans la consigne des agents : les plus récents. Les autres restent dans le dossier. */
const LISTED = 60;
/** Le texte d'un document que le service garde (MAX_TEXT_CHARS, apps/sync/src/documents.ts). */
const MAX_TEXT_CHARS = 500_000;
/** Un service d'avant prend un fichier d'un bloc, 25 Mo au plus. */
const MAX_BLOCK_BYTES = 25 * 1024 * 1024;
/** Un morceau perdu en route (réseau, service qui redémarre) est renvoyé : 4 essais en tout. */
const CHUNK_TRIES = 4;

const file = () => join(app.getPath("userData"), "documents.json");
let store: Record<string, UserDocument> | null = null;
const listeners = new Set<(list: UserDocument[]) => void>();

function load(): Record<string, UserDocument> {
  if (!store) {
    try {
      store = JSON.parse(readFileSync(file(), "utf8")) as Record<string, UserDocument>;
    } catch {
      store = {}; // premier lancement
    }
  }
  return store;
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(load()), { mode: 0o600 });
  renameSync(tmp, file());
  const list = listDocuments();
  for (const listener of listeners) listener(list);
}

/** L'interface suit les documents (`orion:documents`). */
export function onDocuments(listener: (list: UserDocument[]) => void): void {
  listeners.add(listener);
}

/** Les documents, du plus récent au plus ancien. Vide si le serveur ne les garde pas. */
export function listDocuments(): UserDocument[] {
  if (!serviceHas("documents")) return [];
  return Object.values(load()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getDocument(id: string): UserDocument | undefined {
  return load()[id];
}

/** Synchro : une fiche nouvelle ou modifiée. Renvoie true si elle a changé ici. */
export function putDocument(doc: UserDocument): boolean {
  const before = load()[doc.id];
  if (before && JSON.stringify(before) === JSON.stringify(doc)) return false;
  load()[doc.id] = doc;
  save();
  return true;
}

/** Synchro : une fiche supprimée. */
export function dropDocument(id: string): boolean {
  if (!(id in load())) return false;
  delete load()[id];
  save();
  return true;
}

/** Un autre serveur : ses documents ne sont pas ceux d'ici. */
export function clearDocuments(): void {
  if (Object.keys(load()).length === 0) return;
  store = {};
  save();
}

// ---------------------------------------------------------------- Le service

/** Le service a répondu par une erreur (`status`), ou pas répondu du tout (0). */
class ServiceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function ensureDocuments(): void {
  if (!serviceHas("documents")) throw new Error("Ton serveur ne garde pas encore les documents : il faut mettre à jour son service Orion.");
}

/** Une requête au service des documents : du JSON, ou les octets d'un morceau de fichier. */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  ensureDocuments();
  const type = typeof init.body === "string" ? "application/json" : "application/octet-stream";
  let res: Response;
  try {
    res = await fetchService(`/documents${path}`, init.body ? { ...init, headers: { "Content-Type": type } } : init);
  } catch {
    throw new ServiceError(0, "Le serveur ne répond pas. Réessaie dans un instant.");
  }
  if (!res.ok) {
    const message = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message;
    throw new ServiceError(res.status, message ?? `Le serveur a répondu ${res.status}.`);
  }
  return (path.endsWith("/file") || path.endsWith("/text") ? res : await res.json()) as T;
}

// ---------------------------------------------------------------- Envoyer

const uploads = new Map<string, UploadProgress>();
const uploadListeners = new Set<(list: UploadProgress[]) => void>();

/** L'interface suit les fichiers qui partent (`orion:uploads`) : la bulle du message et la page Documents. */
export function onUploads(listener: (list: UploadProgress[]) => void): void {
  uploadListeners.add(listener);
}

export function currentUploads(): UploadProgress[] {
  return [...uploads.values()];
}

/** Où en est un envoi ; `done` : il est fini (ou a échoué). */
function progress(entry: UploadProgress, done = false): void {
  if (done) uploads.delete(entry.id);
  else uploads.set(entry.id, { ...entry });
  const list = currentUploads();
  for (const listener of uploadListeners) listener(list);
}

/**
 * Garde un fichier dans les documents. Il part par morceaux, que le service recolle : Cloudflare refuse un envoi de plus
 * de 100 Mo d'un coup, et chaque morceau n'est lu qu'au moment de partir (un fichier de plusieurs Go ne passe jamais en
 * entier par la mémoire). Seul le plafond de tous les documents compte : le service refuse dès le début ce qui n'y
 * tient pas. `replace` : une nouvelle version de ce document.
 */
async function sendFile(upload: AttachmentUpload, attachment: Attachment, texts: Texts, { source, replace }: { source?: UserDocument["source"]; replace?: string } = {}): Promise<UserDocument> {
  const size = attachment.size;
  const info = {
    name: upload.name,
    mime: upload.mime || "application/octet-stream",
    ...(texts[attachment.id] ? { text: texts[attachment.id].slice(0, MAX_TEXT_CHARS) } : {}),
    ...(attachment.preview ? { preview: attachment.preview } : {}),
    ...(source ? { source } : {}),
  };
  if (!serviceHas("uploads")) {
    if (size > MAX_BLOCK_BYTES) throw new Error(`« ${upload.name} » dépasse 25 Mo, le plus que ton serveur prend : il faut mettre à jour son service Orion.`);
    const data = Buffer.from(await readUpload(upload, 0, size)).toString("base64");
    const body = JSON.stringify({ ...info, data });
    const { document } = await request<{ document: UserDocument }>(replace ? `/${replace}` : "", { method: replace ? "PUT" : "POST", body, signal: AbortSignal.timeout(10 * 60_000) });
    putDocument(document);
    return document;
  }

  const { upload: started } = await request<{ upload: { id: string; chunk: number } }>("/uploads", { method: "POST", body: JSON.stringify({ ...info, size, ...(replace ? { replace } : {}) }) });
  const path = `/uploads/${started.id}`;
  const entry: UploadProgress = { id: attachment.id, name: attachment.name, sent: 0, size };
  progress(entry);
  try {
    while (entry.sent < size) {
      const end = Math.min(size, entry.sent + started.chunk);
      await sendChunk(`${path}?offset=${entry.sent}`, await readUpload(upload, entry.sent, end));
      entry.sent = end;
      progress(entry);
    }
    const { document } = await request<{ document: UserDocument }>(path, { method: "POST" });
    putDocument(document);
    return document;
  } catch (e) {
    void request(path, { method: "DELETE" }).catch(() => {});
    throw e;
  } finally {
    progress(entry, true);
  }
}

/** Un morceau, renvoyé s'il se perd en route ou si le service ne répond pas (il redémarre), de plus en plus espacé. */
async function sendChunk(path: string, bytes: Uint8Array): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await request(path, { method: "PUT", body: bytes as Uint8Array<ArrayBuffer>, signal: AbortSignal.timeout(5 * 60_000) });
      return;
    } catch (e) {
      const status = e instanceof ServiceError ? e.status : 0;
      if (attempt >= CHUNK_TRIES || (status !== 0 && status < 500) || status === 507) throw e;
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
}

/**
 * Garde les pièces jointes d'un message dans les documents (`attachment.documentId`), puis renvoie ce que l'agent doit
 * savoir : où les trouver sur son ordinateur. Un fichier qui n'a pas pu être gardé part quand même avec le message.
 */
export async function keepAttachments(uploads: AttachmentUpload[], attachments: Attachment[], texts: Texts, source: NonNullable<UserDocument["source"]>): Promise<string[]> {
  if (!serviceHas("documents") || uploads.length === 0) return [];
  const kept: string[] = [];
  for (const [i, upload] of uploads.entries()) {
    const attachment = attachments[i];
    try {
      const doc = await sendFile(upload, attachment, texts, { source });
      attachment.documentId = doc.id;
      kept.push(`- « ${doc.name} » (document ${doc.id}) : ${doc.path}`);
    } catch (e) {
      console.warn(`Documents : « ${upload.name} » n'a pas été gardé :`, (e as Error).message);
    }
  }
  if (!kept.length) return [];
  return [`[Pièces jointes gardées dans les documents de l'utilisateur, sur ton ordinateur :\n${kept.join("\n")}\nDécris chacune avec un bloc orion-document, comme le disent tes consignes.]`];
}

/** Page Documents : ajouter des fichiers, sans passer par un message (ni sa limite de pièces jointes), l'un après l'autre. */
export async function addDocuments(files: AttachmentUpload[]): Promise<void> {
  ensureDocuments();
  for (const upload of files) {
    const { attachments, texts } = await prepareAttachments([upload]);
    await sendFile(upload, attachments[0], texts);
  }
}

/**
 * Un texte écrit par Orion, gardé comme un document, avec sa catégorie et sa description (comme le bloc
 * ```orion-document```) : le reste d'un import de mémoire (ticket #43), que les agents liront au besoin.
 */
export async function keepNote(name: string, text: string, details: { category: string; description: string }): Promise<UserDocument> {
  ensureDocuments();
  const data = new TextEncoder().encode(text);
  const upload: AttachmentUpload = { name, mime: "text/markdown", size: data.byteLength, data };
  const { attachments, texts } = await prepareAttachments([upload]);
  const doc = await sendFile(upload, attachments[0], texts);
  await update(doc.id, details).catch((e: Error) => console.warn("Documents : description non gardée :", e.message));
  return getDocument(doc.id) ?? doc;
}

export async function replaceDocument(id: string, upload: AttachmentUpload): Promise<void> {
  ensureDocuments();
  const { attachments, texts } = await prepareAttachments([upload]);
  await sendFile(upload, attachments[0], texts, { replace: id });
}

type Details = { name?: string; category?: string | null; description?: string | null; date?: string | null };

async function update(id: string, details: Details): Promise<void> {
  const { document } = await request<{ document: UserDocument }>(`/${id}`, { method: "PATCH", body: JSON.stringify(details) });
  putDocument(document);
}

export function renameDocument(id: string, name: string): Promise<void> {
  return update(id, { name });
}

export async function deleteDocument(id: string): Promise<void> {
  await request(`/${id}`, { method: "DELETE" });
  dropDocument(id);
}

export async function documentFile(id: string): Promise<Uint8Array> {
  const res = await request<Response>(`/${id}/file`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function documentText(id: string): Promise<string> {
  return (await request<Response>(`/${id}/text`)).text();
}

/** Sur le Mac dans Téléchargements, sur iOS dans la feuille de partage (downloads.ts), au fil de l'eau : il peut peser des Go. */
export async function downloadDocument(id: string): Promise<{ saved: string | null }> {
  ensureDocuments();
  return { saved: await saveFromService(getDocument(id)?.name ?? "Document", serviceRequest(`/documents/${id}/file?download=1`)) };
}

export async function documentsUsage(): Promise<DocumentsUsage | null> {
  if (!serviceHas("documents")) return null;
  const usage = await request<DocumentsUsage>("");
  // Un service à jour prend les fichiers par morceaux : plus de plafond par fichier.
  if (serviceHas("uploads")) delete usage.maxFile;
  return usage;
}

// ---------------------------------------------------------------- Ce que l'agent en dit

type Block = { id?: unknown; category?: unknown; description?: unknown; date?: unknown };

/** Les blocs ```orion-document``` d'une réponse (un objet, ou une liste d'objets). */
export function documentBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  for (const match of text.matchAll(/```orion-document\s*\n([\s\S]*?)```/g)) {
    try {
      const data = JSON.parse(match[1]) as unknown;
      for (const item of Array.isArray(data) ? data : [data]) if (item && typeof item === "object") blocks.push(item as Block);
    } catch {
      /* bloc illisible : ignoré */
    }
  }
  return blocks;
}

/**
 * Range la description que l'agent a donnée de ses documents. Plusieurs appareils peuvent voir la même réponse : rien
 * ne part si la fiche dit déjà la même chose.
 */
export function describeFrom(text: string): void {
  if (!serviceHas("documents") || !text.includes("```orion-document")) return;
  for (const block of documentBlocks(text)) {
    const doc = typeof block.id === "string" ? getDocument(block.id) : undefined;
    if (!doc) continue;
    const details: Details = {};
    for (const key of ["category", "description", "date"] as const) {
      const value = block[key];
      if (typeof value === "string" && value.trim() && value.trim() !== doc[key]) details[key] = value.trim();
    }
    if (Object.keys(details).length) void update(doc.id, details).catch((e: Error) => console.warn("Documents : description non gardée :", e.message));
  }
}

// ---------------------------------------------------------------- La consigne des agents

const day = (ms: number) => new Date(ms).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });

/** Ce que les agents savent des documents : où ils sont, quand s'en servir, et la liste. */
export function documentNotes(): string[] {
  if (!serviceHas("documents")) return [];
  const docs = listDocuments();
  const root = docs[0]?.path.split("/").slice(0, -2).join("/");
  const lines = docs.slice(0, LISTED).map((d) => {
    const about = [d.category, d.description].filter(Boolean).join(" : ");
    return `- ${d.id} · « ${d.name} »${about ? ` · ${about}` : " · pas encore décrit"}${d.date ? ` · daté de ${d.date}` : ""} · ajouté le ${day(d.addedAt)}`;
  });
  return [
    `Les documents de l'utilisateur : chaque fichier qu'il envoie à Orion est gardé pour toi${root ? `, dans ${root}` : ""}, dans un dossier à son identifiant, sous son vrai nom. Pour en lire le texte, utilise l'outil document_text avec son identifiant (s'il n'est pas dans ta liste, cherche « document_text » avec tool_search) ; sans texte (une image, un document scanné), regarde-le avec vision_analyze et son chemin. Tu peux les joindre à un formulaire, une candidature ou un e-mail avec l'outil browser_upload (la boîte de dialogue de fichiers du navigateur ne s'ouvre pas), mais pas les modifier.`,
    "Avant de demander un document à l'utilisateur (CV, pièce d'identité, justificatif de domicile, RIB, avis d'imposition, fiche de paie, diplôme…), regarde s'il est dans ses documents. S'il y est, ouvre-le pour vérifier qu'il est à jour : sa date, son contenu (le dernier poste d'un CV, la validité d'une pièce d'identité, un justificatif de moins de 3 mois…). À jour : utilise-le, et dis en une phrase lequel (« J'utilise ton CV de mars 2026 »). Ancien ou douteux : demande-lui en une phrase s'il est toujours bon, ou s'il en a une version plus récente. Ne lui redemande jamais un document que tu as déjà et qui est à jour.",
    'Quand tu lis un document qui n\'est pas encore décrit (ou dont la description est fausse), décris-le à la fin de ta réponse avec un bloc de code de langage « orion-document » contenant uniquement {"id": "son identifiant", "category": "CV, Pièce d\'identité, Justificatif de domicile, Facture, Contrat, Fiche de paie, Impôts, Banque, Diplôme, Santé, Photo ou Autre", "description": "une phrase : ce que c\'est, et ce qui compte pour s\'en resservir", "date": "la date du document lui-même, si tu la trouves (mars 2026)"}. Un bloc par document. L\'app le range avec cette description, sans l\'afficher en entier.',
    lines.length
      ? `Ses documents, du plus récent au plus ancien${docs.length > LISTED ? ` (les ${LISTED} plus récents sur ${docs.length})` : ""} :\n${lines.join("\n")}`
      : "Il n'a encore aucun document.",
  ];
}
