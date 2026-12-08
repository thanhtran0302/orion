/**
 * Les attentes (ticket 12 ; apps/sync/src/waits.ts) : un agent qui attend une réponse par mail (une candidature, une
 * réclamation), ou une date (« relance-le lundi »), le dit d'un bloc ```orion-wait``` à la fin de sa réponse. L'app le
 * confie au service, avec la consigne et la session de l'agent, comme ses sous-tâches : le service surveille les mails
 * et relance l'agent dans cette conversation quand la réponse arrive, ou à la date dite. L'état revient sur la réponse
 * (`waits`), pour la ligne « J'attends… » et « Annuler ».
 */
import type { Agent, ChatMessage, Conversation, WaitState } from "../shared/types";
import { listAgents } from "./agents";
import { fetchService, serviceHas } from "./sync";
import { waitBlocks } from "../shared/waits";

type Publish = (conversation: Conversation, message: ChatMessage) => void;

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetchService(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(data.error?.message ?? "Cette attente n'a pas pu être confiée au serveur.");
  return data;
}

/**
 * Confie au service les attentes d'une réponse finie. `instructions` : la consigne de l'agent, pour le relancer tel
 * qu'il est. Sans le service (ou un service d'avant 0.25.0), rien : le bloc reste une simple ligne.
 */
export async function noticeWaits(conversation: Conversation, reply: ChatMessage, speaker: Agent | undefined, sessionId: string, instructions: string, publish: Publish): Promise<void> {
  if (!serviceHas("waits") || reply.status !== "done") return;
  const blocks = waitBlocks(reply.text);
  if (blocks.length === 0) return;
  let waits: WaitState[] | undefined;
  for (const [i, wait] of blocks.entries()) {
    try {
      ({ waits } = await post<{ waits: WaitState[] }>("/waits", {
        id: `${reply.id}:${i}`,
        conversationId: conversation.id,
        messageId: reply.id,
        kind: conversation.kind,
        title: conversation.title,
        sessionId,
        agent: { ...(speaker ? { id: speaker.id } : {}), name: speaker?.name ?? "Orion", instructions, ...(speaker?.engine?.profile ? { profile: speaker.engine.profile } : {}) },
        names: listAgents().map(({ id, name }) => ({ id, name })),
        wait,
      }));
    } catch (e) {
      console.error(`Attente de la réponse ${reply.id} :`, (e as Error).message);
    }
  }
  if (waits) {
    reply.waits = waits;
    publish(conversation, reply);
  }
}

/** « Annuler » : le service n'attend plus, et la ligne le dit. */
export async function cancelWait(conversation: Conversation, waitId: string, publish: Publish): Promise<void> {
  const messageId = waitId.split(":")[0];
  // Le « : » de l'identifiant reste tel quel : un service d'avant 0.49.2 refuse sa forme encodée (`%3A`), et répondait 404.
  const { waits } = await post<{ waits: WaitState[] }>(`/waits/${encodeURIComponent(waitId).replace(/%3A/gi, ":")}/cancel`, {});
  const reply = conversation.messages.find((m) => m.id === messageId);
  if (reply) {
    reply.waits = waits;
    publish(conversation, reply);
  }
}
