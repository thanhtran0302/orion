/**
 * Les données de l'iPhone pour les agents, côté système (remplace apps/desktop/src/main/deviceNative.ts, même
 * interface) : tout passe par le plugin natif (OrionNative.swift et DeviceData.swift, le même code que sur le Mac).
 *
 * - Position, contacts, agenda, rappels, photos : iOS demande l'accès la première fois, avec les phrases d'Info.plist.
 * - Fichiers : iOS ne laisse lire que les dossiers que l'utilisateur choisit dans Fichiers (iCloud Drive, Sur mon
 *   iPhone…). Orion en garde un signet, qui reste valable après un redémarrage.
 * - Notes : iOS ne les ouvre à aucune app ; elles se lisent depuis le Mac.
 */
import type { DeviceFolder, DeviceKind, DevicePermission } from "@shared/types";
import type { FileEntry } from "../../../desktop/src/main/deviceText";
import { bootInfo, OrionNative } from "../native";

export type Folder = DeviceFolder & { bookmark?: string };

const KINDS: DeviceKind[] = ["location", "contacts", "calendar", "reminders", "photos", "files"];

export function deviceModel(): "mac" | "iphone" | "ipad" {
  return bootInfo().device === "iPad" ? "ipad" : "iphone";
}

export function deviceKinds(): DeviceKind[] {
  return KINDS;
}

export const systemName = "iOS";

export async function permission(kind: DeviceKind): Promise<DevicePermission> {
  if (kind === "files") return "granted";
  if (!KINDS.includes(kind)) return "unsupported";
  return (await OrionNative.accessStatus({ kind })).permission;
}

export async function request(kind: DeviceKind): Promise<DevicePermission> {
  if (kind === "files") return "granted";
  if (!KINDS.includes(kind)) return "unsupported";
  return (await OrionNative.accessRequest({ kind })).permission;
}

export async function query(kind: DeviceKind, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    return (await OrionNative.accessQuery({ kind, args })).result;
  } catch (e) {
    const message = (e as Error).message;
    throw new Error(message === "not_allowed" ? "iOS ne permet pas à Orion de lire cette donnée." : message);
  }
}

/** Ajoute, modifie ou supprime (agenda, rappels, contacts), après l'accord de l'utilisateur ; une erreur porte sa phrase. */
export async function change(kind: DeviceKind, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    return (await OrionNative.accessChange({ kind, args })).result;
  } catch (e) {
    const message = (e as Error).message;
    throw new Error(message === "not_allowed" ? "iOS ne permet pas à Orion de changer cette donnée." : message);
  }
}

/** Les réglages d'Orion dans l'app Réglages : chaque autorisation s'y change. */
export async function openSettings(_kind: DeviceKind): Promise<void> {
  await OrionNative.openSettings({});
}

// ---------------------------------------------------------------- Fichiers

export function defaultFolders(): Folder[] {
  return [];
}

export async function pickFolder(): Promise<Folder | null> {
  const picked = await OrionNative.pickFolder();
  if (!picked.bookmark || !picked.name) return null;
  return { id: crypto.randomUUID(), name: picked.name, bookmark: picked.bookmark };
}

export async function touchFolder(folder: Folder): Promise<boolean> {
  return (await OrionNative.folderInfo({ bookmark: folder.bookmark!, path: "" }).catch(() => null)) !== null;
}

/** Les chemins absolus ne veulent rien dire sur iOS : seulement « Dossier/chemin ». */
export function locate(_path: string, _folders: Folder[]): { folder: Folder; rel: string } | null {
  return null;
}

export async function fileInfo(folder: Folder, rel: string): Promise<{ dir: boolean; size: number; modified: number } | null> {
  const info = await OrionNative.folderInfo({ bookmark: folder.bookmark!, path: rel });
  return info.missing ? null : { dir: info.dir === true, size: info.size ?? 0, modified: info.modified ?? 0 };
}

export async function listFiles(folder: Folder, rel: string, limit: number): Promise<FileEntry[]> {
  return (await OrionNative.folderList({ bookmark: folder.bookmark!, path: rel, limit })).entries;
}

export async function searchFiles(folder: Folder, text: string, limit: number): Promise<FileEntry[]> {
  return (await OrionNative.folderSearch({ bookmark: folder.bookmark!, query: text, limit })).entries;
}

export async function readFile(folder: Folder, rel: string): Promise<Uint8Array> {
  const { data } = await OrionNative.folderRead({ bookmark: folder.bookmark!, path: rel });
  const bytes = atob(data);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes.charCodeAt(i);
  return out;
}
