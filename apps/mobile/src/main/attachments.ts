/**
 * Pièces jointes, version iOS (remplace apps/desktop/src/main/attachments.ts, même interface et mêmes limites).
 *
 * Sur le Mac, les images passent par nativeImage et les documents Word, RTF, ODT et HTML par `textutil`. Ici :
 * - images : décodées et réduites par la webview (canvas), puis encodées en JPEG ;
 * - PDF : pdfjs, comme sur le Mac ;
 * - Word (.docx, .wordml) et ODT : le texte est lu dans leur XML ; HTML : par le DOM ; RTF : NSAttributedString (natif).
 *   Le vieux format Word (.doc) et les .webarchive ne sont pas lus sur iOS.
 * Aucune taille n'est refusée : le fichier (`blob`) part dans les documents morceau par morceau (`readUpload`).
 */
import { unzipSync } from "fflate";
import { Buffer } from "buffer";
import pdfWorker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { Attachment, AttachmentUpload } from "@shared/types";
import { OrionNative } from "../native";

/** Ce que l'agent reçoit en plus du texte du message. */
export type Payload = { images: string[]; documents: string[] };

/** Le texte tiré de chaque document, par identifiant de pièce jointe : il est gardé avec le fichier (documents.ts). */
export type Texts = Record<string, string>;

const MAX_FILES = 10;
/** Au-delà, Orion n'ouvre pas le fichier pour l'agent : la webview d'iOS a peu de mémoire. Il est gardé dans les documents. */
const MAX_READ_BYTES = 50 * 1024 * 1024;
const MAX_IMAGE_SIDE = 1600;
const MAX_DOCUMENT_CHARS = 120_000;
/** Budget de toutes les images d'un message, en caractères base64 (le serveur coupe à 10 Mo par requête). */
const IMAGE_BUDGET = 6_000_000;

const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".xml", ".yaml", ".yml", ".log", ".ini", ".toml",
  ".js", ".ts", ".tsx", ".jsx", ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift", ".c", ".h", ".cpp", ".cs", ".php", ".sh", ".sql", ".css", ".vcf", ".ics",
]);

/** Prépare les pièces jointes d'un message : ce qu'on garde pour l'affichage, et ce qu'on envoie à l'agent. */
export async function prepareAttachments(uploads: AttachmentUpload[]): Promise<{ attachments: Attachment[]; payload: Payload; texts: Texts }> {
  if (uploads.length > MAX_FILES) throw new Error(`${MAX_FILES} pièces jointes au plus par message.`);
  const attachments: Attachment[] = [];
  const payload: Payload = { images: [], documents: [] };
  const texts: Texts = {};
  let imageChars = 0;

  for (const upload of uploads) {
    const name = upload.name.replace(/[\r\n]/g, " ").slice(0, 200) || "fichier";
    const size = upload.blob?.size ?? upload.data?.length ?? 0;
    const attachment: Attachment = { id: crypto.randomUUID(), name, mime: upload.mime || "application/octet-stream", size };
    attachments.push(attachment);
    if (size > MAX_READ_BYTES) {
      payload.documents.push(`[L'utilisateur a joint « ${name} », un fichier trop lourd (${Math.round(size / 1024 ** 2)} Mo) pour qu'Orion en lise le contenu ici.]`);
      continue;
    }
    const data = await readUpload(upload, 0, size);

    const image = upload.mime.startsWith("image/") ? await decodeImage(data, upload.mime) : undefined;
    if (image) {
      const url = toDataUrl(image, MAX_IMAGE_SIDE, 82);
      attachment.preview = toDataUrl(image, 360, 72);
      image.close();
      if (imageChars + url.length > IMAGE_BUDGET) {
        payload.documents.push(`[Image « ${name} » non transmise : trop d'images dans ce message.]`);
        continue;
      }
      imageChars += url.length;
      payload.images.push(url);
      continue;
    }

    const text = await extractText(name, upload.mime, data).catch((e: Error) => {
      console.warn(`Lecture de « ${name} » :`, e?.message ?? e);
      return null;
    });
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
  const ext = extension(name);
  if (IMAGE_EXTENSIONS.has(ext)) {
    const image = await decodeImage(data, ext === ".png" ? "image/png" : "image/jpeg");
    if (!image) return null;
    const url = toDataUrl(image, MAX_IMAGE_SIDE, 80);
    image.close();
    return { image: { data: url.replace(/^data:image\/jpeg;base64,/, ""), mime: "image/jpeg" } };
  }
  const text = await extractText(name, "", data).catch(() => null);
  return text === null ? null : { text };
}

/** Les octets [start, end) d'un fichier joint, lus dans le fichier au moment de partir. */
export async function readUpload(upload: AttachmentUpload, start: number, end: number): Promise<Uint8Array> {
  if (upload.blob) return new Uint8Array(await upload.blob.slice(start, end).arrayBuffer());
  return (upload.data ?? new Uint8Array()).subarray(start, end);
}

/** L'image décodée, ou undefined si la webview ne sait pas la lire (elle passe alors pour un document). */
async function decodeImage(data: Uint8Array, mime: string): Promise<ImageBitmap | undefined> {
  try {
    const bitmap = await createImageBitmap(new Blob([data as BlobPart], { type: mime }));
    return bitmap.width > 0 && bitmap.height > 0 ? bitmap : undefined;
  } catch {
    return undefined;
  }
}

/** Réduit l'image (bord long ≤ `side`) et l'encode en JPEG, sur fond blanc (le JPEG n'a pas de transparence). */
function toDataUrl(image: ImageBitmap, side: number, quality: number): string {
  const scale = Math.min(1, side / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality / 100);
}

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/** Texte d'un document, ou null si le format n'est pas pris en charge. */
async function extractText(name: string, mime: string, data: Uint8Array): Promise<string | null> {
  const ext = extension(name);
  if (mime === "application/pdf" || ext === ".pdf") return pdfText(data);
  if (ext === ".docx") return wordText(zipEntry(data, "word/document.xml"));
  if (ext === ".wordml") return wordText(new TextDecoder().decode(data));
  if (ext === ".odt") return odtText(zipEntry(data, "content.xml"));
  if (ext === ".rtf") return (await OrionNative.extractText({ data: Buffer.from(data).toString("base64"), type: "rtf" })).text;
  if (ext === ".html" || ext === ".htm" || mime === "text/html") return htmlText(new TextDecoder().decode(data));
  if (mime.startsWith("text/") || mime === "application/json" || mime === "application/xml" || TEXT_EXTENSIONS.has(ext)) {
    return new TextDecoder("utf-8").decode(data);
  }
  return null;
}

async function pdfText(data: Uint8Array): Promise<string> {
  const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  GlobalWorkerOptions.workerSrc = pdfWorker;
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

/** Un fichier d'une archive ZIP (.docx, .odt), en texte. */
function zipEntry(data: Uint8Array, path: string): string {
  const entry = unzipSync(data, { filter: (file) => file.name === path })[path];
  if (!entry) throw new Error(`${path} absent du document.`);
  return new TextDecoder().decode(entry);
}

function xml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("XML illisible.");
  return doc;
}

/** Word : un paragraphe par ligne ; tabulations et retours à la ligne gardés. */
function wordText(source: string): string {
  const lines: string[] = [];
  for (const p of Array.from(xml(source).getElementsByTagNameNS("*", "p"))) {
    if (p.localName !== "p") continue;
    let line = "";
    const walk = (node: Element) => {
      for (const child of Array.from(node.children)) {
        if (child.localName === "t") line += child.textContent ?? "";
        else if (child.localName === "tab") line += "\t";
        else if (child.localName === "br" || child.localName === "cr") line += "\n";
        else if (child.localName !== "p") walk(child);
      }
    };
    walk(p);
    lines.push(line);
  }
  return lines.join("\n");
}

/** OpenDocument : titres et paragraphes, un par ligne. */
function odtText(source: string): string {
  const lines: string[] = [];
  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      if (child.localName === "p" || child.localName === "h") lines.push(odtLine(child));
      else walk(child);
    }
  };
  walk(xml(source).documentElement);
  return lines.join("\n");
}

function odtLine(node: Element): string {
  let line = "";
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) line += child.textContent ?? "";
    else if (child instanceof Element) {
      if (child.localName === "s") line += " ".repeat(Number(child.getAttribute("text:c") ?? 1) || 1);
      else if (child.localName === "tab") line += "\t";
      else if (child.localName === "line-break") line += "\n";
      else line += odtLine(child);
    }
  }
  return line;
}

const BLOCKS = new Set(["P", "DIV", "LI", "TR", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "PRE", "SECTION", "ARTICLE", "TABLE", "UL", "OL"]);

/** HTML : le texte visible, sans scripts ni styles, avec un retour à la ligne après chaque bloc. */
function htmlText(source: string): string {
  const doc = new DOMParser().parseFromString(source, "text/html");
  for (const el of Array.from(doc.querySelectorAll("script, style, noscript, template"))) el.remove();
  let text = "";
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) text += (child.textContent ?? "").replace(/\s+/g, " ");
      else if (child instanceof Element) {
        if (child.tagName === "BR") text += "\n";
        walk(child);
        if (BLOCKS.has(child.tagName)) text += "\n";
        else if (child.tagName === "TD" || child.tagName === "TH") text += "\t";
      }
    }
  };
  walk(doc.body ?? doc.documentElement);
  return text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
}
