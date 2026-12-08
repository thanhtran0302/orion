/**
 * Les vues dans la conversation (ticket 27), sur l'appareil (userData/views.json) : les fiches `view` et `viewItem`
 * (shared/views.ts), synchronisées comme le reste (sync.ts) quand le service les connaît (fonction `views`).
 *
 * Trois choses les écrivent :
 * - **les blocs des agents**, lus à la fin d'une réponse (`noticeViews`) : celle que mène cet appareil (orchestrator.ts)
 *   et celles que mène le service (`rememberLed`, index.ts). Chaque appareil qui lit le même bloc calcule les mêmes
 *   fiches, à l'heure du message : le relire ne change rien ;
 * - **les gestes de l'utilisateur** dans la vue (cocher, retenir, remplir, annuler le dernier changement d'un agent),
 *   par l'IPC `views:*` ;
 * - **le service**, pour les vues des applications connectées (apps/sync/src/appviews.ts), que le bloc
 *   ```orion-show``` rattache à la conversation.
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changed, removed } from "./changes";
import { changesFor, describe, parseView, undoChange, VIEW_LANGUAGES, type View, type ViewChange, type ViewItem } from "../shared/views";
import type { ChatMessage, Conversation, ViewsSnapshot } from "../shared/types";

type Stored<T> = { parent: string | null; data: T; at: number };
type Store = { views: Record<string, Stored<View>>; items: Record<string, Stored<ViewItem>> };

const file = () => join(app.getPath("userData"), "views.json");
let store: Store | null = null;
const listeners = new Set<() => void>();

function load(): Store {
  if (!store) {
    try {
      const raw = JSON.parse(readFileSync(file(), "utf8")) as Partial<Store>;
      store = { views: raw.views ?? {}, items: raw.items ?? {} };
    } catch {
      store = { views: {}, items: {} }; // premier lancement
    }
  }
  return store;
}

function save(notify = true): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(load()), { mode: 0o600 });
  renameSync(tmp, file());
  changed();
  if (notify) for (const listener of listeners) listener();
}

export function onViews(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tout ce que l'interface affiche : les vues et leurs éléments (pas les supprimés). */
export function viewsSnapshot(): ViewsSnapshot {
  const s = load();
  const views: ViewsSnapshot["views"] = {};
  for (const [id, v] of Object.entries(s.views)) views[id] = { ...v.data, id, parent: v.parent };
  const items: ViewsSnapshot["items"] = {};
  for (const [id, it] of Object.entries(s.items)) {
    if (!it.parent) continue;
    (items[it.parent] ??= []).push({ id, data: it.data });
  }
  return { views, items };
}

// ---------------------------------------------------------------- La synchro (sync.ts)

/** Les fiches d'ici, pour l'envoi : avec leur date, la plus récente gagne. */
export function viewRecords(): { kind: "view" | "viewItem"; id: string; parent?: string; data: object; at: number }[] {
  const s = load();
  return [
    ...Object.entries(s.views).map(([id, v]) => ({ kind: "view" as const, id, ...(v.parent ? { parent: v.parent } : {}), data: v.data, at: v.at })),
    ...Object.entries(s.items).flatMap(([id, it]) => (it.parent ? [{ kind: "viewItem" as const, id, parent: it.parent, data: it.data, at: it.at }] : [])),
  ];
}

/** Une fiche reçue du serveur. Faux si celle d'ici est plus récente. */
export function putViewRecord(kind: "view" | "viewItem", id: string, parent: string | null, data: object, at: number): boolean {
  const s = load();
  const table = kind === "view" ? s.views : s.items;
  const mine = table[id];
  if (mine && mine.at > at) return false;
  if (mine && mine.at === at && mine.parent === parent && JSON.stringify(mine.data) === JSON.stringify(data)) return false;
  (table as Record<string, Stored<object>>)[id] = { parent, data, at };
  save(true);
  return true;
}

export function dropViewRecord(kind: "view" | "viewItem", id: string): boolean {
  const s = load();
  const table = kind === "view" ? s.views : s.items;
  if (!table[id]) return false;
  delete table[id];
  if (kind === "view") for (const [itemId, it] of Object.entries(s.items)) if (it.parent === id) delete s.items[itemId];
  save(true);
  return true;
}

/** Les vues d'une conversation supprimée partent avec elle (le serveur fait de même, apps/sync/src/db.ts). */
export function dropViewsOf(conversationId: string): void {
  const s = load();
  let any = false;
  for (const [id, v] of Object.entries(s.views)) {
    if (v.parent !== conversationId) continue;
    delete s.views[id];
    for (const [itemId, it] of Object.entries(s.items)) if (it.parent === id) delete s.items[itemId];
    any = true;
  }
  if (any) save(true);
}

// ---------------------------------------------------------------- Écrire

/** Des changements calculés (un bloc, un geste) : chacun seulement s'il est plus récent que ce qu'il y a. */
function applyChanges(changes: ViewChange[]): boolean {
  const s = load();
  let any = false;
  for (const c of changes) {
    const table = (c.kind === "view" ? s.views : s.items) as Record<string, Stored<object>>;
    const mine = table[c.id];
    if (mine && mine.at > c.at) continue;
    if (c.data === null) {
      if (mine) {
        delete table[c.id];
        removed(c.kind, c.id);
        any = true;
      }
      continue;
    }
    if (mine && JSON.stringify(mine.data) === JSON.stringify(c.data) && mine.parent === c.parent) continue;
    table[c.id] = { parent: c.parent, data: c.data, at: c.at };
    any = true;
  }
  if (any) save(true);
  return any;
}

const lookup = {
  view: (id: string) => load().views[id]?.data,
  items: (viewId: string) =>
    Object.entries(load().items)
      .filter(([, it]) => it.parent === viewId)
      .map(([id, it]) => ({ id, data: it.data })),
};

/**
 * Les blocs de vue d'une réponse finie. Rien ne se passe pour un bloc mal formé : la vue s'affiche alors en lecture
 * seule depuis le texte, ou pas du tout.
 */
export function noticeViews(conversationId: string, message: ChatMessage): void {
  if (message.role !== "assistant" || message.status !== "done" || !message.text.includes("```orion-")) return;
  const at = message.createdAt || Date.now();
  const changes: ViewChange[] = [];
  for (const match of message.text.matchAll(/```(orion-[\w-]+)\s*\n([\s\S]*?)```/g)) {
    if (!VIEW_LANGUAGES[match[1]]) continue;
    const parsed = parseView(match[1], match[2]);
    if (!parsed) continue;
    if (parsed.type === "app" && parsed.showId) {
      const shown = load().views[parsed.showId];
      if (shown && (!shown.parent || shown.parent === conversationId) && shown.data.conversationId !== conversationId) {
        changes.push({
          kind: "view",
          id: parsed.showId,
          parent: conversationId,
          data: { ...shown.data, conversationId, messageId: message.id, lastMessageId: message.id, ...(message.agentId ? { agentId: message.agentId } : {}) },
          at: Math.max(at, shown.at + 1),
        });
      }
      continue;
    }
    // Les changements d'un bloc s'appliquent avant de lire le suivant : deux blocs de la même liste s'additionnent.
    const next = changesFor(parsed, { conversationId, messageId: message.id, agentId: message.agentId, at }, lookup);
    applyChanges(next);
  }
  if (changes.length) applyChanges(changes);
}

/** Un élément changé par l'utilisateur (cocher, retenir, remplir, ajouter). `data: null` : le retirer. */
export function putItem(viewId: string, id: string, data: Record<string, unknown> | null): void {
  const view = load().views[viewId];
  if (!view) throw new Error("Cette vue n'existe plus.");
  if (!/^[\w-]{1,120}$/.test(id)) throw new Error("Élément invalide.");
  const at = Date.now();
  if (data === null) {
    const mine = load().items[id];
    if (!mine) return;
    // Une chose retirée reste, marquée : un bloc relu plus tard ne la fait pas revenir.
    applyChanges([{ kind: "viewItem", id, parent: viewId, data: { ...mine.data, removed: true, by: "user", at }, at }]);
    return;
  }
  const clean = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
  if (JSON.stringify(clean).length > 40_000) throw new Error("C'est trop long pour cette vue.");
  applyChanges([{ kind: "viewItem", id, parent: viewId, data: { ...clean, viewId, by: "user", at }, at }]);
}

/** Épingler une vue en haut de sa conversation (une seule à la fois), ou la désépingler. */
export function pinView(viewId: string, pinned: boolean): void {
  const s = load();
  const view = s.views[viewId];
  if (!view) throw new Error("Cette vue n'existe plus.");
  const at = Date.now();
  const changes: ViewChange[] = [];
  if (pinned) {
    for (const [id, v] of Object.entries(s.views)) {
      if (id !== viewId && v.parent === view.parent && v.data.pinned) changes.push({ kind: "view", id, parent: v.parent ?? "", data: { ...v.data, pinned: false }, at });
    }
  }
  changes.push({ kind: "view", id: viewId, parent: view.parent ?? "", data: { ...view.data, pinned }, at });
  applyChanges(changes);
}

/**
 * Annuler le dernier changement d'un agent sur une vue (ticket 27) : ce qu'il avait changé revient comme avant, sauf ce
 * que l'utilisateur a touché depuis. Un changement daté de maintenant, synchronisé comme les autres.
 */
export function undoView(viewId: string): void {
  const view = load().views[viewId];
  if (!view) throw new Error("Cette vue n'existe plus.");
  // Après la fiche d'ici, même si l'horloge de cet appareil retarde sur celle du serveur.
  const changes = undoChange(viewId, view.parent ?? "", view.data, lookup.items(viewId), Math.max(Date.now(), view.at + 1));
  if (!changes.length) throw new Error("Il n'y a plus rien à annuler : tu as déjà retouché ce qui avait changé.");
  applyChanges(changes);
}

// ---------------------------------------------------------------- Ce que l'agent apprend

/**
 * Les notes à joindre au message de l'utilisateur : l'état des vues de la conversation qu'il a changées depuis la
 * dernière réponse d'un agent. Les vues épinglées d'abord, 4 000 caractères au plus.
 */
export function viewNotes(conversation: Conversation): string[] {
  const s = load();
  const last = [...conversation.messages].reverse().find((m) => m.role === "assistant")?.createdAt ?? 0;
  const views = Object.entries(s.views)
    .filter(([, v]) => v.parent === conversation.id)
    .filter(([id, v]) => v.data.updatedAt > last || Object.values(s.items).some((it) => it.parent === id && it.data.by === "user" && it.at > last))
    .sort(([, a], [, b]) => Number(b.data.pinned ?? false) - Number(a.data.pinned ?? false));
  const notes: string[] = [];
  let size = 0;
  for (const [id, v] of views) {
    const changedByUser = Object.values(s.items).some((it) => it.parent === id && it.data.by === "user" && it.at > last);
    // Il a annulé le dernier changement d'un agent (ticket 27) : l'agent l'apprend, pour ne pas le refaire.
    const undone = (v.data.agentChange?.undoneAt ?? 0) > last;
    if (!changedByUser && !undone) continue;
    const line = `${undone ? "Il a annulé le dernier changement fait par un agent sur cette vue. " : ""}${describe(v.data, lookup.items(id), true)}`;
    if (size + line.length > 4000) break;
    notes.push(`[Orion] État à jour d'une vue de la conversation, modifiée par l'utilisateur depuis ta dernière réponse. ${line}`);
    size += line.length;
  }
  return notes;
}
