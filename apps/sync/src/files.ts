/**
 * Les fichiers que les agents donnent à l'utilisateur (un PDF, un tableur, une présentation…) : ils sont sur
 * l'ordinateur de l'agent, et l'app les télécharge par ici, sans jamais montrer où ils sont.
 *
 * Le service les lit par le tableau de bord de Hermes (`hermes serve`, `GET /api/fs/download`), avec son jeton
 * (HERMES_SERVE_TOKEN, comme l'écran) : c'est lui qui a le droit de lire les fichiers de l'agent, et qui refuse ses
 * fichiers sensibles (clés, .env, .ssh). Le service ne laisse passer en plus que les documents, les images et les
 * archives : jamais un fichier du système, ni un fichier sans extension.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dashboardAvailable, download } from "./hermes/dashboard.ts";

const MAX_BYTES = 200 * 1024 * 1024;

/** Ce qu'un agent peut donner : documents, tableurs, présentations, images, sons, vidéos, archives. */
const KINDS = new Set(
  (
    "pdf doc docx odt rtf txt md csv tsv xls xlsx ods ppt pptx odp key pages numbers epub html htm json xml " +
    "png jpg jpeg gif webp heic svg mp3 m4a wav mp4 mov webm zip"
  ).split(" "),
);

export class FileError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Le serveur sait servir les fichiers des agents (HERMES_SERVE_URL et HERMES_SERVE_TOKEN configurés). */
export function filesAvailable(): boolean {
  return dashboardAvailable();
}

/** Le nom d'un fichier qu'on peut donner, ou une erreur (chemin relatif, extension refusée). */
export function shareableName(path: string): string {
  const name = path.split("/").pop() ?? "";
  const extension = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase();
  if (!path.startsWith("/") || path.includes("\0") || !extension || !KINDS.has(extension)) {
    throw new FileError(403, "Ce fichier ne peut pas être téléchargé.");
  }
  return name;
}

/** Envoie le fichier à l'app (`profile` : le profil dédié de l'agent qui l'a fait, s'il en a un). */
export async function sendFile(_req: IncomingMessage, res: ServerResponse, path: string, profile?: string): Promise<void> {
  if (!filesAvailable()) throw new FileError(404, "Le téléchargement des fichiers n'est pas installé sur ce serveur.");
  const name = shareableName(path);
  let upstream: Response;
  // L'app part (fichier fermé, réseau coupé) : la lecture chez Hermes s'arrête aussi.
  const gone = new AbortController();
  res.once("close", () => gone.abort());
  try {
    upstream = await download(path, profile, gone.signal);
  } catch {
    throw new FileError(503, "Le fichier est momentanément indisponible.");
  }
  if (upstream.status === 404) throw new FileError(404, "Ce fichier n'existe plus.");
  if (!upstream.ok || !upstream.body) throw new FileError(upstream.status === 403 ? 403 : 502, "Ce fichier ne peut pas être téléchargé.");
  const size = Number(upstream.headers.get("content-length") ?? 0);
  if (size > MAX_BYTES) throw new FileError(413, "Ce fichier est trop gros pour être téléchargé.");
  res.writeHead(200, {
    "Content-Type": upstream.headers.get("content-type") ?? "application/octet-stream",
    ...(size ? { "Content-Length": String(size) } : {}),
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    "Cache-Control": "no-store",
  });
  // Une coupure en route (l'app partie, Hermes redémarré) se termine ici : sans ça, l'erreur du flux arrêtait le service.
  await pipeline(Readable.fromWeb(upstream.body as never), res).catch(() => res.destroy());
}
