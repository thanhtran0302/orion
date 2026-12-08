import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { Routine, RoutineIdea, RoutineSources } from "@shared/types";

/**
 * Les routines des agents, pour toute l'interface : la liste vivante (synchronisée), et de quoi ouvrir la page Routines
 * ou la fiche d'une routine depuis n'importe où (la carte sous une réponse, une ligne « Routine · … »).
 */
export type RoutinesAccess = {
  /** Le serveur sait les gérer (fonction « routines » d'Orion Sync). */
  available: boolean;
  list: Routine[];
  /** Les idées du rêve de nuit : ce que l'agent propose de faire tout seul. */
  ideas: RoutineIdea[];
  /** Ce qui peut lancer une routine sur ce serveur (ticket 49) ; null : pas encore lu. */
  sources: RoutineSources | null;
  /** La page Routines, sur cette routine si `key`. */
  openPage: (key?: string) => void;
  /** Sa fiche : la modifier, la mettre en pause, la supprimer. */
  edit: (key: string) => void;
  /** Créer une routine, dans cette conversation si `conversationId`. */
  create: (conversationId?: string) => void;
};

export const RoutinesContext = createContext<RoutinesAccess>({ available: false, list: [], ideas: [], sources: null, openPage: () => {}, edit: () => {}, create: () => {} });

export function useRoutines(): RoutinesAccess {
  return useContext(RoutinesContext);
}

export function useRoutine(key: string | undefined): Routine | undefined {
  const { list } = useRoutines();
  return key ? list.find((r) => r.key === key) : undefined;
}

/** La liste des routines et la disponibilité, suivies en direct (pour App). */
export function useRoutineList(): { available: boolean; list: Routine[]; ideas: RoutineIdea[]; sources: RoutineSources | null } {
  const [list, setList] = useState<Routine[]>([]);
  const [ideas, setIdeas] = useState<RoutineIdea[]>([]);
  const [available, setAvailable] = useState(false);
  const [sources, setSources] = useState<RoutineSources | null>(null);
  useEffect(() => {
    const refresh = () => {
      void window.orion.routines.available().then(setAvailable, () => setAvailable(false));
      void window.orion.routines.sources().then(setSources, () => setSources(null));
      void window.orion.routines.list().then(setList, () => {});
      void window.orion.routines.ideas().then(setIdeas, () => {});
    };
    refresh();
    const offRoutines = window.orion.onRoutines((next) => {
      setList(next);
      setAvailable(true);
    });
    const offIdeas = window.orion.onIdeas(setIdeas);
    // Le serveur vient d'annoncer ce qu'il sait faire (connexion, mise à jour du service).
    const offSync = window.orion.onSync(() => refresh());
    return () => {
      offRoutines();
      offIdeas();
      offSync();
    };
  }, []);
  return useMemo(() => ({ available, list, ideas, sources }), [available, list, ideas, sources]);
}

/** Le Mac n'écoute plus les messages depuis 24 heures : à regarder. */
const SILENT_LOOK_MS = 24 * 3600_000;

/**
 * À regarder : le dernier passage a échoué, ou des passages ont été manqués ; pour une routine sur événement, mise en
 * pause toute seule, ou dont le Mac n'écoute plus les messages depuis 24 heures.
 */
export function needsLook(r: Routine): boolean {
  if (r.trigger?.pausedReason === "loop") return true;
  if (r.trigger?.kind === "message" && r.state === "scheduled" && r.trigger.silentSince && Date.now() - r.trigger.silentSince > SILENT_LOOK_MS) return true;
  return r.state !== "completed" && (r.lastOutcome === "failed" || Boolean(r.missed?.count));
}
