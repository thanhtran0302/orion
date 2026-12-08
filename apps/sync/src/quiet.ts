/**
 * Une courte tâche de l'agent par défaut, pour le service lui-même (le rêve de nuit, le carnet d'erreurs, les brouillons
 * du brief) : une session jetable, une consigne qui interdit les outils, quelques minutes au plus. La session est
 * supprimée ensuite.
 *
 * `/v1/runs`, tel qu'Orion le connaît (hermes/api.ts), n'a pas de réglage pour lancer un run sans outils : la consigne
 * les interdit. Avec `noTools`, le service le vérifie en plus : au premier outil ou sous-tâche, la tâche s'arrête, et
 * sa réponse ne compte pas (pour une tâche qui lit un texte venu de dehors, comme un mail).
 */
import { randomUUID } from "node:crypto";
import { keyFor } from "./auth.ts";
import { Hermes, HERMES_URL } from "./hermes/api.ts";

const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
const ACTS = (event: string) => event === "tool.started" || event.startsWith("subagent.");

/**
 * Ce que la tâche a répondu, ou null : un échec, une question ou une approbation en attente, trop long, ou (avec
 * `noTools`) un outil lancé. Lève une erreur si elle n'a pas pu partir (Hermes injoignable, trop occupé).
 */
export async function quietRun(text: string, instructions: string, prefix: string, waitMs: number, options: { noTools?: boolean } = {}): Promise<unknown> {
  const client = new Hermes(HERMES_URL, await keyFor(undefined));
  const session = `${prefix}-${randomUUID().slice(0, 8)}`;
  const watch = new AbortController();
  let acted = false;
  try {
    const run = await client.createRun({ text }, session, randomUUID(), instructions);
    const runId = run.run_id;
    if (!runId) return null;
    if (options.noTools) {
      void (async () => {
        for await (const e of client.events(runId, watch.signal)) {
          if (!ACTS(e.event)) continue;
          acted = true;
          await client.stop(runId);
          return;
        }
      })().catch(() => {
        /* le flux coupé : la session dira, à la fin, si un outil a tourné */
      });
    }
    const deadline = Date.now() + waitMs;
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
      if (acted) return null;
      const state = await client.getRun(runId);
      if (state.status && TERMINAL.has(state.status)) {
        if (state.status !== "completed" || acted) return null;
        // Un outil passé entre les mailles du flux : la session le garde.
        if (options.noTools && (await client.sessionMessages(session, 50)).some((m) => m.role === "tool" || m.tool_name)) return null;
        return state.output;
      }
      if (state.pending_controls?.length || Date.now() > deadline) {
        await client.stop(runId);
        return null;
      }
    }
  } finally {
    watch.abort();
    setTimeout(() => void client.deleteSession(session).catch(() => {}), 3000);
  }
}

/**
 * La réponse se lit-elle comme du JSON (le premier « { » jusqu'au dernier « } ») ? Une réponse vide ou illisible ne
 * vaut pas « rien à proposer » : la tâche n'a pas fait son travail, et ce qu'elle devait relire doit l'être la nuit
 * suivante (mails marqués lus, curseur du rêve avancé : sinon ils ne revenaient jamais).
 */
export function readableAnswer(output: unknown): boolean {
  const text = typeof output === "string" ? output : JSON.stringify(output ?? "");
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) return false;
  try {
    const raw: unknown = JSON.parse(match[0]);
    return typeof raw === "object" && raw !== null && !Array.isArray(raw);
  } catch {
    return false;
  }
}
