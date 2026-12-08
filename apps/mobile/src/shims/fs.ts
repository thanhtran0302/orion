/**
 * `node:fs` synchrone, pour les fichiers de userData (settings.json, conversations.json…).
 *
 * Le processus principal du Mac lit et écrit ses fichiers de façon synchrone. Ici, tout est lu d'un coup au démarrage
 * (`initFiles`), gardé en mémoire, et chaque écriture part vers le disque juste après, dans l'ordre (plugin natif,
 * écriture atomique). Un fichier temporaire suivi d'un `renameSync` n'est écrit qu'une fois, sous son vrai nom.
 */
import { OrionNative } from "../native";

export const USER_DATA = "/userData";

const files = new Map<string, string>();
/** Ce qui existe sur le disque, pour ne pas demander d'effacer un fichier qui n'y a jamais été. */
const onDisk = new Set<string>();
const dirty = new Set<string>();
let writing: Promise<void> = Promise.resolve();
let scheduled = false;

export function initFiles(initial: Record<string, string>): void {
  for (const [name, data] of Object.entries(initial)) {
    files.set(name, data);
    onDisk.add(name);
  }
}

/** Nom du fichier dans userData. Rien d'autre n'est lisible ni modifiable. */
function nameOf(path: unknown): string {
  const p = String(path);
  const name = p.startsWith(USER_DATA + "/") ? p.slice(USER_DATA.length + 1) : "";
  if (!name || name.includes("/") || name === "." || name === "..") throw Object.assign(new Error(`EACCES: permission denied, '${p}'`), { code: "EACCES" });
  return name;
}

function notFound(path: unknown): Error {
  return Object.assign(new Error(`ENOENT: no such file or directory, open '${String(path)}'`), { code: "ENOENT" });
}

function touch(name: string): void {
  dirty.add(name);
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    writing = writing.then(persist);
  });
}

/** Écrit ce qui a changé. Un fichier réécrit pendant l'écriture repart au tour suivant, avec son dernier contenu. */
async function persist(): Promise<void> {
  const names = [...dirty];
  dirty.clear();
  for (const name of names) {
    const data = files.get(name);
    try {
      if (data !== undefined) {
        await OrionNative.writeFile({ name, data });
        onDisk.add(name);
      } else if (onDisk.has(name)) {
        await OrionNative.removeFile({ name });
        onDisk.delete(name);
      }
    } catch (e) {
      console.error(`Écriture de ${name} :`, (e as Error).message);
    }
  }
}

/** Attend que tout soit sur le disque (avant que l'app passe en arrière-plan). */
export function flushFiles(): Promise<void> {
  if (dirty.size > 0) writing = writing.then(persist);
  return writing;
}

export function readFileSync(path: unknown, options?: unknown): string | Uint8Array {
  const data = files.get(nameOf(path));
  if (data === undefined) throw notFound(path);
  const encoding = typeof options === "string" ? options : (options as { encoding?: string } | undefined)?.encoding;
  return encoding ? data : new TextEncoder().encode(data);
}

export function writeFileSync(path: unknown, data: string | Uint8Array, _options?: unknown): void {
  const name = nameOf(path);
  files.set(name, typeof data === "string" ? data : new TextDecoder().decode(data));
  touch(name);
}

export function renameSync(from: unknown, to: unknown): void {
  const source = nameOf(from);
  const target = nameOf(to);
  const data = files.get(source);
  if (data === undefined) throw notFound(from);
  files.delete(source);
  files.set(target, data);
  touch(source);
  touch(target);
}

export function existsSync(path: unknown): boolean {
  try {
    return files.has(nameOf(path));
  } catch {
    return false;
  }
}

export function unlinkSync(path: unknown): void {
  const name = nameOf(path);
  if (!files.delete(name)) throw notFound(path);
  touch(name);
}
