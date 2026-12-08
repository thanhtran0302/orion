import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type RefObject } from "react";
import type { ViewsSnapshot } from "@shared/types";
import { changeState, type ChangeState, type View, type ViewItem } from "@shared/views";
import { useAgent } from "./agents";

/**
 * Les vues dans la conversation, côté interface (ticket 27) : l'instantané de src/main/views.ts, tenu à jour par
 * `onViews`, et la conversation où l'on est (les identifiants des vues en dépendent, shared/views.ts).
 */
export type LiveView = View & { id: string; parent: string | null };
export type Items = { id: string; data: ViewItem }[];

const EMPTY: ViewsSnapshot = { views: {}, items: {} };
export const ViewsContext = createContext<ViewsSnapshot>(EMPTY);
/** La conversation affichée : ChatView la donne aux blocs de ses messages. */
export const ConversationIdContext = createContext<string | null>(null);

/** Pour App.tsx : l'instantané, puis chaque changement. */
export function useViewsSnapshot(): ViewsSnapshot {
  const [snapshot, setSnapshot] = useState<ViewsSnapshot>(EMPTY);
  useEffect(() => {
    let alive = true;
    void window.orion.views.list().then((s) => alive && setSnapshot(s));
    const off = window.orion.onViews((s) => setSnapshot(s));
    return () => {
      alive = false;
      off();
    };
  }, []);
  return snapshot;
}

export const useConversationId = () => useContext(ConversationIdContext);
export const useLiveView = (id: string | undefined): LiveView | undefined => {
  const { views } = useContext(ViewsContext);
  return id ? views[id] : undefined;
};
export const useItems = (id: string | undefined): Items => {
  const { items } = useContext(ViewsContext);
  return (id ? items[id] : undefined)?.filter((x) => !x.data.removed) ?? [];
};

/** La vue épinglée d'une conversation. */
export function usePinnedView(conversationId: string | null): LiveView | undefined {
  const { views } = useContext(ViewsContext);
  return conversationId ? Object.values(views).find((v) => v.parent === conversationId && v.pinned) : undefined;
}

/** Un geste de l'utilisateur sur un élément ; l'erreur s'affiche dans la vue (`onError`). */
export async function putItem(viewId: string, id: string, data: Record<string, unknown> | null): Promise<void> {
  await window.orion.views.putItem(viewId, id, data);
}

// ---------------------------------------------------------------- Le dernier changement de l'agent (ticket 27)

/**
 * Ce qu'on a déjà vu du dernier changement d'un agent, sur cet appareil : l'heure du changement vu, vue par vue.
 * Pas synchronisé : écrire la fiche de la vue à chaque regard pourrait masquer un bloc de l'agent arrivé entre-temps.
 */
const SEEN_KEY = "orion.views.seen";
let seen: Record<string, number> | null = null;
const seenListeners = new Set<() => void>();

function seenMap(): Record<string, number> {
  if (!seen) {
    try {
      seen = (JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}") as Record<string, number> | null) ?? {};
    } catch {
      seen = {};
    }
  }
  return seen;
}

export function markSeen(viewId: string, at: number): void {
  if ((seenMap()[viewId] ?? 0) >= at) return;
  // Les 300 vues vues le plus récemment suffisent.
  seen = Object.fromEntries(Object.entries({ ...seenMap(), [viewId]: at }).sort((a, b) => b[1] - a[1]).slice(0, 300));
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    // stockage plein ou refusé : vu pour cette fois seulement
  }
  for (const listener of seenListeners) listener();
}

function useSeenAt(viewId: string | undefined): number {
  return useSyncExternalStore(
    (listener) => (seenListeners.add(listener), () => void seenListeners.delete(listener)),
    () => (viewId ? (seenMap()[viewId] ?? 0) : 0),
  );
}

/** Le dernier changement d'un agent, prêt à montrer : son nom, et `fresh` tant qu'on ne l'a pas vu ici. */
export type Change = ChangeState & { name: string; fresh: boolean };

export function useChange(viewId: string | undefined): Change | null {
  const { views, items } = useContext(ViewsContext);
  const view = viewId ? views[viewId] : undefined;
  const all = viewId ? items[viewId] : undefined;
  const seenAt = useSeenAt(viewId);
  const agent = useAgent(view?.agentChange?.by);
  return useMemo(() => {
    const state = view ? changeState(view, all ?? []) : null;
    if (!state) return null;
    return { ...state, name: agent?.name ?? "Orion", fresh: state.canUndo && seenAt < state.at };
  }, [view, all, seenAt, agent?.name]);
}

/** Vu : l'élément est resté à l'écran `seconds` secondes, l'app au premier plan. Alors `onSeen`, une fois. */
export function useSeenWhenShown(ref: RefObject<HTMLElement | null>, active: boolean, onSeen: () => void, seconds = 4): void {
  useEffect(() => {
    const node = ref.current;
    if (!active || !node || typeof IntersectionObserver === "undefined") return;
    let visible = false;
    let shown = 0;
    const observer = new IntersectionObserver(([entry]) => (visible = entry?.isIntersecting ?? false), { threshold: 0.5 });
    observer.observe(node);
    const timer = setInterval(() => {
      if (visible && document.visibilityState === "visible" && document.hasFocus()) shown += 1;
      if (shown < seconds) return;
      clearInterval(timer);
      onSeen();
    }, 1000);
    return () => {
      observer.disconnect();
      clearInterval(timer);
    };
    // `onSeen` change à chaque rendu : seul `active` relance le compte.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ref]);
}

/** Annuler le dernier changement de l'agent (src/main/views.ts, `undoView`), sur tous les appareils. */
export async function undoView(viewId: string): Promise<void> {
  await window.orion.views.undo(viewId);
}

/** Un nouvel identifiant d'élément, pour ce que l'utilisateur ajoute lui-même. */
export const newItemId = () => `i_u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Un message envoyé dans la conversation au nom de l'utilisateur (un bouton d'une vue) : visible, jamais en douce. */
export async function say(conversationId: string | null, text: string): Promise<void> {
  if (!conversationId || !text.trim()) return;
  await window.orion.chat.send(conversationId, text.trim(), [], {});
}

/** Ouvre un lien https dans le navigateur (l'app n'affiche jamais de page web elle-même). */
export function openLink(url: string | undefined): void {
  if (url && /^https:\/\//i.test(url)) window.open(url, "_blank", "noopener");
}

/** Appeler, écrire un SMS ou un mail : l'app de l'appareil s'en charge (src/main/index.ts, setWindowOpenHandler). */
export function openContact(kind: "tel" | "sms" | "mailto", to: string): void {
  const clean = kind === "mailto" ? to.trim() : to.replace(/[^\d+]/g, "");
  if (clean) window.open(`${kind}:${clean}`, "_blank", "noopener");
}
