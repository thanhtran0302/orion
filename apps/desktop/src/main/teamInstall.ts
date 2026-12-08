/**
 * Installer une équipe (ticket 18), sans Electron : main/teams.ts donne les vraies fonctions, les tests des fausses.
 *
 * Un fichier n'est pas fiable : l'installation ne fait qu'ajouter, et fixe elle-même tout ce qui donne un droit. Les
 * agents n'ont jamais de profil dédié ni de clé ; venus d'un fichier, ils partent sur « Me demander avant d'agir ». Les
 * routines sont créées puis mises en pause, jamais actives. Aucune application n'est connectée. Une étape qui échoue
 * retire tout ce qui a été créé.
 */
import { MASTER_ID, type Agent, type AgentInput, type Conversation, type GroupInput, type Routine, type RoutineInput, type TeamInstall, type TeamNames } from "../shared/types";
import { freeName } from "../shared/teams";
import { routineSchedule, type TeamFile } from "../shared/teamFile";

export type InstallDeps = {
  agentTaken(name: string): boolean;
  groupTaken(name: string): boolean;
  createAgent(input: AgentInput, extra: Pick<Agent, "template" | "trust">): Promise<Agent>;
  /** Retire l'agent, ses conversations et sa mémoire (comme « Supprimer l'agent »). */
  removeAgent(id: string): void;
  createGroup(input: GroupInput, extra: Pick<Conversation, "template">): Conversation;
  /** Une conversation pour les routines d'un agent, quand le fichier n'a pas de groupe. */
  createConversation(agentId: string): Conversation;
  removeConversation(id: string): void;
  routinesAvailable(): boolean;
  /** Le service ne crée une routine que pour une conversation et un agent qu'il connaît déjà : on les lui envoie d'abord. */
  beforeRoutines(): Promise<unknown>;
  createRoutine(input: RoutineInput): Promise<Routine | null>;
  pauseRoutine(key: string): Promise<void>;
  removeRoutine(key: string): Promise<void>;
};

/** Les prénoms et le nom de groupe que l'équipe aura ici : « Nina 2 » si une Nina existe déjà. */
export function teamNames(team: TeamFile, deps: Pick<InstallDeps, "agentTaken" | "groupTaken">): TeamNames {
  const chosen = new Set<string>();
  const agents: Record<string, string> = {};
  for (const a of team.agents) {
    const name = freeName(a.name, (n) => deps.agentTaken(n) || chosen.has(n.toLowerCase()), 32);
    chosen.add(name.toLowerCase());
    agents[a.key] = name;
  }
  return { agents, group: team.group ? freeName(team.group.name, (n) => deps.groupTaken(n), 40) : null };
}

/** `imported` : un fichier choisi par l'utilisateur, pas une équipe de la galerie. */
export async function installTeamFile(team: TeamFile, imported: boolean, deps: InstallDeps): Promise<TeamInstall> {
  const names = teamNames(team, deps);
  const agents: Agent[] = [];
  const conversations: string[] = [];
  const routines: string[] = [];
  const trust: Pick<Agent, "trust"> = imported ? { trust: "ask" } : {};
  try {
    const ids = new Map<string, string>([["orion", MASTER_ID]]);
    for (const a of team.agents) {
      const agent = await deps.createAgent(
        { name: names.agents[a.key], role: a.role, instructions: a.instructions, color: a.color },
        { template: { id: team.id, release: team.release, key: a.key }, ...trust },
      );
      agents.push(agent);
      ids.set(a.key, agent.id);
    }
    let groupId: string | null = null;
    if (team.group && names.group) {
      const group = deps.createGroup(
        { name: names.group, agentIds: team.group.members.map((key) => ids.get(key)!), mode: team.group.mode, maxTurns: team.group.maxTurns, ...(team.brief ? { brief: team.brief } : {}) },
        { template: { id: team.id, release: team.release } },
      );
      groupId = group.id;
      conversations.push(group.id);
    }
    const available = deps.routinesAvailable();
    if (available && team.routines.length) {
      // Sans groupe : les routines d'un agent arrivent dans une conversation à lui.
      const direct = new Map<string, string>();
      const conversationFor = (agentId: string) => {
        if (groupId) return groupId;
        if (!direct.has(agentId)) {
          const conversation = deps.createConversation(agentId);
          conversations.push(conversation.id);
          direct.set(agentId, conversation.id);
        }
        return direct.get(agentId)!;
      };
      const planned = team.routines.map((r) => ({ r, agentId: ids.get(r.agent)! }));
      for (const { agentId } of planned) conversationFor(agentId);
      await deps.beforeRoutines();
      for (const { r, agentId } of planned) {
        const routine = await deps.createRoutine({ name: r.name, prompt: r.prompt, schedule: routineSchedule(r.schedule), conversationId: conversationFor(agentId), agentId });
        if (!routine) continue;
        routines.push(routine.key);
        await deps.pauseRoutine(routine.key);
      }
    }
    return { groupId, routines: routines.length, routinesLater: !available && team.routines.length > 0 };
  } catch (e) {
    for (const key of routines) await deps.removeRoutine(key).catch(() => {});
    for (const id of conversations) deps.removeConversation(id);
    for (const agent of agents) deps.removeAgent(agent.id);
    throw new Error(`L'équipe n'a pas pu être installée, rien n'a été gardé : ${(e as Error).message}`);
  }
}
