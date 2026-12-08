/**
 * Où va un fichier qu'un agent donne (files.ts) ou un document (documents.ts) : sur le Mac, dans Téléchargements,
 * montré dans le Finder. Sur iOS, ce module est remplacé (apps/mobile/src/main/downloads.ts) : la feuille de partage.
 */
import { app, shell } from "electron";
import { existsSync } from "node:fs";
import { open, rm, writeFile, type FileHandle } from "node:fs/promises";
import { extname, basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import type { ServiceRequest } from "./sync";

/** Enregistre le fichier sans écraser un fichier du même nom (« Rapport 2.pdf »). Renvoie le nom donné. */
export async function saveDownload(name: string, data: Uint8Array): Promise<string | null> {
  for (let tries = 0; ; tries++) {
    const file = freeName(name);
    try {
      await writeFile(file, data, { flag: "wx" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST" && tries < 20) continue;
      throw e;
    }
    shell.showItemInFolder(file);
    return basename(file);
  }
}

/** Un fichier du service, écrit au fil de l'eau sans passer en entier par la mémoire : un document peut peser des Go. */
export async function saveFromService(name: string, { url, headers }: ServiceRequest): Promise<string | null> {
  const res = await fetch(url, { headers }).catch(() => {
    throw new Error("Le serveur ne répond pas. Réessaie dans un instant.");
  });
  if (!res.ok || !res.body) {
    const message = ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message;
    throw new Error(message ?? `Le serveur a répondu ${res.status}.`);
  }
  // Le fichier est créé avant d'écrire (« wx » : jamais par-dessus un autre). Deux téléchargements du même nom en même
  // temps : le second prend « Facture 2.pdf », au lieu d'échouer et d'effacer le fichier du premier.
  let file = freeName(name);
  let handle: FileHandle | undefined;
  for (let tries = 0; !handle; tries++) {
    try {
      handle = await open(file, "wx");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || tries >= 20) throw new Error("Impossible d'écrire dans Téléchargements.");
      file = freeName(name);
    }
  }
  try {
    await pipeline(Readable.fromWeb(res.body as ReadableStream<Uint8Array>), handle.createWriteStream());
  } catch {
    await handle.close().catch(() => {});
    await rm(file, { force: true });
    throw new Error("Le téléchargement s'est arrêté en route. Réessaie.");
  }
  shell.showItemInFolder(file);
  return basename(file);
}

function freeName(name: string): string {
  const dir = app.getPath("downloads");
  const ext = extname(name);
  const stem = basename(name, ext) || "Fichier";
  let file = join(dir, `${stem}${ext}`);
  for (let n = 2; existsSync(file); n++) file = join(dir, `${stem} ${n}${ext}`);
  return file;
}
