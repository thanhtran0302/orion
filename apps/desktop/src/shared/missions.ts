/** Les missions confiées entre agents (bloc ```orion-mission```, ticket 17) : ce que l'app lit dans une réponse. */
import type { ChatMessage, Conversation, Mission, Ongoing } from "./types";

export type MissionBlock = { to: string; mission: string; doneWhen?: string; why?: string };

/** Les blocs ```orion-mission``` finis d'une réponse, dans l'ordre (un bloc encore en cours d'écriture ne compte pas). */
export function missionBlocks(text: string): MissionBlock[] {
  const found: MissionBlock[] = [];
  for (const match of text.matchAll(/```orion-mission\s*\n([\s\S]*?)```/g)) {
    const block = missionBlock(match[1]);
    if (block) found.push(block);
  }
  return found;
}

export function missionBlock(json: string): MissionBlock | null {
  let raw: { to?: unknown; mission?: unknown; done_when?: unknown; why?: unknown };
  try {
    raw = JSON.parse(json) as typeof raw;
  } catch {
    return null;
  }
  const to = typeof raw.to === "string" ? raw.to.trim() : "";
  const mission = typeof raw.mission === "string" ? raw.mission.trim() : "";
  if (!to || !mission) return null;
  return {
    to,
    mission: mission.slice(0, 4000),
    ...(typeof raw.done_when === "string" && raw.done_when.trim() ? { doneWhen: raw.done_when.trim().slice(0, 1000) } : {}),
    ...(typeof raw.why === "string" && raw.why.trim() ? { why: raw.why.trim().slice(0, 200) } : {}),
  };
}

/** Une réponse de groupe dont les missions partent encore : finie depuis moins de 30 minutes. */
export const GROUP_MISSIONS_FRESH_MS = 30 * 60_000;

/**
 * Une réponse de groupe menée par le service, qui vient de finir (main/missions.ts, par la synchro) : ses missions sont-
 * elles à confier d'ici ? Celle d'un membre, avec des blocs ```orion-mission```, pas encore confiées par un autre
 * appareil, et récente : un appareil qui découvre un vieil historique ne relance rien.
 */
export function groupMissionsDue(conversation: Pick<Conversation, "kind" | "agentIds">, reply: ChatMessage, now: number): boolean {
  if (conversation.kind !== "group" || reply.role !== "assistant" || reply.status !== "done" || !reply.agentId) return false;
  if (!conversation.agentIds.includes(reply.agentId) || reply.missions?.length) return false;
  if (now - (reply.createdAt + (reply.durationMs ?? 0)) > GROUP_MISSIONS_FRESH_MS) return false;
  return missionBlocks(reply.text).length > 0;
}

/** Une mission qui n'est pas finie : son destinataire y travaille, ou attend ta réponse à sa question. */
export function missionActive(mission: Pick<Mission, "state">): boolean {
  return mission.state === "running" || mission.state === "needs_input";
}

/**
 * Les lignes des missions de l'écran « En cours » (main/ongoing.ts) : une par mission en cours, ou finie depuis moins
 * d'un jour (après `since`), avec ce que fait son fil : ce qu'annonce la réponse en cours du destinataire, un feu vert
 * ou une question attendus, ou ta réponse à sa question. `threads` : les fils des missions en cours, dont la réponse en
 * cours est déjà dans la ligne de la mission.
 */
export function missionRows(conversations: Conversation[], since: number): { rows: Ongoing[]; threads: Set<string> } {
  const byId = new Map(conversations.map((c) => [c.id, c]));
  const rows: Ongoing[] = [];
  const threads = new Set<string>();
  for (const conversation of conversations) {
    if (conversation.mission) continue;
    for (const message of conversation.messages) {
      for (const mission of message.missions ?? []) {
        if (mission.state === "refused") continue;
        const active = missionActive(mission);
        if (!active && (mission.endedAt ?? 0) <= since) continue;
        const thread = mission.threadId ? byId.get(mission.threadId) : undefined;
        if (active && thread) threads.add(thread.id);
        const working = active ? thread?.messages.findLast((m) => m.role === "assistant" && m.status === "running") : undefined;
        const approval = working?.approvals?.some((a) => a.state === "pending");
        const question = working?.questions?.some((q) => q.state === "pending");
        const waiting = mission.state === "needs_input" ? "answer" : approval ? "approval" : question ? "question" : undefined;
        rows.push({
          conversationId: mission.threadId ?? conversation.id,
          conversationTitle: conversation.title,
          messageId: message.id,
          agentId: mission.to,
          kind: "mission",
          startedAt: mission.startedAt,
          mission,
          ...(working?.interim ? { doing: working.interim } : {}),
          ...(waiting ? { waiting } : {}),
        });
      }
    }
  }
  return { rows, threads };
}

/**
 * La mission dont ce fil attend ta réponse (`needs_input`), et la réponse qui la porte : ce que tu y écris lui répond
 * (main/missions.ts). Sinon undefined : le fil est une conversation comme une autre.
 */
export function waitingMission(thread: Pick<Conversation, "mission">, find: (conversationId: string) => Conversation | undefined): { message: ChatMessage; mission: Mission } | undefined {
  const link = thread.mission;
  if (!link) return undefined;
  const message = find(link.parentConversationId)?.messages.find((m) => m.id === link.parentMessageId);
  const mission = message?.missions?.find((m) => m.id === link.id);
  return message && mission?.state === "needs_input" ? { message, mission } : undefined;
}
