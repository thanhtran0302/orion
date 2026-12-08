import { useEffect, useState } from "react";
import type { BrainPage, Preferences } from "@shared/types";
import { BRIEF_DEFAULTS } from "./brief";

const orion = window.orion;

/**
 * Le cerveau d'Orion (main/brain.ts, ticket #25), suivi en direct. `available` : le serveur en tient un ; `ready` : la
 * première lecture est faite (rien ne s'affiche avant, pour ne pas montrer « pas de cerveau » une fraction de seconde).
 */
export function useBrain(): { list: BrainPage[]; available: boolean; ready: boolean } {
  const [list, setList] = useState<BrainPage[]>([]);
  const [available, setAvailable] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    const reread = () =>
      void orion.brain.available().then((a) => {
        if (!live) return;
        setAvailable(a);
        setReady(true);
      });
    void orion.brain.list().then((l) => live && setList(l));
    reread();
    const offs = [
      orion.onBrain((l) => {
        setList(l);
        reread();
      }),
      // Le service se fait connaître (ou change) : il annonce peut-être le cerveau.
      orion.onSync(reread),
    ];
    return () => {
      live = false;
      offs.forEach((off) => off());
    };
  }, []);
  return { list, available, ready };
}

/** Seulement : le serveur tient-il un cerveau (la barre latérale, sans suivre les pages). */
export function useBrainAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    const reread = () => void orion.brain.available().then((a) => live && setAvailable(a));
    reread();
    const offs = [orion.onBrain(reread), orion.onSync(reread)];
    return () => {
      live = false;
      offs.forEach((off) => off());
    };
  }, []);
  return available;
}

/**
 * Les pages, lues une seule fois pour toute l'app : les lignes « Cerveau · … » sous chaque réponse (BrainNotes.tsx) s'en
 * servent sans redemander la liste chacune.
 */
let shared: BrainPage[] = [];
let sharedStarted = false;
const sharedListeners = new Set<(pages: BrainPage[]) => void>();

function startShared(): void {
  if (sharedStarted) return;
  sharedStarted = true;
  const set = (pages: BrainPage[]) => {
    shared = pages;
    sharedListeners.forEach((listener) => listener(pages));
  };
  void orion.brain
    .list()
    .then(set)
    .catch(() => undefined);
  orion.onBrain(set);
}

export function useBrainPages(): BrainPage[] {
  const [pages, setPages] = useState<BrainPage[]>(shared);
  useEffect(() => {
    startShared();
    setPages(shared);
    sharedListeners.add(setPages);
    return () => {
      sharedListeners.delete(setPages);
    };
  }, []);
  return pages;
}

const OPEN = "orion:open-brain-page";

/**
 * « Voir », sous une réponse : la page Cerveau, ouverte sur cette page (App.tsx l'écoute). Plusieurs pages (celles que
 * la nuit a mises à jour, depuis le brief) : la liste, avec ces pages en tête.
 */
export function openBrainPage(target: string | string[]): void {
  window.dispatchEvent(new CustomEvent(OPEN, { detail: target }));
}

export function onOpenBrainPage(listener: (target: string | string[]) => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<string | string[]>).detail);
  window.addEventListener(OPEN, handler);
  return () => window.removeEventListener(OPEN, handler);
}

/**
 * « Remplir le cerveau avec mes mails » (ticket #25, phase 2) : le serveur sait le faire (« brain-mail »), c'est allumé,
 * le brief du matin (qui trie les mails) l'est aussi ; `set` l'allume ou le coupe, et allume le brief avec (`withBrief`).
 */
export function useBrainMail(): { available: boolean; on: boolean; briefOn: boolean; set: (on: boolean, withBrief?: boolean) => Promise<void> } {
  const [available, setAvailable] = useState(false);
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  useEffect(() => {
    let live = true;
    const reread = () => {
      void orion.brain.mailAvailable().then((a) => live && setAvailable(a), () => {});
      void orion.preferences.get().then((p) => live && setPrefs(p), () => {});
    };
    reread();
    const offs = [orion.onSync(reread), orion.onSettings(reread)];
    return () => {
      live = false;
      offs.forEach((off) => off());
    };
  }, []);
  const set = async (on: boolean, withBrief = false) => {
    const current = prefs ?? (await orion.preferences.get());
    setPrefs(await orion.preferences.set({ brainMail: on, ...(withBrief ? { brief: { ...(current.brief ?? BRIEF_DEFAULTS), enabled: true } } : {}) }));
  };
  return { available, on: prefs?.brainMail === true, briefOn: prefs?.brief?.enabled === true, set };
}

export { BRAIN_TYPES, brainNightLine, brainNotesLive, brainNotesOf, brainNotesUndone, fold, mailLink, matches, pendingOf, shortDate, TYPE_LABELS } from "@shared/brain";

/** Le jour d'aujourd'hui, AAAA-MM-JJ, ici. */
export function today(): string {
  return new Date().toLocaleDateString("en-CA");
}
