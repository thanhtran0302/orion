/**
 * Où va un fichier qu'un agent donne ou un document, version iOS (remplace apps/desktop/src/main/downloads.ts) : dans la
 * feuille de partage d'iOS, d'où on l'enregistre dans Fichiers, l'ouvre dans une autre app ou l'envoie.
 */
import { Buffer } from "buffer";
import type { ServiceRequest } from "../../../desktop/src/main/sync";
import { OrionNative } from "../native";

export async function saveDownload(name: string, data: Uint8Array): Promise<string | null> {
  await OrionNative.share({ name, data: Buffer.from(data).toString("base64"), base64: true });
  return null;
}

/** Un document du service : iOS le télécharge lui-même dans un fichier (il peut peser des Go), puis la feuille de partage. */
export async function saveFromService(name: string, { url, headers }: ServiceRequest): Promise<string | null> {
  await OrionNative.download({ url, headers, name });
  return null;
}
