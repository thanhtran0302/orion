/**
 * L'écran « En cours » : ce qui travaille en ce moment dans toutes les conversations, d'après les messages de cet
 * appareil (la synchro y amène ce qui tourne ailleurs) : les agents qui écrivent leur réponse, les sous-tâches en
 * arrière-plan et les missions confiées entre agents (une ligne par mission, qui dit aussi ce que fait son fil), avec
 * celles finies depuis moins d'un jour.
 */
import type { Ongoing } from "../shared/types";
import { missionRows } from "../shared/missions";
import { allConversations } from "./conversations";

const RECENT_MS = 24 * 3600_000;

export function ongoing(): Ongoing[] {
  const recent = Date.now() - RECENT_MS;
  const conversations = allConversations();
  const { rows: list, threads } = missionRows(conversations, recent);
  for (const conversation of conversations) {
    for (const message of conversation.messages) {
      if (message.role !== "assistant") continue;
      const base = { conversationId: conversation.id, conversationTitle: conversation.title, messageId: message.id, ...(message.agentId ? { agentId: message.agentId } : {}) };
      // Le travail d'une mission en cours est déjà dans sa ligne.
      if (message.status === "running" && !threads.has(conversation.id)) {
        const approval = message.approvals?.some((a) => a.state === "pending");
        const question = message.questions?.some((q) => q.state === "pending");
        list.push({
          ...base,
          kind: "reply",
          startedAt: message.createdAt,
          ...(message.interim ? { doing: message.interim } : {}),
          ...(approval ? { waiting: "approval" } : question ? { waiting: "question" } : {}),
        });
      }
      for (const delegation of message.delegations ?? []) {
        const active = delegation.state === "running" || delegation.state === "stopping";
        if (active || (delegation.endedAt ?? 0) > recent) list.push({ ...base, kind: "tasks", startedAt: delegation.startedAt, delegation });
      }
    }
  }
  return list.sort((a, b) => b.startedAt - a.startedAt);
}
