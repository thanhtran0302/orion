/**
 * Mémoire propre d'un agent sans profil dédié (userData/agent-memory.json, sur l'appareil) : ce qu'il retient pour son rôle.
 *
 * La mémoire générale de Hermes est celle d'Orion : les agents s'en servent comme contexte, mais elle ne s'affiche
 * que dans la fiche d'Orion. La mémoire d'un agent part avec chacune de ses tâches (consigne, `persona.ts`), et il
 * l'enrichit lui-même avec un bloc ```orion-memory``` dans sa réponse. L'utilisateur la gère dans la fiche de l'agent.
 *
 * Ticket #19 : chaque souvenir est daté, dit qui l'a ajouté, et chaque changement est une ligne d'historique qu'on peut
 * annuler (shared/agentMemory.ts fait le travail, ce fichier garde et synchronise). Format v2 du fichier et de la fiche
 * synchronisée `agentMemory` : `{ v: 2, memory, user, entries, journal }`, où `memory` et `user` (les textes vivants)
 * restent pour `wellFormed` et les vieilles apps. Un ancien fichier, ou la fiche d'une vieille app, est rapproché
 * (`reconcile`) sans rien perdre.
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentMemory, ChatMessage, MemoryAuthor, MemoryChange, MemoryNoteItem, MemoryTarget } from "../shared/types";
import {
  LIMITS,
  addEntry,
  editEntry,
  emptyStore,
  essentialNotes,
  essentialOf,
  expire,
  findEntry,
  cleanText,
  isStore,
  reconcile,
  rememberTurn,
  removeEntry,
  restoreEntry,
  setPinned,
  setUntil,
  tidy,
  undoChange,
  withLists,
  type MemoryLists,
  type MemoryStore,
} from "../shared/agentMemory";
import { changed, removed } from "./changes";
import { serviceHas } from "./sync";

export { memoryBlocks } from "../shared/agentMemory";
/** Une mémoire telle que la synchro l'envoie et la reçoit (v2, ou `{ memory, user }` d'une vieille app). */
export type Entries = MemoryStore | MemoryLists;

const file = () => join(app.getPath("userData"), "agent-memory.json");
let store: Record<string, MemoryStore> | null = null;
/** Le service annonce memory_search (Orion Sync, `ORION_MEMORY_MCP`) : le reste de la mémoire se cherche à la demande. */
const searchable = () => serviceHas("memory-search");
const listeners = new Set<(agentId: string) => void>();

/** L'interface suit : la fiche ouverte, les lignes sous les réponses. */
export function onAgentMemory(listener: (agentId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Les mémoires du disque. Un fichier illisible, ou la mémoire abîmée d'un agent, ne fait pas perdre le reste en silence :
 * chaque agent se lit à part, et le fichier tel qu'il était est gardé à côté (`agent-memory.json.illisible-<date>`) avant
 * que le prochain enregistrement ne le remplace, comme conversations.json. Avant, un fichier illisible repartait de
 * zéro, et le premier souvenir ajouté le réécrivait (puis partait par la synchro sur les autres appareils).
 */
function load(): Record<string, MemoryStore> {
  if (!store) {
    let text: string | null = null;
    try {
      text = readFileSync(file(), "utf8");
    } catch {
      // premier lancement
    }
    let raw: unknown = {};
    if (text !== null) {
      try {
        raw = JSON.parse(text);
      } catch {
        raw = null;
      }
    }
    const readable = Boolean(raw) && typeof raw === "object" && !Array.isArray(raw);
    if (!readable && text !== null) keepUnreadable(text, "illisible");
    const now = Date.now();
    const loaded: Record<string, MemoryStore> = {};
    let migrated = false;
    let skipped = 0;
    // Un fichier d'avant l'historique : ses souvenirs deviennent des souvenirs « déjà là », gardés tout de suite (leurs
    // identifiants ne changent plus d'un lancement à l'autre).
    for (const [agentId, data] of Object.entries(readable ? (raw as Record<string, unknown>) : {})) {
      try {
        if (!data || typeof data !== "object") throw new Error("pas une mémoire");
        migrated ||= !isStore(data);
        loaded[agentId] = isStore(data) ? withLists(data) : reconcile(emptyStore(), data as MemoryLists, now).store;
      } catch {
        skipped++;
      }
    }
    if (skipped && text !== null) keepUnreadable(text, `${skipped} mémoire(s) d'agent abîmée(s)`);
    store = loaded;
    if (migrated) {
      const tmp = file() + ".tmp";
      writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
      renameSync(tmp, file());
    }
  }
  return store;
}

function keepUnreadable(text: string, why: string): void {
  const copy = `${file()}.illisible-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  try {
    writeFileSync(copy, text, { mode: 0o600 });
    console.error(`Mémoire des agents : ${why}, le fichier d'origine est gardé dans ${copy}.`);
  } catch (e) {
    console.error(`Mémoire des agents : ${why}, et la copie du fichier a échoué :`, e);
  }
}

function save(agentId?: string): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(load(), null, 2), { mode: 0o600 });
  renameSync(tmp, file());
  changed();
  if (agentId !== undefined) for (const listener of listeners) listener(agentId);
}

function storeOf(agentId: string): MemoryStore {
  return load()[agentId] ?? emptyStore();
}

/** Enregistre la nouvelle mémoire de l'agent, et la renvoie telle que la fiche l'affiche. */
function put(agentId: string, next: MemoryStore): AgentMemory {
  if (next !== load()[agentId]) {
    load()[agentId] = withLists(next);
    save(agentId);
  }
  return agentMemory(agentId);
}

export function agentMemory(agentId: string): AgentMemory {
  const s = storeOf(agentId);
  const search = searchable();
  const { ids, used, budget } = essentialOf(s.entries, Date.now(), search);
  return { memory: s.memory, user: s.user, kind: "agent", limits: LIMITS, entries: s.entries, journal: s.journal, essential: { used, budget, ids, search } };
}

/** Un souvenir ajouté ou retiré depuis la fiche de l'agent (l'ancienne façon, par le texte). */
export function changeAgentMemory(agentId: string, change: MemoryChange): AgentMemory {
  const target: MemoryTarget = change.target === "user" ? "user" : "memory";
  const now = Date.now();
  if (change.action === "add") return put(agentId, addEntry(storeOf(agentId), target, change.text, now));
  const text = cleanText(change.text);
  const entry = findEntry(storeOf(agentId).entries, text, target);
  return entry ? put(agentId, removeEntry(storeOf(agentId), entry.id, true, now)) : agentMemory(agentId);
}

/**
 * Ce que l'agent a choisi de retenir, d'oublier ou de mettre à jour dans sa réponse (blocs ```orion-memory```), pour
 * une réponse allée au bout seulement (`status`). Renvoie ce qui a vraiment été fait, pour la ligne sous la réponse ;
 * arrêtée ou en échec alors qu'il voulait retenir : rien, et une ligne qui le dit. Une réponse déjà appliquée (sur un
 * autre appareil) ne se rejoue pas.
 */
export function rememberFrom(agentId: string, text: string, author: Omit<MemoryAuthor, "kind" | "agentId"> = {}, status: ChatMessage["status"] = "done"): MemoryNoteItem[] {
  const { store: next, notes, changed } = rememberTurn(storeOf(agentId), text, status, { author: { kind: "agent", agentId, ...author }, now: Date.now() });
  if (changed) put(agentId, next);
  return notes;
}

// ---------------------------------------------------------------- Depuis la fiche et sous la réponse (ticket #19)

export const undoAgentMemory = (agentId: string, journalId: string) => put(agentId, undoChange(storeOf(agentId), journalId, Date.now()));
export const pinAgentMemory = (agentId: string, entryId: string, pinned: boolean) => put(agentId, setPinned(storeOf(agentId), entryId, pinned, Date.now()));
export const untilAgentMemory = (agentId: string, entryId: string, until: string | null) => put(agentId, setUntil(storeOf(agentId), entryId, until, Date.now()));
export const editAgentMemory = (agentId: string, entryId: string, text: string) => put(agentId, editEntry(storeOf(agentId), entryId, text, Date.now()));
export const restoreAgentMemory = (agentId: string, entryId: string) => put(agentId, restoreEntry(storeOf(agentId), entryId, Date.now()));
export const removeAgentMemory = (agentId: string, entryId: string, deny: boolean) => put(agentId, removeEntry(storeOf(agentId), entryId, deny, Date.now()));

/** Au lancement et au retour au premier plan : les dates de fin passées (« Fin de validité »), puis le ménage. */
export function expireAgentMemories(): void {
  const now = Date.now();
  const touched: string[] = [];
  for (const [agentId, s] of Object.entries(load())) {
    const expired = expire(s, now);
    const tidied = tidy(expired.store, now);
    if (!expired.changed && !tidied.changed) continue;
    load()[agentId] = tidied.store;
    touched.push(agentId);
  }
  if (!touched.length) return;
  save();
  for (const agentId of touched) for (const listener of listeners) listener(agentId);
}

/** L'agent est supprimé : sa mémoire aussi, historique compris. */
export function forgetAgentMemory(agentId: string): void {
  if (!(agentId in load())) return;
  delete load()[agentId];
  save(agentId);
  removed("agentMemory", agentId);
}

/** Synchro : les mémoires de tous les agents. */
export function allAgentMemories(): Record<string, MemoryStore> {
  return load();
}

/**
 * Synchro : la mémoire d'un agent modifiée sur un autre appareil (`null` : supprimée). Celle d'une vieille app
 * (`{ memory, user }`, sans `v`) est rapprochée de celle d'ici. `kept` : elle ne disait rien de neuf, celle d'ici reste
 * telle quelle et ne repart pas (sinon les deux apps se la renverraient sans fin, l'une sans l'historique, l'autre avec).
 */
export function putAgentMemory(agentId: string, entries: Entries | null): "kept" | "applied" {
  if (!entries) {
    if (!(agentId in load())) return "applied";
    delete load()[agentId];
    save(agentId);
    return "applied";
  }
  if (isStore(entries)) {
    load()[agentId] = withLists(entries);
    save(agentId);
    return "applied";
  }
  const { store: next, changed } = reconcile(storeOf(agentId), entries, Date.now());
  if (!changed) return "kept";
  load()[agentId] = next;
  save(agentId);
  return "applied";
}

/** Les souvenirs de l'agent pour sa consigne : l'essentiel, et où trouver le reste. */
export function memoryNotes(agentId: string): string {
  return essentialNotes(storeOf(agentId), agentId, Date.now(), searchable());
}
