/**
 * `node:fs/promises` : l'export de la consommation (usage.ts) écrit le CSV à l'adresse rendue par `dialog.showSaveDialog`.
 * Sur iOS, cette adresse est virtuelle (`EXPORT_DIR`) : le fichier part dans la feuille de partage (Enregistrer dans
 * Fichiers, AirDrop, Mail…).
 */
import { OrionNative } from "../native";
import { basename } from "./path";

export const EXPORT_DIR = "/export";

export async function writeFile(path: string, data: string | Uint8Array, _options?: unknown): Promise<void> {
  if (!path.startsWith(EXPORT_DIR + "/")) throw Object.assign(new Error(`EACCES: permission denied, '${path}'`), { code: "EACCES" });
  const text = typeof data === "string" ? data : new TextDecoder().decode(data);
  await OrionNative.share({ name: basename(path), data: text });
}
