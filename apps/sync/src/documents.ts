/**
 * Les documents de l'utilisateur : chaque fichier qu'il envoie à Orion est gardé sur le serveur, dans un dossier dédié
 * (DOCUMENTS_DIR), pour que ses agents s'en resservent (un CV pour une candidature, une pièce d'identité…).
 *
 * - Sur le disque : un sous-dossier par document, `<DOCUMENTS_DIR>/<id>/`, avec le fichier sous son vrai nom (un site
 *   de candidature voit « CV Thanh Tran.pdf ») et, s'il y en a, le texte que l'app en a tiré (`.texte.txt` : un nom
 *   caché, que le fichier de l'utilisateur ne peut pas prendre).
 * - L'agent n'a ni terminal ni fichiers (deploy/verrou.sh) : il lit leur texte par l'outil `document_text` du serveur
 *   MCP orion-documents (`POST /mcp/documents`, plus bas), et les envoie avec son navigateur. Le dossier appartient au
 *   service et à son groupe (celui de l'agent, `2750`) : il peut les lire mais pas les modifier ni les supprimer.
 * - Dans la base : un enregistrement `document` par fichier (nom, taille, catégorie, description…), écrit par le
 *   service seul. Les appareils le reçoivent par la synchro, comme le reste, et passent par ici pour le changer.
 * - Un plafond pour l'ensemble (DOCUMENTS_QUOTA_MB, 5 Go par défaut), aucun par fichier : un seul fichier peut le
 *   prendre en entier. Il arrive par morceaux (`startUpload`, plus bas), parce que Cloudflare refuse un envoi de plus
 *   de 100 Mo d'un coup. L'envoi d'un bloc (le fichier en base64 dans du JSON) reste pour les apps d'avant, à 25 Mo.
 */
import { randomBytes } from "node:crypto";
import { accessSync, constants, createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, stat, truncate, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { documentsUsed, force, record, type Change } from "./db.ts";
import { serveMcp, toolText, type McpServer, type ToolResult } from "./mcp.ts";

const DIR = (process.env.DOCUMENTS_DIR ?? "").replace(/\/+$/, "");
const QUOTA = Number(process.env.DOCUMENTS_QUOTA_MB ?? 5120) * 1024 * 1024;
/** L'envoi d'un bloc, celui des apps d'avant (0.2.18 et avant) : 25 Mo au plus. */
const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Un morceau d'un envoi : sous les 12 Mo que nginx et Caddy laissent passer chez les clients (bundle/). */
const CHUNK_BYTES = Number(process.env.DOCUMENTS_CHUNK_KB ?? 8192) * 1024;
/** Un envoi sans nouveau morceau depuis 30 minutes est abandonné, et sa place rendue. */
const UPLOAD_IDLE_MS = Number(process.env.UPLOAD_IDLE_MS ?? 30 * 60_000);
const MAX_TEXT_CHARS = 500_000;
const MAX_PREVIEW_CHARS = 200_000;
/** Le texte du document, à côté du fichier. Les noms de fichiers ne commencent jamais par un point (`cleanName`). */
const TEXT_FILE = ".texte.txt";
/** L'« appareil » sous lequel le service écrit les fiches (comme les tours de groupe). */
const DEVICE = "orion-sync";

/** Ce qu'un envoi d'un bloc peut peser : le fichier en base64, son texte et sa vignette. */
export const MAX_UPLOAD_BODY = Math.ceil((MAX_FILE_BYTES * 4) / 3) + MAX_TEXT_CHARS * 4 + MAX_PREVIEW_CHARS + 64 * 1024;
/** Le début d'un envoi par morceaux : sa description, son texte (échappé dans le JSON) et sa vignette. */
export const MAX_START_BODY = MAX_TEXT_CHARS * 6 + MAX_PREVIEW_CHARS + 64 * 1024;

/** La fiche d'un document, telle que les appareils la reçoivent. `path` et `textPath` : pour l'agent seulement. */
export type DocumentData = {
  name: string;
  mime: string;
  size: number;
  addedAt: number;
  updatedAt: number;
  path: string;
  textPath?: string;
  /** Caractères du texte tiré du fichier (0 : rien à lire, image ou document scanné). */
  textChars: number;
  /** Vignette d'une image (JPEG en data URL). */
  preview?: string;
  /** Ce que l'agent en a dit en le lisant : « CV », « Pièce d'identité »… */
  category?: string;
  description?: string;
  /** La date du document lui-même (« mars 2026 »), si l'agent l'a trouvée. */
  date?: string;
  /** Le message avec lequel il est arrivé, ou le mail reçu par un agent dont c'est une pièce jointe (courrier.ts). */
  source?: { conversationId: string; messageId: string } | { mailId: string };
};

/**
 * Ce que l'app dit d'un fichier qu'elle envoie : son nom, son type, le texte qu'elle en a tiré, sa vignette. `category` :
 * seulement quand le service range lui-même un fichier (« Pièce jointe », courrier.ts) ; l'app ne la donne pas.
 */
export type UploadInfo = { name: string; mime: string; text?: string; preview?: string; source?: DocumentData["source"]; category?: string };
export type Upload = UploadInfo & { data: string };
export type Details = { name?: string; category?: string | null; description?: string | null; date?: string | null };

type Deps = {
  serialize: <T>(task: () => Promise<T>) => Promise<T>;
  broadcast: (rev: number) => void;
};

let deps: Deps;

export class DocumentError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function startDocuments(next: Deps): void {
  deps = next;
  // Les envois coupés par un redémarrage ne reprendront pas : l'app recommence le sien.
  if (AVAILABLE) void rm(UPLOADS, { recursive: true, force: true }).catch(() => {});
}

/** Le dossier est configuré et le service peut y écrire (vérifié au démarrage). */
const AVAILABLE = ((): boolean => {
  if (!DIR) return false;
  try {
    accessSync(DIR, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    console.error(`Documents : ${DIR} n'existe pas ou n'est pas accessible en écriture. Ils sont désactivés.`);
    return false;
  }
})();

export function documentsAvailable(): boolean {
  return AVAILABLE;
}

/** `maxFile` : pour les apps d'avant, qui envoient d'un bloc. Les autres envoient par morceaux, sans plafond par fichier. */
export async function documentsUsage(): Promise<{ used: number; quota: number; maxFile: number }> {
  return { used: await documentsUsed(), quota: QUOTA, maxFile: MAX_FILE_BYTES };
}

// ---------------------------------------------------------------- Une opération à la fois

/** Le plafond se vérifie et se consomme d'un coup : deux envois simultanés ne le dépassent pas ensemble. */
let queue: Promise<unknown> = Promise.resolve();

function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

// ---------------------------------------------------------------- Envoyer, remplacer

/** Garde un nouveau document, envoyé d'un bloc. Renvoie sa fiche. */
export function addDocument(upload: Upload): Promise<{ id: string } & DocumentData> {
  return oneAtATime(async () => {
    const file = decode(upload);
    await checkQuota(file.length);
    return keep(newId(), upload, file.length, (path) => atomicWrite(path, file));
  });
}

/** Une nouvelle version d'un document, envoyée d'un bloc (voir `keep`). */
export function replaceDocument(id: string, upload: Upload): Promise<{ id: string } & DocumentData> {
  return oneAtATime(async () => {
    const old = await current(id);
    const file = decode(upload);
    await checkQuota(file.length - old.size);
    return keep(id, upload, file.length, (path) => atomicWrite(path, file), old);
  });
}

/**
 * Range le fichier reçu et écrit sa fiche. `old` : c'est une nouvelle version de ce document (un CV mis à jour) : même
 * fiche, même catégorie, nouveau fichier. La description et la date sont effacées : l'agent les réécrira en la lisant.
 */
async function keep(id: string, info: UploadInfo, size: number, put: (path: string) => Promise<void>, old?: DocumentData): Promise<{ id: string } & DocumentData> {
  const stored = await store(id, info, size, put, old);
  const now = Date.now();
  const data: DocumentData = old
    ? { ...stored, addedAt: old.addedAt, updatedAt: now, ...(old.category ? { category: old.category } : {}), ...(old.source ? { source: old.source } : {}) }
    : { ...stored, addedAt: now, updatedAt: now, ...(info.category ? { category: info.category.slice(0, 60) } : {}), ...(info.source ? { source: info.source } : {}) };
  await save(id, data);
  return { id, ...data };
}

// ---------------------------------------------------------------- Envoyer par morceaux

/**
 * Un envoi en cours : le fichier grandit dans `<DOCUMENTS_DIR>/.envois/<id>`, que l'agent ne peut pas lire, puis
 * rejoint le dossier de son document. `reserved` : la place qu'il prendra, retenue dès le début.
 */
type Pending = { info: UploadInfo; size: number; received: number; reserved: number; replace?: string; writing: boolean; timer: NodeJS.Timeout };

const UPLOADS = join(DIR, ".envois");
const pending = new Map<string, Pending>();

/**
 * Commence l'envoi d'un fichier, de n'importe quelle taille tant qu'il tient sous le plafond : sa place est retenue tout
 * de suite, pour que deux envois ne le dépassent pas ensemble. `replace` : une nouvelle version de ce document.
 */
export function startUpload(info: UploadInfo, size: number, replace?: string): Promise<{ id: string; chunk: number }> {
  return oneAtATime(async () => {
    if (!Number.isSafeInteger(size) || size <= 0) throw new DocumentError(400, "Ce fichier est vide.");
    const old = replace === undefined ? undefined : await current(replace);
    const reserved = Math.max(0, size - (old?.size ?? 0));
    await checkQuota(reserved);
    const id = randomBytes(12).toString("hex");
    await mkdir(UPLOADS, { recursive: true, mode: 0o700 });
    await writeFile(join(UPLOADS, id), "", { mode: 0o600 });
    const timer = setTimeout(() => void cancelUpload(id), UPLOAD_IDLE_MS).unref();
    pending.set(id, { info, size, received: 0, reserved, ...(replace ? { replace } : {}), writing: false, timer });
    return { id, chunk: CHUNK_BYTES };
  });
}

/**
 * Un morceau, écrit à sa place (`offset`) : à la suite de ce qui est arrivé, ou par-dessus le dernier morceau quand
 * l'app le renvoie (la réponse s'était perdue). Un morceau coupé en route est retiré : l'app le renvoie en entier.
 */
export async function writeChunk(id: string, offset: number, req: IncomingMessage): Promise<{ received: number }> {
  const upload = pendingUpload(id);
  if (upload.writing) throw new DocumentError(409, "Un morceau de cet envoi arrive déjà.");
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > upload.received) {
    throw new DocumentError(409, `Ce morceau n'est pas le bon : le serveur attend la suite à partir de l'octet ${upload.received}.`);
  }
  const max = Math.min(CHUNK_BYTES, upload.size - offset);
  if (Number(req.headers["content-length"] ?? 0) > max) throw new DocumentError(413, "Ce morceau est trop gros.");
  upload.writing = true;
  upload.timer.refresh();
  const path = join(UPLOADS, id);
  let written = 0;
  try {
    await pipeline(
      req,
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          written += chunk.length;
          if (written > max) throw new DocumentError(413, "Ce morceau est trop gros.");
          yield chunk;
        }
      },
      createWriteStream(path, { flags: "r+", start: offset }),
    );
    upload.received = offset + written;
  } catch (e) {
    upload.received = Math.min(upload.received, offset);
    throw e;
  } finally {
    upload.writing = false;
    await truncate(path, upload.received).catch(() => {});
  }
  return { received: upload.received };
}

/** Tout est arrivé : le fichier devient un document, ou la nouvelle version de celui qu'il remplace. */
export function finishUpload(id: string): Promise<{ id: string } & DocumentData> {
  return oneAtATime(async () => {
    const upload = pendingUpload(id);
    if (upload.writing || upload.received !== upload.size) {
      throw new DocumentError(409, `L'envoi n'est pas fini : ${upload.received} octets reçus sur ${upload.size}.`);
    }
    const old = upload.replace === undefined ? undefined : await current(upload.replace);
    const part = join(UPLOADS, id);
    const put = async (path: string) => {
      await chmod(part, 0o640);
      await rename(part, path);
    };
    const doc = await keep(upload.replace ?? newId(), upload.info, upload.size, put, old);
    forget(id);
    return doc;
  });
}

/** L'app abandonne l'envoi (ou il est resté sans nouvelles) : le morceau de fichier part, la place est rendue. */
export async function cancelUpload(id: string): Promise<void> {
  if (!pending.has(id)) return;
  forget(id);
  await rm(join(UPLOADS, id), { force: true });
}

function pendingUpload(id: string): Pending {
  const upload = pending.get(id);
  if (!upload) throw new DocumentError(404, "Cet envoi n'existe plus : recommence-le.");
  return upload;
}

function forget(id: string): void {
  clearTimeout(pending.get(id)?.timer);
  pending.delete(id);
}

/** Le nom, la catégorie, la description ou la date d'un document (`null` ou "" : effacé). */
export function updateDocument(id: string, details: Details): Promise<{ id: string } & DocumentData> {
  return oneAtATime(async () => {
    const old = await current(id);
    const data: DocumentData = { ...old };
    if (details.name !== undefined) {
      const name = cleanName(details.name, old.name);
      if (name !== old.name) {
        data.name = name;
        data.path = join(DIR, id, name);
        await rename(old.path, data.path);
      }
    }
    for (const [key, max] of [["category", 60], ["description", 400], ["date", 40]] as const) {
      const value = details[key];
      if (value === undefined) continue;
      const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
      if (text) data[key] = text;
      else delete data[key];
    }
    if (JSON.stringify(data) === JSON.stringify(old)) return { id, ...old };
    data.updatedAt = Date.now();
    await save(id, data);
    return { id, ...data };
  });
}

export function deleteDocument(id: string): Promise<void> {
  return oneAtATime(async () => {
    await current(id);
    await rm(join(DIR, id), { recursive: true, force: true });
    await save(id, null);
  });
}

// ---------------------------------------------------------------- Lire

/** Envoie le fichier à l'app : pour l'afficher (`inline`) ou le télécharger. */
export async function sendDocument(res: ServerResponse, id: string, download: boolean): Promise<void> {
  const doc = await current(id);
  await stream(res, doc.path, doc.mime, doc.name, download);
}

/** Le texte tiré du document (pour l'aperçu des formats que l'app n'affiche pas). */
export async function sendDocumentText(res: ServerResponse, id: string): Promise<void> {
  const doc = await current(id);
  if (!doc.textPath) throw new DocumentError(404, "Ce document n'a pas de texte.");
  await stream(res, doc.textPath, "text/plain; charset=utf-8", `${doc.name}.txt`, false);
}

async function stream(res: ServerResponse, path: string, mime: string, name: string, download: boolean): Promise<void> {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new DocumentError(404, "Ce document n'est plus sur le serveur.");
  res.writeHead(200, {
    "Content-Type": mime,
    "Content-Length": String(info.size),
    "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(name)}`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  // `pipeline` ferme le fichier quand l'app part en route (un aperçu fermé) : sinon il restait ouvert, et la requête
  // en suspens.
  await pipeline(createReadStream(path), res).catch(() => res.destroy());
}

// ---------------------------------------------------------------- Aides

export function validId(id: string): boolean {
  return /^[0-9a-f]{16}$/.test(id);
}

async function current(id: string): Promise<DocumentData> {
  if (!validId(id)) throw new DocumentError(404, "Ce document n'existe pas.");
  const found = await record("document", id);
  if (!found?.data) throw new DocumentError(404, "Ce document n'existe pas.");
  return found.data as DocumentData;
}

/** La place prise compte aussi celle que retiennent les envois en cours. */
async function checkQuota(extra: number): Promise<void> {
  if (extra <= 0) return;
  let free = QUOTA - (await documentsUsed());
  for (const upload of pending.values()) free -= upload.reserved;
  if (extra <= free) return;
  throw new DocumentError(
    507,
    free <= 0
      ? `L'espace des documents est plein (${bytes(QUOTA)}). Supprime des documents pour en ajouter.`
      : `Ce fichier ne tient pas : il reste ${bytes(free)} sur les ${bytes(QUOTA)} des documents. Supprime des documents pour faire de la place.`,
  );
}

/** « 5 Go », « 1,2 Go », « 350 Mo », « 12 Ko ». */
function bytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Go`;
  return n >= 1024 ** 2 ? `${Math.round(n / 1024 ** 2)} Mo` : `${Math.max(1, Math.round(n / 1024))} Ko`;
}

function newId(): string {
  return randomBytes(8).toString("hex");
}

function decode(upload: Upload): Buffer {
  const file = Buffer.from(upload.data, "base64");
  if (file.length === 0) throw new DocumentError(400, "Ce fichier est vide.");
  if (file.length > MAX_FILE_BYTES) throw new DocumentError(413, `« ${upload.name} » dépasse 25 Mo.`);
  return file;
}

const MAX_NAME_BYTES = 200;

/**
 * Un nom de fichier sûr : sans dossier, sans caractère de contrôle, pas caché, 150 caractères et 200 octets au plus
 * (extension gardée). Linux limite un nom à 255 octets, et l'écriture ajoute « .xxxxxxxx.part » : 150 caractères chinois
 * (450 octets) faisaient échouer chaque envoi. La coupe tombe entre deux caractères, jamais au milieu d'un emoji.
 */
export function cleanName(raw: string, fallback = "Document"): string {
  let name = raw.replace(/[\u0000-\u001f\u007f/\\]/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+/, "").trim();
  if (name.length > 150 || Buffer.byteLength(name) > MAX_NAME_BYTES) {
    const ext = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? "";
    let stem = "";
    let bytes = 0;
    for (const ch of name.slice(0, name.length - ext.length)) {
      const size = Buffer.byteLength(ch);
      if (stem.length + ch.length > 150 - ext.length || bytes + size > MAX_NAME_BYTES - ext.length) break;
      stem += ch;
      bytes += size;
    }
    name = stem.trim() + ext;
  }
  return name || fallback;
}

/**
 * Range le fichier dans le dossier du document (`put` l'écrit, ou y amène l'envoi par morceaux), écrit son texte, puis
 * retire l'ancienne version s'il y en a une.
 */
async function store(id: string, upload: UploadInfo, size: number, put: (path: string) => Promise<void>, old?: DocumentData): Promise<Omit<DocumentData, "addedAt" | "updatedAt">> {
  const folder = join(DIR, id);
  const name = cleanName(upload.name);
  await mkdir(folder, { recursive: true, mode: 0o750 });
  await put(join(folder, name));
  const text = upload.text?.slice(0, MAX_TEXT_CHARS).trim() ?? "";
  const textPath = text ? join(folder, TEXT_FILE) : undefined;
  if (textPath) await atomicWrite(textPath, Buffer.from(text, "utf8"));
  if (old) {
    if (old.path !== join(folder, name)) await rm(old.path, { force: true });
    if (old.textPath && !textPath) await rm(old.textPath, { force: true });
  }
  const preview = upload.preview?.startsWith("data:image/") && upload.preview.length <= MAX_PREVIEW_CHARS ? upload.preview : undefined;
  return {
    name,
    mime: /^[\w.+-]+\/[\w.+-]+$/.test(upload.mime) ? upload.mime : "application/octet-stream",
    size,
    path: join(folder, name),
    ...(textPath ? { textPath } : {}),
    textChars: text.length,
    ...(preview ? { preview } : {}),
  };
}

/** Un envoi interrompu ne laisse jamais un fichier à moitié écrit. */
async function atomicWrite(path: string, data: Buffer): Promise<void> {
  const part = `${path}.${randomBytes(4).toString("hex")}.part`;
  try {
    await writeFile(part, data, { mode: 0o640 });
    await rename(part, path);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
}

async function save(id: string, data: DocumentData | null): Promise<void> {
  const change: Change = { kind: "document", id, parent: null, data, at: Date.now() };
  const rev = await deps.serialize(() => force(DEVICE, [change]));
  deps.broadcast(rev);
}

// ---------------------------------------------------------------- Le serveur MCP orion-documents, pour Hermes

/** Ce que l'agent lit d'un coup : la suite se demande avec `offset`. */
const READ_CHARS = 60_000;

const READ_TOOL = {
  name: "document_text",
  title: "Lire un document de l'utilisateur",
  description:
    "Le texte d'un document que l'utilisateur a confié à Orion (CV, justificatif, facture, contrat…), par son identifiant (celui de la liste de ses documents). " +
    `Au plus ${READ_CHARS} caractères à la fois : pour la suite, redemande avec offset. Sans texte (image, document scanné) : regarde-le avec vision_analyze et son chemin.`,
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "L'identifiant du document (doc_…)." },
      offset: { type: "integer", minimum: 0, description: "Où reprendre la lecture, en caractères (0 par défaut)." },
    },
    required: ["id"],
  },
};

/** Le texte d'un document, à partir de `offset`, pour l'agent. */
async function readText(id: unknown, offset: unknown): Promise<ToolResult> {
  if (typeof id !== "string") return toolText("Il faut l'identifiant du document (le paramètre « id »).", true);
  const from = typeof offset === "number" && Number.isInteger(offset) && offset > 0 ? offset : 0;
  let doc: DocumentData;
  try {
    doc = await current(id);
  } catch (e) {
    return toolText((e as Error).message, true);
  }
  const all = doc.textPath ? await readFile(doc.textPath, "utf8").catch(() => null) : null;
  if (!all) return toolText(`« ${doc.name} » n'a pas de texte (image ou document scanné) : regarde-le avec vision_analyze et son chemin, ${doc.path}.`);
  const part = all.slice(from, from + READ_CHARS);
  const rest = all.length - from - part.length;
  return toolText(`« ${doc.name} »${from ? `, à partir du caractère ${from}` : ""} :\n\n${part}${rest > 0 ? `\n\n[${rest} caractères encore : redemande avec offset ${from + part.length}.]` : ""}`);
}

/** Le serveur MCP orion-documents. */
const SERVER: McpServer = {
  name: "orion-documents",
  title: "Orion : les documents de l'utilisateur",
  tools: [READ_TOOL],
  call: (_name, args) => readText(args.id, args.offset),
};

/** `POST /mcp/documents` : pour Hermes seulement, avec la clé ORION_MCP_TOKEN (comme /mcp/mac et /mcp/apps). */
export function handleDocumentsMcp(req: IncomingMessage, res: ServerResponse, read: () => Promise<unknown>): Promise<void> {
  return serveMcp(SERVER, AVAILABLE, req, res, read);
}
