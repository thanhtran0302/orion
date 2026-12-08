/**
 * Les agents de l'utilisateur, tels qu'Orion les apprend à chaque tâche (persona.ts) : la liste de l'app est la seule à
 * jour. La mémoire générale du serveur (outil memory de Hermes) et les anciennes conversations gardent les agents
 * supprimés depuis : sans ce rappel, Orion les propose encore, seuls ou dans un groupe. Il retire alors leur nom de sa
 * mémoire lui-même. Rien ici ne touche au réseau : tout se teste (test/roster.test.ts).
 */
import type { Agent } from "../shared/types";

const FORGET =
  "S'il est dans ta mémoire générale, retire seulement ce qui parle de lui avec ton outil memory, sans toucher au reste.";

/** Pour Orion, l'agent maître : les autres agents, et ce que valent les noms qu'il trouve ailleurs. */
export function rosterLine(others: readonly Pick<Agent, "name" | "role">[]): string {
  if (others.length === 0) {
    return `L'utilisateur n'a pas encore d'autre agent que toi. Un agent que ta mémoire ou une ancienne conversation citerait a été supprimé : ne le propose plus, ni seul ni dans un groupe. ${FORGET}`;
  }
  const list = others.map((a) => `${a.name} (${a.role || "sans rôle"})`).join(" ; ");
  return `Agents existants : ${list}. Cette liste est la seule à jour, elle passe avant ta mémoire et les anciennes conversations : un agent qu'elles citent et qui n'y est pas a été supprimé par l'utilisateur. Ne le propose plus, ni seul ni dans un groupe, et ne parle plus de lui comme d'un de ses agents. ${FORGET}`;
}

/** Pour les autres agents, après la liste de ceux qu'ils peuvent mentionner. */
export const CURRENT_ONLY = "C'est la liste à jour : un agent que ta mémoire ou une ancienne conversation cite et qui n'y est pas a été supprimé, ne le mentionne pas.";
