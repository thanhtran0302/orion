/**
 * Les sous-tâches que les agents lancent en arrière-plan (outil delegate_task de Hermes), côté app. Hermes les fait
 * tourner après la réponse, puis range leurs résultats dans la session de l'agent sans le relancer.
 * - Après une réponse menée ici (runs.ts), on lit la session : les sous-tâches lancées s'écrivent sur la réponse.
 * - Avec le service du serveur (fonction « delegations »), c'est lui qui les suit, relance l'agent à leur retour et
 *   les arrête (apps/sync/src/delegations.ts), même quand aucun appareil n'est ouvert. On les lui signale, puis on les
 *   lui rappelle régulièrement : il les oublie s'il redémarre.
 * - Sans lui, l'app les suit tant qu'elle tourne, et relance l'agent elle-même (`resume`, orchestrator.ts).
 * Arrêter : Hermes n'a pas de commande pour ça. Une courte tâche, invisible dans la conversation, demande à l'agent de
 * les arrêter ; leur retour (interrompu) ne relance personne.
 */
import { randomUUID } from "node:crypto";
import type { ChatMessage, Conversation, Delegation } from "../shared/types";
import { getAgent, listAgents } from "./agents";
import { getConversation, allConversations } from "./conversations";
import { completionIn, launchedIn, merge, stopText } from "./delegationText";
import type { HermesClient } from "./hermes";
import type { Connect, Publish } from "./runs";
import { callService, onServiceReady, serviceHas } from "./sync";

type Deps = {
  connect: Connect;
  publish: Publish;
  /** La consigne de l'agent qui a lancé les sous-tâches, là où il parle (`led` : un tour mené par le service). */
  instructions: (conversation: Conversation, agentId: string | undefined, led: boolean) => string;
  /** Sans le service : l'agent reprend la main ici, avec les résultats revenus à `since`. Renvoie sa réponse. */
  resume: (conversation: Conversation, agentId: string | undefined, since: number) => Promise<ChatMessage | undefined>;
};

const POLL_MS = 10_000;
/** Sans nouvelles au bout de 3 heures : on arrête de les attendre (comme le service). */
const MAX_MS = 3 * 3600_000;
const WINDOW = 40;
/** Le service oublie ce qu'il suit quand il redémarre : on le lui rappelle à ce rythme. */
const REMIND_MS = 2 * 60_000;
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);

let deps: Deps | null = null;
/** Ce que suit l'app elle-même (sans le service), par identifiant de sous-tâches. */
const local = new Map<string, AbortController>();
/** Quand on a signalé chaque suivi au service. */
const reminded = new Map<string, number>();

export function startDelegations(next: Deps): void {
  deps = next;
  // Le service vient d'être joint (ou a redémarré) : il reprend tout ce qui tourne encore.
  onServiceReady(() => {
    reminded.clear();
    trackDelegations();
  });
  // Laisse le temps à la synchro de joindre le service avant de décider qui suit quoi.
  setTimeout(trackDelegations, 15_000);
  setInterval(trackDelegations, 60_000);
}

/**
 * Après une réponse menée ici (runs.ts, `onRunEnded`) : les sous-tâches que l'agent a lancées en arrière-plan, lues
 * dans sa session, vont sur sa réponse, puis sont suivies. `since` : le début de la réponse.
 */
export async function noticeLaunches(client: HermesClient, conversation: Conversation, reply: ChatMessage, sessionId: string, since: number, publish: Publish): Promise<void> {
  if (!reply.tools?.some((t) => t.tool === "delegate_task")) return;
  let found: ReturnType<typeof launchedIn>;
  try {
    // L'horloge du Mac et celle du serveur peuvent différer : une minute de marge, les doublons sont écartés.
    found = launchedIn(await client.sessionMessages(sessionId, 60), since - 60_000);
  } catch (e) {
    console.error(`Sous-tâches de la réponse ${reply.id} :`, (e as Error).message);
    return;
  }
  const known = new Set((reply.delegations ?? []).map((d) => d.id));
  const fresh: Delegation[] = found
    .filter((d) => !known.has(d.id))
    .map((d) => ({ ...d, ...(reply.agentId ? { agentId: reply.agentId } : {}), sessionId, ...(reply.profile ? { profile: reply.profile } : {}), state: "running" }));
  if (fresh.length === 0) return;
  reply.delegations = [...(reply.delegations ?? []), ...fresh];
  publish(conversation, reply);
  trackDelegations();
}

/** Chaque sous-tâche encore en cours est suivie : par le service s'il sait le faire, sinon ici. */
export function trackDelegations(): void {
  if (!deps) return;
  for (const { conversation, message, delegation } of running()) {
    if (serviceHas("delegations")) {
      local.get(delegation.id)?.abort();
      if (Date.now() - (reminded.get(delegation.id) ?? 0) < REMIND_MS) continue;
      const request = watchRequest(conversation, message, delegation);
      reminded.set(delegation.id, Date.now());
      void callService("/delegations/watch", request).catch((e: Error) => {
        reminded.delete(delegation.id);
        console.error(`Suivi des sous-tâches par le serveur : ${e.message}`);
      });
    } else if (!local.has(delegation.id)) {
      const abort = new AbortController();
      local.set(delegation.id, abort);
      void followHere(conversation.id, message.id, delegation.id, abort.signal)
        .catch((e: Error) => console.error(`Sous-tâches ${delegation.id} :`, e.message))
        .finally(() => {
          if (local.get(delegation.id) === abort) local.delete(delegation.id);
        });
    }
  }
}

/** « Arrêter » : c'est l'agent qui arrête ses sous-tâches, en quelques secondes. */
export async function stopTasks(conversationId: string, messageId: string, delegationId: string): Promise<void> {
  if (!deps) return;
  const found = locate(conversationId, messageId, delegationId);
  if (!found || (found.delegation.state !== "running" && found.delegation.state !== "stopping")) return;
  const { conversation, message, delegation } = found;
  if (serviceHas("delegations")) {
    await callService("/delegations/stop", watchRequest(conversation, message, delegation));
    return;
  }
  delegation.state = "stopping";
  deps.publish(conversation, message);
  trackDelegations();
  await askToStop(deps.connect(delegation.profile), delegation, deps.instructions(conversation, delegation.agentId, false));
}

// ---------------------------------------------------------------- Sans le service

/** Lit la session de l'agent jusqu'au retour de ses sous-tâches, puis le relance (sauf arrêt demandé). */
async function followHere(conversationId: string, messageId: string, delegationId: string, signal: AbortSignal): Promise<void> {
  const d0 = deps!;
  for (;;) {
    await sleep(POLL_MS);
    if (signal.aborted) return;
    const found = locate(conversationId, messageId, delegationId);
    if (!found || (found.delegation.state !== "running" && found.delegation.state !== "stopping")) return;
    const { conversation, message, delegation: d } = found;
    if (Date.now() - d.startedAt > MAX_MS) {
      d.state = "lost";
      d.endedAt = Date.now();
      d0.publish(conversation, message);
      return;
    }
    let back: ReturnType<typeof completionIn>;
    try {
      const rows = await d0.connect(d.profile).sessionMessages(d.sessionId, WINDOW);
      back = completionIn(
        rows,
        d.id,
        d.tasks.map((t) => t.goal),
      );
    } catch {
      continue; // serveur injoignable un moment
    }
    if (!back || signal.aborted) continue;
    const changed = merge(d, back);
    if (!back.final) {
      if (changed) d0.publish(conversation, message);
      continue;
    }
    const stopped = d.state === "stopping";
    d.endedAt = back.at;
    d.state = stopped && d.tasks.some((t) => t.status === "stopped") ? "stopped" : "done";
    for (const task of d.tasks) if (task.status === "running") task.status = stopped ? "stopped" : "error";
    d0.publish(conversation, message);
    if (stopped) return;
    const reply = await d0.resume(conversation, d.agentId, back.at);
    if (reply) {
      d.followUp = reply.id;
      d0.publish(conversation, message);
    }
    return;
  }
}

async function askToStop(client: HermesClient, d: Delegation, instructions: string): Promise<void> {
  const run = await client.createRun({ text: stopText(d.id) }, d.sessionId, randomUUID(), instructions);
  if (!run.run_id) return;
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    await sleep(1500);
    const state = await client.getRun(run.run_id).catch(() => null);
    if (state?.status && TERMINAL.has(state.status)) return;
  }
  await client.stop(run.run_id).catch(() => {});
}

// ---------------------------------------------------------------- Où elles sont

type Found = { conversation: Conversation; message: ChatMessage; delegation: Delegation };

function* running(): Generator<Found> {
  for (const conversation of allConversations()) {
    for (const message of conversation.messages) {
      for (const delegation of message.delegations ?? []) {
        if (delegation.state === "running" || delegation.state === "stopping") yield { conversation, message, delegation };
      }
    }
  }
}

function locate(conversationId: string, messageId: string, delegationId: string): Found | undefined {
  const conversation = getConversation(conversationId);
  const message = conversation?.messages.find((m) => m.id === messageId);
  const delegation = message?.delegations?.find((d) => d.id === delegationId);
  return conversation && message && delegation ? { conversation, message, delegation } : undefined;
}

/** Ce que le service doit savoir pour suivre ces sous-tâches, puis relancer l'agent (apps/sync/src/delegations.ts). */
function watchRequest(conversation: Conversation, message: ChatMessage, delegation: Delegation): Record<string, unknown> {
  const agent = delegation.agentId ? getAgent(delegation.agentId) : undefined;
  // Un groupe : c'est le service qui mène ses tours, la relance aussi.
  const led = conversation.kind === "group" && serviceHas("groups");
  return {
    conversationId: conversation.id,
    messageId: message.id,
    kind: conversation.kind,
    title: conversation.title,
    agent: {
      ...(delegation.agentId ? { id: delegation.agentId } : {}),
      name: agent?.name ?? "Orion",
      instructions: deps!.instructions(conversation, delegation.agentId, led),
      // Un profil dédié : le service a sa clé.
      ...(delegation.profile ? { profile: delegation.profile } : {}),
    },
    names: listAgents().map(({ id, name }) => ({ id, name })),
    delegation,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
