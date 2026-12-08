/**
 * Tâche discrète : Orion fait lancer une commande à l'agent, hors de toute conversation, puis lit le résultat exact
 * des outils par l'API des sessions (rien n'est recopié par le modèle). La session temporaire est supprimée ensuite.
 * Sert à la mémoire (`memory.ts`) et aux applications connectées (`apps.ts`) : Hermes n'a pas d'API pour ça.
 */
import { randomUUID } from "node:crypto";
import type { HermesClient, SessionMessage } from "./hermes";

const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
/** Si l'agent est déjà occupé par une conversation, la tâche peut attendre son tour un moment. */
const WAIT_MS = 240_000;

/** Une tâche courte, hors de toute conversation : la session est supprimée ensuite. Renvoie les messages de la session. */
export async function quietTask(client: HermesClient, task: string): Promise<SessionMessage[]> {
  const session = `orion-tache-${randomUUID().slice(0, 8)}`;
  const text = `Technical task for the Orion app, invisible to the user: do exactly what is asked, nothing else, then reply only OK.\n\n${task}`;
  try {
    const run = await client.createRun({ text }, session, randomUUID());
    if (!run.run_id) throw new Error("The server didn't start the task.");
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      const state = await client.getRun(run.run_id);
      if (state.status && TERMINAL.has(state.status)) {
        if (state.status !== "completed") throw new Error("The agent couldn't finish. Try again in a moment.");
        break;
      }
      if (state.pending_controls?.length || Date.now() > deadline) {
        await client.stop(run.run_id).catch(() => {});
        throw new Error(
          state.pending_controls?.length
            ? "The agent is asking for permission for this. Try again from a conversation."
            : "The agent is very busy right now (another task is probably running). Try again in a moment.",
        );
      }
    }
    return await client.sessionMessages(session);
  } finally {
    // Un peu plus tard : une tâche qu'on vient d'arrêter ne se supprime pas tout de suite.
    setTimeout(() => void client.deleteSession(session).catch(() => {}), 3000);
  }
}


/** La sortie d'un résultat d'outil : celle du terminal est elle-même en JSON ({"output": …}). */
export function toolOutput(content: unknown): string {
  const text = String(content ?? "");
  const wrapped = json(text) as { output?: unknown } | null;
  return typeof wrapped?.output === "string" ? wrapped.output : text;
}

/** Le JSON imprimé entre deux marqueurs par une commande, dans les résultats d'outils (le plus récent d'abord). */
export function markedJson(messages: SessionMessage[], begin: string, end: string): unknown {
  for (const message of messages.toReversed()) {
    if (message.role !== "tool") continue;
    const output = toolOutput(message.content);
    const start = output.indexOf(begin);
    const stop = output.indexOf(end, start);
    if (start < 0 || stop < 0) continue;
    const data = json(output.slice(start + begin.length, stop));
    if (data) return data;
  }
  return null;
}

export function json(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
