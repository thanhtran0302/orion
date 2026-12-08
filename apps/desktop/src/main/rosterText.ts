/**
 * Les agents de l'utilisateur, tels qu'Orion les apprend à chaque tâche (persona.ts) : la liste de l'app est la seule à
 * jour. La mémoire générale du serveur (outil memory de Hermes) et les anciennes conversations gardent les agents
 * supprimés depuis : sans ce rappel, Orion les propose encore, seuls ou dans un groupe. Il retire alors leur nom de sa
 * mémoire lui-même. Rien ici ne touche au réseau : tout se teste (test/roster.test.ts).
 */
import type { Agent } from "../shared/types";

const FORGET =
  "If they're in your general memory, remove only what's about them with your memory tool, without touching the rest.";

/** Pour Orion, l'agent maître : les autres agents, et ce que valent les noms qu'il trouve ailleurs. */
export function rosterLine(others: readonly Pick<Agent, "name" | "role">[]): string {
  if (others.length === 0) {
    return `The user doesn't have any agent other than you yet. An agent that your memory or an old conversation mentions was deleted: don't suggest it anymore, alone or in a group. ${FORGET}`;
  }
  const list = others.map((a) => `${a.name} (${a.role || "no role"})`).join("; ");
  return `Existing agents: ${list}. This list is the only up-to-date one, it takes precedence over your memory and old conversations: an agent they mention that isn't in it was deleted by the user. Don't suggest it anymore, alone or in a group, and don't talk about it as one of their agents anymore. ${FORGET}`;
}

/** Pour les autres agents, après la liste de ceux qu'ils peuvent mentionner. */
export const CURRENT_ONLY = "This is the up-to-date list: an agent that your memory or an old conversation mentions and that isn't in it was deleted, don't mention it.";
