import { useEffect, useState } from "react";
import type { Delegation } from "@shared/types";
import { hidePaths } from "@shared/paths";
import { duration } from "./format";

export function isActive(d: Delegation | undefined): boolean {
  return d?.state === "running" || d?.state === "stopping";
}

/** Le titre d'une sous-tâche : la première phrase de ce que l'agent lui a demandé (le détail est pour elle), sans chemin de fichier. */
export function goalTitle(goal: string): string {
  const flat = hidePaths(goal.replace(/\s+/g, " ").trim());
  const first = flat.split(/(?<=[.!?])\s|\s:\s/)[0] ?? flat;
  return first.length > 160 ? `${first.slice(0, 158).trimEnd()}…` : first;
}

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? "s" : ""}`;

/** Où en sont ces sous-tâches, en quelques mots : « 4 sous-tâches en cours », « Sous-tâches arrêtées »… */
export function delegationTitle(d: Delegation): string {
  const n = d.tasks.length;
  switch (d.state) {
    case "running":
      return `${plural(n, "sous-tâche")} en cours`;
    case "stopping":
      return "Arrêt des sous-tâches…";
    case "done": {
      const failed = d.tasks.filter((t) => t.status === "error").length;
      return `${plural(n, "sous-tâche")} ${n > 1 ? "terminées" : "terminée"}${failed ? ` · ${failed} sans succès` : ""}`;
    }
    case "stopped":
      return n > 1 ? "Sous-tâches arrêtées" : "Sous-tâche arrêtée";
    case "lost":
      return "Sous-tâches sans nouvelles";
  }
}

/** Depuis combien de temps elles tournent, ou combien de temps elles ont pris. */
export function delegationTime(d: Delegation, now: number): string {
  return elapsed((d.endedAt ?? now) - d.startedAt);
}

/** Un chrono à la seconde : « 12 s », « 1 min 05 s », « 1 h 20 min ». */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} min`;
}

/** La durée d'une sous-tâche finie, comme les étapes de l'agent. */
export function taskTime(seconds: number): string {
  return duration(Math.round(seconds * 1000));
}

/** L'heure qui avance chaque seconde, tant que `active` (un chrono à l'écran). */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}
