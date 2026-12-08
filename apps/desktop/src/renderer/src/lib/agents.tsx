import { createContext, useContext } from "react";
import type { Agent, AgentColor, ConversationSummary } from "@shared/types";

/** Agents connus de l'interface, disponibles partout sans les passer de composant en composant. */
export const AgentsContext = createContext<Agent[]>([]);

export function useAgents(): Agent[] {
  return useContext(AgentsContext);
}

export function useAgent(id: string | undefined): Agent | undefined {
  return useAgents().find((a) => a.id === id);
}

/** Demande confirmation avant de supprimer un agent, en disant ce qui part avec lui. */
export function confirmRemoveAgent(agent: Agent): boolean {
  const notes = ["Its conversations will be erased on all your devices, and the agent will leave its groups."];
  if (agent.engine) notes.push(`Its profile “${agent.engine.profile}” stays on the server.`);
  return confirm(`Delete ${agent.name}? ${notes.join(" ")}`);
}

/** Un groupe, tel que les @mentions s'en servent : son nom et ses membres. */
export type Group = Pick<ConversationSummary, "id" | "title" | "agentIds">;

/** Groupes connus de l'interface, comme les agents. */
export const GroupsContext = createContext<Group[]>([]);

export function useGroups(): Group[] {
  return useContext(GroupsContext);
}

/** Les membres d'un groupe qui existent encore. */
export function groupMembers(group: Group, agents: Agent[]): Agent[] {
  return group.agentIds.map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => Boolean(a));
}

/**
 * Couleur de la mascotte de chaque agent. L'orange est à toi (Bételgeuse : tes messages, tes boutons) : la couleur
 * enregistrée « orange » s'affiche en turquoise, pour qu'un agent ne se confonde pas avec tes messages. La clé reste
 * « orange » : les agents déjà créés, les fichiers d'équipe et les versions plus anciennes de l'app la connaissent.
 */
export const AGENT_HEX: Record<AgentColor, string> = {
  violet: "#7b61ff",
  blue: "#2f80ff",
  orange: "#06b6d4",
  green: "#12b76a",
  pink: "#f43f6b",
  amber: "#ffa31a",
};

/** Pastilles du sélecteur de couleur. */
export const COLOR_GRADIENTS: Record<AgentColor, string> = AGENT_HEX;

export const COLOR_NAMES: Record<AgentColor, string> = {
  violet: "Nebula",
  blue: "Rigel",
  orange: "Comet",
  green: "Aurora",
  pink: "Coral",
  amber: "Amber",
};

/** Prénom court, pour les @mentions (« Léa » pour « Léa Martin »). */
export function mentionName(agent: Agent): string {
  return agent.name.split(" ")[0];
}
