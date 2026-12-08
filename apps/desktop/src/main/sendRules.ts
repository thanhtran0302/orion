/**
 * Les règles des envois (ticket 42 ; apps/sync/src/review.ts) : « Toujours me demander » et « Laisser partir sans me
 * demander ». Seul l'appareil les écrit, d'un toucher de l'utilisateur (Réglages, la carte d'une règle proposée par un
 * agent, une fenêtre restée sans réponse) ; le serveur les lit, et ne les écrit jamais.
 *
 * Rangées dans userData/send-rules.json, une fiche `sendRule` par règle (retirée : `data: null`, gardée avec sa date).
 * La plus récente l'emporte. Elles ne partent au serveur que s'il annonce `sends-review` (sync.ts) : sinon elles restent
 * sur cet appareil, sans effet.
 *
 * Ni Electron ni Node au-delà de ce que l'app iOS sait faire (apps/mobile/src/shims) : le même code y tourne.
 */
import { app } from "electron";
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanRuleInput, MAX_ALLOW_RULES, sameRule } from "../shared/sendRules";
import type { SendRule } from "../shared/types";
import { listAgents } from "./agents";
import { changed } from "./changes";

type Data = Omit<SendRule, "id">;
type Stored = { data: Data | null; at: number };

const file = () => join(app.getPath("userData"), "send-rules.json");
let rules: Record<string, Stored> | null = null;
const listeners = new Set<(list: SendRule[]) => void>();
let device = () => "";

function load(): Record<string, Stored> {
  if (!rules) {
    try {
      rules = (JSON.parse(readFileSync(file(), "utf8")) as { rules?: Record<string, Stored> }).rules ?? {};
    } catch {
      rules = {}; // premier lancement
    }
  }
  return rules;
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify({ rules: load() }), { mode: 0o600 });
  renameSync(tmp, file());
  changed();
  const list = listRules();
  for (const listener of listeners) listener(list);
}

/** L'interface suit les règles (`orion:sendRules`) : une règle ajoutée ici, ou venue d'un autre appareil. */
export function onRules(listener: (list: SendRule[]) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** L'identifiant de cet appareil, noté sur les règles qu'il crée (`createdBy`). */
export function setRulesDevice(id: () => string): void {
  device = id;
}

export function listRules(): SendRule[] {
  return Object.entries(load()).flatMap(([id, r]) => (r.data ? [{ ...r.data, id }] : []));
}

/** Une règle ajoutée d'un toucher. La même, déjà là : elle est rendue telle quelle. */
export function addRule(raw: unknown): SendRule {
  const names = new Map(listAgents().map((a) => [a.id, a.name]));
  const input = cleanRuleInput(raw, (id) => names.get(id));
  const existing = listRules().find((r) => sameRule(r, input));
  if (existing) return existing;
  if (input.effect === "allow" && listRules().filter((r) => r.effect === "allow").length >= MAX_ALLOW_RULES) {
    throw new Error(`${MAX_ALLOW_RULES} règles au plus pour « Laisser partir sans me demander » : retires-en une d'abord.`);
  }
  const id = `sr_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const at = Date.now();
  const data: Data = { ...input, createdAt: at, ...(device() ? { createdBy: device() } : {}) };
  load()[id] = { data, at };
  save();
  return { ...data, id };
}

export function removeRule(id: string): void {
  const mine = load()[id];
  if (!mine?.data) return;
  load()[id] = { data: null, at: Date.now() };
  save();
}

/** Un autre serveur : ses règles viendront de lui. */
export function clearRules(): void {
  rules = {};
  save();
}

// ---------------------------------------------------------------- La synchro (sync.ts)

/** Les fiches d'ici, pour l'envoi, retirées comprises (`data: null`) : avec leur date, la plus récente gagne. */
export function ruleRecords(): { id: string; data: Data | null; at: number }[] {
  return Object.entries(load()).map(([id, r]) => ({ id, data: r.data, at: r.at }));
}

/** Une fiche reçue du serveur (`data: null` : retirée). Faux si celle d'ici est plus récente, ou la même. */
export function putRuleRecord(id: string, data: object | null, at: number): boolean {
  const mine = load()[id];
  if (mine && mine.at > at) return false;
  if (mine && mine.at === at && JSON.stringify(mine.data) === JSON.stringify(data)) return false;
  if (!mine && !data) return false;
  load()[id] = { data: data as Data | null, at };
  save();
  return true;
}
