/**
 * Suivre un run de Hermes jusqu'à sa fin (runs.ts pour les réponses, aside.ts pour la question à côté). À part, sans
 * Electron, pour être testé.
 */
import type { HermesClient, HermesEvent, HermesRun } from "./hermes";

const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
const POLL_MS = 2500;

/** Hermes ne connaît plus le run : il a redémarré sans le garder, ou le run est fini depuis plus d'une heure. */
export const FORGOTTEN = "Interrompu : l'agent de ton serveur a redémarré et a perdu cette réponse. Réessaie.";

/**
 * Suit un run jusqu'à sa fin, ou jusqu'à `signal` : le flux d'événements en direct, et l'état toutes les 2,5 s (`onState`),
 * qui rattrape les approbations et les questions en attente, et la fin si le flux a coupé. Un run que Hermes ne connaît
 * plus finit en `run.failed` (FORGOTTEN) au lieu d'être attendu pour toujours, de même qu'un run dont la clé est refusée
 * (le message du refus). `onEvent` renvoie true quand le run est
 * fini : rien ne lui arrive ensuite.
 */
export async function followRun(
  client: Pick<HermesClient, "events" | "getRun">,
  runId: string,
  signal: AbortSignal,
  onEvent: (event: HermesEvent) => boolean,
  onState?: (run: HermesRun) => void,
  pollMs = POLL_MS,
): Promise<void> {
  let done = false;
  let wake: () => void = () => {};
  const finished = new Promise<void>((resolve) => (wake = resolve));
  const take = (event: HermesEvent) => {
    if (done) return;
    if (onEvent(event)) {
      done = true;
      wake();
    }
  };

  // Flux d'événements en direct.
  const stream = (async () => {
    for await (const event of client.events(runId, signal)) {
      take(event);
      if (done) break;
    }
  })().catch(() => {
    /* coupure du flux : le suivi par état prend le relais */
  });

  // Suivi de l'état.
  let unknown = 0;
  while (!done && !signal.aborted) {
    await Promise.race([finished, new Promise((r) => setTimeout(r, pollMs))]);
    if (done || signal.aborted) break;
    let run: HermesRun;
    try {
      run = await client.getRun(runId);
    } catch (e) {
      // Inconnu deux fois de suite (une HermesError 404, et pas seulement l'instant où un run tout juste parti n'est pas
      // encore inscrit) : Hermes l'a perdu. Refusé deux fois de suite (401, 403 : cet appareil déconnecté, sa clé retirée) :
      // cette clé ne le suivra plus, la réponse finit en échec avec le refus, au lieu de rester « en cours » à relire
      // toutes les 2,5 s. Une autre erreur (réseau, serveur qui redémarre) : on réessaie.
      const status = (e as { status?: unknown } | null)?.status;
      if ((status === 404 || status === 401 || status === 403) && ++unknown >= 2) take({ event: "run.failed", error: status === 404 ? FORGOTTEN : (e as Error).message });
      continue;
    }
    unknown = 0;
    onState?.(run);
    if (run.status && TERMINAL.has(run.status)) {
      await Promise.race([stream, new Promise((r) => setTimeout(r, 1500))]);
      take({ event: `run.${run.status}`, output: run.output, usage: run.usage, error: run.error, pending_steer: run.pending_steer });
    }
  }
}
