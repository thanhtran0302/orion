/**
 * Pièces jointes : ce que l'agent peut en recevoir.
 *
 * Hermes accepte des images (data URL) dans le message, mais pas de fichiers. Les images sont donc
 * réduites et envoyées telles quelles ; pour les documents, Orion extrait le texte (PDF avec pdfjs,
 * Word, RTF, ODT et HTML avec `textutil` de macOS, texte brut directement) et l'envoie dans le message.
 * Le serveur refuse les requêtes de plus de 10 Mo : on reste largement en dessous.
 *
 * Aucune taille n'est refusée : un fichier de plusieurs Go part dans les documents, morceau par morceau (documents.ts,
 * `readUpload`), sans jamais passer en entier par la mémoire. Orion ne lit pour l'agent que les fichiers raisonnables.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, open, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { nativeImage } from "electron";
import type { Attachment, AttachmentUpload } from "../shared/types";

/** Ce que l'agent reçoit en plus du texte du message. */
export type Payload = { images: string[]; documents: string[] };

/** Le texte tiré de chaque document, par identifiant de pièce jointe : il est gardé avec le fichier (documents.ts). */
export type Texts = Record<string, string>;

const MAX_FILES = 10;
/** Au-delà, Orion n'ouvre pas le fichier pour l'agent (texte, image) : il est seulement gardé dans les documents. */
const MAX_READ_BYTES = 100 * 1024 * 1024;
const MAX_IMAGE_SIDE = 1600;
const MAX_DOCUMENT_CHARS = 120_000;
/** Budget de toutes les images d'un message, en caractères base64 (le serveur coupe à 10 Mo par requête). */
const IMAGE_BUDGET = 6_000_000;

const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".xml", ".yaml", ".yml", ".log", ".ini", ".toml",
  ".js", ".ts", ".tsx", ".jsx", ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift", ".c", ".h", ".cpp", ".cs", ".php", ".sh", ".sql", ".css", ".vcf", ".ics",
]);
/** Formats que `textutil` (macOS) sait convertir en texte. */
const TEXTUTIL_EXTENSIONS = new Set([".doc", ".docx", ".rtf", ".rtfd", ".odt", ".html", ".htm", ".webarchive", ".wordml"]);

const run = promisify(execFile);

/** Prépare les pièces jointes d'un message : ce qu'on garde pour l'affichage, et ce qu'on envoie à l'agent. */
export async function prepareAttachments(uploads: AttachmentUpload[]): Promise<{ attachments: Attachment[]; payload: Payload; texts: Texts }> {
  if (uploads.length > MAX_FILES) throw new Error(`${MAX_FILES} pièces jointes au plus par message.`);
  const attachments: Attachment[] = [];
  const payload: Payload = { images: [], documents: [] };
  const texts: Texts = {};
  let imageChars = 0;

  for (const upload of uploads) {
    const name = upload.name.replace(/[\r\n]/g, " ").slice(0, 200) || "fichier";
    const size = await sizeOf(upload, name);
    const attachment: Attachment = { id: randomUUID(), name, mime: upload.mime || "application/octet-stream", size };
    attachments.push(attachment);
    if (size > MAX_READ_BYTES) {
      payload.documents.push(`[L'utilisateur a joint « ${name} », un fichier trop lourd (${Math.round(size / 1024 ** 2)} Mo) pour qu'Orion en lise le contenu ici.]`);
      continue;
    }
    const data = Buffer.from(await readUpload(upload, 0, size));

    const image = upload.mime.startsWith("image/") ? nativeImage.createFromBuffer(data) : undefined;
    if (image && !image.isEmpty()) {
      const url = toDataUrl(image, MAX_IMAGE_SIDE, 82);
      attachment.preview = toDataUrl(image, 360, 72);
      if (imageChars + url.length > IMAGE_BUDGET) {
        payload.documents.push(`[Image « ${name} » non transmise : trop d'images dans ce message.]`);
        continue;
      }
      imageChars += url.length;
      payload.images.push(url);
      continue;
    }

    const text = await extractText(name, upload.mime, data).catch(() => null);
    if (text === null) {
      payload.documents.push(`[L'utilisateur a joint « ${name} », un fichier qu'Orion ne sait pas lire.]`);
    } else if (!text.trim()) {
      payload.documents.push(`[L'utilisateur a joint « ${name} », mais aucun texte n'a pu en être tiré (document scanné ?).]`);
    } else {
      texts[attachment.id] = text;
      const cut = text.length > MAX_DOCUMENT_CHARS ? `${text.slice(0, MAX_DOCUMENT_CHARS)}\n[… document tronqué]` : text;
      payload.documents.push(`[L'utilisateur a joint le document « ${name} ». Son contenu suit.]\n${cut.trim()}`);
    }
  }
  return { attachments, payload, texts };
}

/** Ce qu'un agent peut lire d'un fichier (les dossiers partagés, deviceAccess.ts) : son texte, ou l'image réduite. */
export type Readable = { text: string } | { image: { data: string; mime: string } };

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".gif", ".heic", ".heif", ".webp", ".tif", ".tiff", ".bmp"]);

/** Le contenu lisible d'un fichier, comme pour une pièce jointe ; null si Orion ne sait pas le lire. */
export async function readableContent(name: string, data: Uint8Array): Promise<Readable | null> {
  const ext = extname(name).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) {
    const image = nativeImage.createFromBuffer(Buffer.from(data));
    if (image.isEmpty()) return null;
    return { image: { data: toDataUrl(image, MAX_IMAGE_SIDE, 80).replace(/^data:image\/jpeg;base64,/, ""), mime: "image/jpeg" } };
  }
  const text = await extractText(name, "", Buffer.from(data)).catch(() => null);
  return text === null ? null : { text };
}

/** La taille d'un fichier joint, relue sur le disque : c'est elle qui part. */
async function sizeOf(upload: AttachmentUpload, name: string): Promise<number> {
  if (!upload.path) return upload.data?.length ?? 0;
  const info = await stat(upload.path).catch(() => null);
  if (!info) throw new Error(`« ${name} » n'est plus là où il était.`);
  if (info.isDirectory()) throw new Error(`« ${name} » est un dossier : joins les fichiers qu'il contient, ou compresse-le en .zip.`);
  return info.size;
}

/** Les octets [start, end) d'un fichier joint : lus dans le fichier au moment de partir, ou ceux d'une image collée. */
export async function readUpload(upload: AttachmentUpload, start: number, end: number): Promise<Uint8Array> {
  if (!upload.path) return (upload.data ?? new Uint8Array()).subarray(start, end);
  const file = await open(upload.path, "r");
  try {
    const bytes = Buffer.alloc(end - start);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, start);
    if (bytesRead < bytes.length) throw new Error(`« ${upload.name} » a changé pendant l'envoi. Recommence.`);
    return bytes;
  } finally {
    await file.close();
  }
}

/** Réduit l'image (bord long ≤ `side`) et l'encode en JPEG. */
function toDataUrl(image: Electron.NativeImage, side: number, quality: number): string {
  const { width, height } = image.getSize();
  const scale = Math.min(1, side / Math.max(width, height));
  const resized = scale < 1 ? image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: "best" }) : image;
  return `data:image/jpeg;base64,${resized.toJPEG(quality).toString("base64")}`;
}

/** Texte d'un document, ou null si le format n'est pas pris en charge. */
async function extractText(name: string, mime: string, data: Buffer): Promise<string | null> {
  const ext = extname(name).toLowerCase();
  if (mime === "application/pdf" || ext === ".pdf") return pdfText(data);
  if (TEXTUTIL_EXTENSIONS.has(ext) && process.platform === "darwin") return textutil(ext, data);
  if (mime.startsWith("text/") || mime === "application/json" || mime === "application/xml" || TEXT_EXTENSIONS.has(ext)) {
    return new TextDecoder("utf-8").decode(data);
  }
  return null;
}

async function pdfText(data: Buffer): Promise<string> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(data), disableFontFace: true, useSystemFonts: false });
  const pdf = await task.promise;
  try {
    const pages: string[] = [];
    let length = 0;
    for (let i = 1; i <= pdf.numPages && length < MAX_DOCUMENT_CHARS; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = content.items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "")).join("");
      pages.push(`--- Page ${i} ---\n${text.trim()}`);
      length += text.length;
    }
    return pages.join("\n\n");
  } finally {
    await task.destroy();
  }
}

/** Conversion par `textutil` (fourni avec macOS) : Word, RTF, ODT, HTML. */
async function textutil(ext: string, data: Buffer): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orion-"));
  try {
    const path = join(dir, `document${ext}`);
    await writeFile(path, data, { mode: 0o600 });
    const { stdout } = await run("/usr/bin/textutil", ["-convert", "txt", "-stdout", path], { maxBuffer: 32 * 1024 * 1024 });
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
