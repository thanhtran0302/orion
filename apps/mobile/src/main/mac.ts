/**
 * Le terminal du Mac pour les agents, version iOS (remplace apps/desktop/src/main/mac.ts) : l'iPhone et l'iPad ne
 * lancent pas de commandes. Les Réglages ne montrent pas cette partie sur iOS.
 */
import type { MacAccess, MacChoice, MacState } from "@shared/types";

const state: MacState = { access: { enabled: false, level: "read", always: [] }, available: false, connected: false, pending: [], journal: [] };

export function startMac(_deps: unknown): void {}

export function macState(): MacState {
  return state;
}

export function setMacAccess(_patch: Partial<Pick<MacAccess, "enabled" | "level">>): MacState {
  return state;
}

export function forgetMacRule(_rule: string): MacState {
  return state;
}

export function answerMac(_id: string, _choice: MacChoice): void {}
