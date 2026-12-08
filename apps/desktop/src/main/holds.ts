/**
 * Les pauses des groupes (« stop @Léa », ticket 16 ; apps/sync/src/groups.ts) : la fiche `groupState` de chaque groupe,
 * écrite par le service seul, reçue par la synchro (sync.ts) et gardée dans userData/group-state.json pour que le
 * bandeau « Léa est en pause · Reprendre » s'affiche dès le lancement. « Arrêter » et « Reprendre » passent par le
 * service (groups.ts, `holdInGroup`) : la fiche revient ensuite par la synchro, sur tous les appareils.
 *
 * Ni Electron ni Node au-delà de ce que l'app iOS sait faire (apps/mobile/src/shims) : le même code y tourne.
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pausedMembers, type GroupState } from "../shared/holds";
import type { GroupHolds } from "../shared/types";
import { getConversation } from "./conversations";
import { serviceHas } from "./sync";

type Stored = { data: GroupState; at: number };

const file = () => join(app.getPath("userData"), "group-state.json");
let states: Record<string, Stored> | null = null;
const listeners = new Set<() => void>();

function load(): Record<string, Stored> {
  if (!states) {
    try {
      states = JSON.parse(readFileSync(file(), "utf8")) as Record<string, Stored>;
    } catch {
      states = {}; // premier lancement
    }
  }
  return states;
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(load()), { mode: 0o600 });
  renameSync(tmp, file());
  for (const listener of listeners) listener();
}

/** L'interface suit : le bandeau du groupe (`orion:groupState`). */
export function onGroupState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Synchro : la fiche d'un groupe (`null` : le groupe a été supprimé). La plus récente gagne. */
export function putGroupState(conversationId: string, data: GroupState | null, at: number): void {
  const all = load();
  const mine = all[conversationId];
  if (mine && mine.at > at) return;
  if (data) all[conversationId] = { data, at };
  else if (mine) delete all[conversationId];
  else return;
  save();
}

/** Un autre serveur : ses pauses ne sont pas celles d'ici. */
export function clearGroupStates(): void {
  states = {};
  save();
}

/** Qui est en pause dans chaque groupe d'ici, et si le service sait le changer d'un bouton. */
export function groupHolds(): GroupHolds {
  const paused: Record<string, string[]> = {};
  for (const [id, { data }] of Object.entries(load())) {
    const conversation = getConversation(id);
    if (conversation?.kind !== "group") continue;
    const ids = pausedMembers(data, conversation.agentIds);
    if (ids.length) paused[id] = ids;
  }
  return { available: serviceHas("holds"), paused };
}
