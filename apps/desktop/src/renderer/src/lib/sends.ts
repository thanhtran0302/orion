import { useSyncExternalStore } from "react";
import type { HeldSend, SendRule } from "@shared/types";

/**
 * Le feu vert intelligent (ticket 42) : les envois partis ou refusés sans fenêtre, pour leur ligne sous la réponse
 * (main/sends.ts, `lineSends`), et les règles des envois (main/sendRules.ts). Un seul abonnement pour toute la
 * conversation : chaque réponse ne lit que les siens.
 */
let lines: HeldSend[] = [];
let linesHeard = false;
const lineListeners = new Set<() => void>();

function refreshLines(): void {
  void window.orion.sends.lines().then((list) => {
    linesHeard = true;
    lines = list;
    for (const listener of lineListeners) listener();
  }, () => {});
}

function subscribeLines(listener: () => void): () => void {
  if (lineListeners.size === 0 && !linesHeard) {
    // Chaque fiche `send` qui change prévient (orion:sends) : on relit les lignes.
    window.orion.onSends(() => refreshLines());
    refreshLines();
  }
  lineListeners.add(listener);
  return () => lineListeners.delete(listener);
}

export function useSendLines(): HeldSend[] {
  return useSyncExternalStore(subscribeLines, () => lines);
}

let rules: { list: SendRule[]; available: boolean } = { list: [], available: false };
let rulesHeard = false;
const ruleListeners = new Set<() => void>();

function refreshRules(): void {
  void Promise.all([window.orion.sendRules.list(), window.orion.sendRules.available()]).then(([list, available]) => {
    rulesHeard = true;
    rules = { list, available };
    for (const listener of ruleListeners) listener();
  }, () => {});
}

function subscribeRules(listener: () => void): () => void {
  if (ruleListeners.size === 0 && !rulesHeard) {
    window.orion.onSendRules(() => refreshRules());
    // Le service peut l'annoncer plus tard (joint, mis à jour) : on relit à chaque synchro.
    window.orion.onSync(() => refreshRules());
    refreshRules();
  }
  ruleListeners.add(listener);
  return () => ruleListeners.delete(listener);
}

/** Les règles des envois, et si le serveur sait laisser partir sans demander (fonction « sends-review »). */
export function useSendRules(): { list: SendRule[]; available: boolean } {
  return useSyncExternalStore(subscribeRules, () => rules);
}
