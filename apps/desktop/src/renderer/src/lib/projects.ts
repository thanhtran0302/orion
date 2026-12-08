import { useEffect, useState } from "react";
import type { Project, ProjectsState } from "@shared/types";
import { changesCopy } from "@shared/copy";
import { changesBlock } from "@shared/projects";
import { ipcError } from "../components/Modal";

const orion = window.orion;

/**
 * Les projets du serveur (main/projects.ts), côté interface : un seul état pour toute l'app, que la page Projets et les
 * cartes ```orion-changes``` des réponses partagent. Rien n'arrive par la synchro : il est relu quand l'une d'elles
 * s'affiche, toutes les 10 s tant que la page est visible, et après chaque geste (un commit, un envoi), pour qu'une
 * carte dise aussitôt « Plus rien en attente ».
 */
export type ProjectsView = {
  state: ProjectsState | null;
  /** La dernière lecture a échoué : pourquoi, en une phrase. */
  error: string | null;
  /** Une lecture est en cours. */
  loading: boolean;
  /** Quand l'état a été lu pour la dernière fois (0 : jamais). */
  at: number;
};

let shared: ProjectsView = { state: null, error: null, loading: false, at: 0 };
const listeners = new Set<(view: ProjectsView) => void>();
let reading: Promise<void> | null = null;

function set(patch: Partial<ProjectsView>): void {
  shared = { ...shared, ...patch };
  listeners.forEach((listener) => listener(shared));
}

let again: Promise<void> | null = null;

/**
 * Relit l'état des projets ; une seule lecture à la fois. Une lecture déjà en route a pu partir avant ce qu'on vient
 * de faire (un commit, un arrêt, une mise en ligne) et rendrait l'état d'avant : une autre la suit, une seule pour
 * toutes les demandes arrivées pendant ce temps.
 */
export function refreshProjects(): Promise<void> {
  if (reading) {
    again ??= reading.then(() => {
      again = null;
      return read();
    });
    return again;
  }
  return read();
}

function read(): Promise<void> {
  reading ??= (async () => {
    set({ loading: true });
    try {
      set({ state: await orion.projects.list(), error: null, at: Date.now() });
    } catch (e) {
      set({ error: ipcError(e), at: Date.now() });
    } finally {
      set({ loading: false });
      reading = null;
    }
  })();
  return reading;
}

/**
 * L'état partagé. `maxAge` : relu en arrivant s'il est plus vieux (une carte : 5 s). `poll` : relu toutes les 10 s tant
 * que la fenêtre est visible (la page Projets).
 */
export function useProjects({ maxAge = 5_000, poll = false }: { maxAge?: number; poll?: boolean } = {}): ProjectsView {
  const [view, setView] = useState(shared);
  useEffect(() => {
    listeners.add(setView);
    setView(shared);
    if (Date.now() - shared.at > maxAge) void refreshProjects();
    if (!poll) return () => void listeners.delete(setView);
    const tick = () => document.visibilityState === "visible" && void refreshProjects();
    const timer = setInterval(tick, 10_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      listeners.delete(setView);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [maxAge, poll]);
  return view;
}

/**
 * Seulement : le serveur annonce-t-il les projets (le menu, la carte d'une réponse). Revérifié à chaque nouvelle du
 * service. `null` : pas encore su (la carte n'affiche pas « pas de projets » une fraction de seconde).
 */
export function useProjectsAvailable(): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const reread = () => void orion.projects.available().then((a) => live && setAvailable(a), () => {});
    reread();
    const off = orion.onSync(reread);
    return () => {
      live = false;
      off();
    };
  }, []);
  return available;
}

/** Un projet de l'état partagé, par son identifiant. */
export function projectById(view: ProjectsView, id: string): Project | undefined {
  return view.state?.projects.find((p) => p.id === id);
}

/**
 * « Copier » une réponse avec un bloc ```orion-changes``` (lib/copy.tsx) : ce qui attend dans ce projet, d'après le
 * dernier état lu. `null` : on ne sait rien de ce projet, shared/copy.ts écrit sa phrase sans.
 */
export function changesCopier(body: string): string | null {
  const block = changesBlock(body);
  if (!block || block === "pending") return "";
  const project = projectById(shared, block.project);
  return project ? changesCopy(project.name, project.dev?.files ?? []) : null;
}

const OPEN = "orion:open-projects";

/** « Tout voir dans Projets », sous une réponse : la page Projets, sur ce projet (App.tsx l'écoute). */
export function openProjectsPage(projectId?: string): void {
  window.dispatchEvent(new CustomEvent(OPEN, { detail: projectId ?? null }));
}

export function onOpenProjectsPage(listener: (projectId: string | null) => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<string | null>).detail);
  window.addEventListener(OPEN, handler);
  return () => window.removeEventListener(OPEN, handler);
}
