/**
 * La bibliothèque d'un agent ou d'un groupe (ticket 48), sur l'appareil : ce que shared/library.ts tire des
 * conversations, des vues et des documents déjà là (même hors ligne), et les épingles.
 *
 * Les épingles sont rangées dans userData/library.json, une fiche `libraryPin` par épingle (`parent` = l'agent ou le
 * groupe ; désépinglée : `data: null`, gardée avec sa date). Le plus récent l'emporte, épingle par épingle. Elles ne
 * partent au serveur que s'il les connaît (fonction `library`, sync.ts) : sinon elles restent sur cet appareil.
 *
 * Ni Electron ni Node au-delà de ce que l'app iOS sait faire (apps/mobile/src/shims) : le même code y tourne.
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { itemsOf, libraryOf, ownerIdOf, pinIdOf, type Library, type LibraryItem, type LibraryOwner, type LibraryPin, type LibraryTools } from "../shared/library";
import { isShareable, splitPaths } from "../shared/paths";
import { parseView, stableHash } from "../shared/views";
import type { ChatMessage } from "../shared/types";
import { changed } from "./changes";
import { allConversations } from "./conversations";
import { listDocuments } from "./documents";
import { viewsSnapshot } from "./views";

type Stored = { parent: string; data: LibraryPin | null; at: number };

const tools: LibraryTools = { splitPaths, isShareable, parseView, stableHash };
const file = () => join(app.getPath("userData"), "library.json");
let pins: Record<string, Stored> | null = null;
const listeners = new Set<() => void>();

function load(): Record<string, Stored> {
  if (!pins) {
    try {
      pins = (JSON.parse(readFileSync(file(), "utf8")) as { pins?: Record<string, Stored> }).pins ?? {};
    } catch {
      pins = {}; // premier lancement
    }
  }
  return pins;
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify({ pins: load() }), { mode: 0o600 });
  renameSync(tmp, file());
  changed();
  for (const listener of listeners) listener();
}

/** L'interface suit les épingles (`orion:library`) : une épingle venue d'un autre appareil, ou d'ici. */
export function onLibrary(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ---------------------------------------------------------------- Lire

/**
 * Ce qu'un message donne, gardé en mémoire : une réponse ne se relit que si elle a changé. Les messages qui ne sont
 * plus là (conversation supprimée) sortent du cache au calcul suivant.
 */
let cache = new Map<string, { sign: string; items: LibraryItem[] }>();

function cachedReader(): { read: (conversationId: string, message: ChatMessage) => LibraryItem[]; done: () => void } {
  const next = new Map<string, { sign: string; items: LibraryItem[] }>();
  return {
    read: (conversationId, message) => {
      const sign = `${conversationId}:${message.status ?? ""}:${message.createdAt}:${message.text.length}:${message.agentId ?? ""}:${message.profile ?? ""}:${message.attachments?.length ?? 0}`;
      const id = `${conversationId}\n${message.id}`;
      const kept = cache.get(id);
      const entry = kept && kept.sign === sign ? kept : { sign, items: itemsOf(conversationId, message, tools) };
      next.set(id, entry);
      return entry.items;
    },
    done: () => {
      cache = next;
    },
  };
}

/** La bibliothèque d'un agent ou d'un groupe, et ce qui y est épinglé (les épingles d'éléments disparus ne s'affichent pas). */
export function libraryFor(owner: LibraryOwner): Library {
  const reader = cachedReader();
  const views = Object.values(viewsSnapshot().views);
  const items = libraryOf(owner, allConversations(), views, listDocuments(), tools, reader.read);
  reader.done();
  const ownerId = ownerIdOf(owner);
  const pinned = new Set(Object.values(load()).flatMap((p) => (p.parent === ownerId && p.data ? [p.data.key] : [])));
  return { items, pins: items.filter((i) => pinned.has(i.key)).map((i) => i.key) };
}

// ---------------------------------------------------------------- Épingler

/** Épingler un élément en haut de cette bibliothèque (et seulement celle-ci), ou le désépingler. */
export function pinItem(owner: LibraryOwner, key: string, pinned: boolean): void {
  const id = pinIdOf(owner, key, stableHash);
  const at = Date.now();
  if (!pinned) {
    const mine = load()[id];
    if (!mine?.data) return;
    load()[id] = { parent: mine.parent, data: null, at };
    save();
    return;
  }
  const item = libraryFor(owner).items.find((i) => i.key === key);
  if (!item) throw new Error("Cet élément n'est plus dans la bibliothèque.");
  load()[id] = { parent: ownerIdOf(owner), data: { owner, key, kind: item.kind, title: item.title, pinnedAt: at }, at };
  save();
}

/** Un agent ou un groupe supprimé ici : ses épingles partent avec lui (le serveur fait de même, apps/sync/src/db.ts). */
export function forgetPinsOf(ownerId: string): void {
  const at = Date.now();
  let any = false;
  for (const [id, p] of Object.entries(load())) {
    if (p.parent !== ownerId || !p.data) continue;
    load()[id] = { parent: p.parent, data: null, at };
    any = true;
  }
  if (any) save();
}

/** « Effacer l'historique » : les épingles partent aussi, ici et sur les autres appareils. */
export function clearPins(): void {
  const at = Date.now();
  let any = false;
  for (const [id, p] of Object.entries(load())) {
    if (!p.data) continue;
    load()[id] = { parent: p.parent, data: null, at };
    any = true;
  }
  if (any) save();
}

// ---------------------------------------------------------------- La synchro (sync.ts)

/** Les fiches d'ici, pour l'envoi, désépinglées comprises (`data: null`) : avec leur date, la plus récente gagne. */
export function pinRecords(): { id: string; parent: string; data: LibraryPin | null; at: number }[] {
  return Object.entries(load()).map(([id, p]) => ({ id, parent: p.parent, data: p.data, at: p.at }));
}

/** Une fiche reçue du serveur (`data: null` : désépinglée, ou partie avec son agent). Faux si celle d'ici est plus récente. */
export function putPinRecord(id: string, parent: string | null, data: object | null, at: number): boolean {
  const mine = load()[id];
  if (mine && mine.at > at) return false;
  const pin = data as LibraryPin | null;
  const owner = parent ?? mine?.parent;
  if (!owner) return false;
  if (mine && mine.at === at && JSON.stringify(mine.data) === JSON.stringify(pin)) return false;
  if (!mine && !pin) return false;
  load()[id] = { parent: owner, data: pin, at };
  save();
  return true;
}
