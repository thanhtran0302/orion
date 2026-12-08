/**
 * La mémoire de l'agent, pour la fiche d'Orion (ou d'un agent à profil dédié) dans les apps : ses notes
 * (`memories/MEMORY.md`) et ce qu'il sait de l'utilisateur (`USER.md`), entrées séparées par « \n§\n ».
 *
 * Le service les lit par le tableau de bord de Hermes (`GET /api/fs/download`, comme les comptes rendus des tâches
 * planifiées), dans le dossier du profil : en moins d'une seconde, sans faire travailler l'agent. Avant, l'app lui
 * faisait lancer une commande dans son terminal, qui ne voit plus ces fichiers depuis le bac à sable (deploy/verrou.sh).
 * Les changements passent toujours par l'outil `memory` de l'agent, qui verrouille et vérifie les fichiers.
 */
import { dashboardAvailable, DashboardError, memoryDir, readText } from "./hermes/dashboard.ts";

export type Memory = { memory: string; user: string };

export class MemoryError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Le service lit la mémoire : il a le tableau de bord de Hermes. */
export function memoryAvailable(): boolean {
  return dashboardAvailable();
}

/** La mémoire de l'agent par défaut, ou d'un profil dédié. Un fichier qui n'existe pas encore est une mémoire vide. */
export async function readMemory(profile?: string): Promise<Memory> {
  let dir: string;
  try {
    dir = await memoryDir(profile ?? "");
  } catch (e) {
    if (e instanceof DashboardError || e instanceof TypeError) throw new MemoryError(503, "La mémoire est momentanément indisponible.");
    throw new MemoryError(404, "Ce profil n'existe pas sur le serveur.");
  }
  const read = async (file: string): Promise<string> => {
    try {
      return (await readText(`${dir}/${file}`, profile || undefined)).replace(/^﻿/, "");
    } catch (e) {
      if (e instanceof DashboardError && e.status === 404) return "";
      throw new MemoryError(503, "La mémoire est momentanément indisponible.");
    }
  };
  const [memory, user] = await Promise.all([read("MEMORY.md"), read("USER.md")]);
  return { memory, user };
}
