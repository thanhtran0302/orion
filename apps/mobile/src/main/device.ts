/**
 * Cet appareil, version iOS (remplace apps/desktop/src/main/device.ts) : iOS ne donne plus le nom que l'utilisateur a
 * choisi pour son iPhone. Le serveur le montre donc comme « iPhone de Camille », avec le prénom des Réglages d'Orion.
 */
import { bootInfo } from "../native";

export function thisDevice(owner: string): { name: string; platform: "mac" | "ios" | "web" } {
  const { device } = bootInfo();
  return { name: (owner ? `${device} de ${owner}` : device).slice(0, 60), platform: "ios" };
}
