/**
 * Le navigateur du Mac pour les agents, version iOS (remplace apps/desktop/src/main/browserControl.ts) : l'iPhone et
 * l'iPad ne pilotent pas de navigateur, et une réponse lancée d'ici navigue sur le serveur. Les Réglages ne montrent pas
 * cette partie sur iOS.
 */
import type { Agent, BrowserAccess, BrowserState, ChatMessage, Conversation } from "@shared/types";

const state: BrowserState = {
  access: { enabled: false, consented: false },
  available: false,
  connected: false,
  status: "missing",
  authorized: false,
  authorizing: false,
  userControl: false,
  journal: [],
};

export function startBrowserControl(_deps: unknown): void {}

export function browserState(): BrowserState {
  return state;
}

export async function setBrowserAccess(_patch: Pick<BrowserAccess, "enabled">): Promise<BrowserState> {
  return state;
}

export async function openBrowserSetting(): Promise<{ opened: boolean }> {
  return { opened: false };
}

export async function authorizeBrowser(): Promise<BrowserState> {
  return state;
}

export async function closeBrowserWindow(): Promise<BrowserState> {
  return state;
}

export function controlBrowser(_action: "take" | "release"): BrowserState {
  return state;
}

export function browserFor(_agent: Agent | undefined): { name: string } | "unreachable" | undefined {
  return undefined;
}

export async function bindRun(_conversation: Conversation, _reply: ChatMessage, _sessionId: string, _agentName: string): Promise<boolean> {
  return false;
}
