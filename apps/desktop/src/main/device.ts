/**
 * Cet appareil, tel que ton serveur le montre dans Réglages, « Appareils » : son nom et sa plateforme.
 * Sur iOS, remplacé par apps/mobile/src/main/device.ts.
 */
import { execFileSync } from "node:child_process";

/** Le nom du Mac dans Réglages Système (« MacBook Pro de Camille ») ; sinon « Mac de <prénom> ». */
export function thisDevice(owner: string): { name: string; platform: "mac" | "ios" | "web" } {
  let name = "";
  try {
    name = execFileSync("scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 2000 }).trim();
  } catch {
    /* pas de nom : on en fait un */
  }
  return { name: (name || (owner ? `Mac de ${owner}` : "Mac")).slice(0, 60), platform: "mac" };
}
