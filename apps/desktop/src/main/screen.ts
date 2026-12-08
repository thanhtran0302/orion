/**
 * L'écran des agents : l'ordinateur sur lequel ils naviguent, que tu regardes et dont tu peux prendre la main.
 *
 * Le service du serveur (apps/sync/src/screen.ts) allume l'écran, donne les tickets et gère la main ; l'interface
 * affiche le flux avec noVNC (ScreenPanel). La clé du serveur reste ici : l'interface ne reçoit qu'un ticket à usage
 * unique, valable 30 s, dans l'adresse du flux.
 */
import type { ScreenState, ScreenWatch } from "../shared/types";
import { callService, screenOnServer, serviceUrl } from "./sync";

export function screenAvailable(): boolean {
  return screenOnServer();
}

export function screenState(viewer?: string): Promise<ScreenState> {
  return callService<ScreenState>(viewer ? `/screen?viewer=${encodeURIComponent(viewer)}` : "/screen");
}

export async function watchScreen(viewer?: string): Promise<ScreenWatch> {
  const base = serviceUrl();
  if (!base) throw new Error("Serveur non configuré.");
  const watched = await callService<{ ticket: string; path: string; viewer: string; state: ScreenState }>("/screen/watch", { viewer });
  const stream = new URL(base + watched.path);
  stream.protocol = stream.protocol === "http:" ? "ws:" : "wss:";
  stream.searchParams.set("display_ticket", watched.ticket);
  return { url: stream.toString(), viewer: watched.viewer, state: watched.state };
}

export function takeScreen(viewer: string): Promise<ScreenState> {
  return callService<ScreenState>("/screen/take", { viewer });
}

export function releaseScreen(viewer: string): Promise<ScreenState> {
  return callService<ScreenState>("/screen/release", { viewer });
}
