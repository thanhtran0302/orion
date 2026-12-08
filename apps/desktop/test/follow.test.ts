/**
 * Le suivi d'un run (src/main/follow.ts) : un run que Hermes ne connaît plus finit, au lieu d'être attendu pour
 * toujours ; une coupure du réseau, elle, ne fait rien abandonner. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FORGOTTEN, followRun } from "../src/main/follow.ts";
import type { HermesEvent, HermesRun } from "../src/main/hermes.ts";

/** Un faux client : pas de flux d'événements (il a coupé), et l'état que donne chaque lecture, dans l'ordre. */
function client(states: (HermesRun | { status: number } | Error)[]) {
  let polls = 0;
  return {
    polls: () => polls,
    async *events(): AsyncGenerator<HermesEvent> {
      throw new Error("flux coupé");
    },
    async getRun(): Promise<HermesRun> {
      const state = states[Math.min(polls++, states.length - 1)];
      if (state instanceof Error) throw state;
      if (typeof state.status === "number") throw Object.assign(new Error("Le serveur a répondu 404."), { status: state.status });
      return state as HermesRun;
    },
  };
}

async function follow(states: Parameters<typeof client>[0]) {
  const fake = client(states);
  const events: HermesEvent[] = [];
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 2000);
  await followRun(fake, "run-1", abort.signal, (e) => (events.push(e), e.event.startsWith("run.")), undefined, 5);
  clearTimeout(timer);
  return { events, polls: fake.polls(), aborted: abort.signal.aborted };
}

describe("le suivi d'un run", () => {
  it("un run que Hermes ne connaît plus finit en échec, avec une phrase simple", async () => {
    const { events, polls, aborted } = await follow([{ status: 404 }]);
    assert.equal(aborted, false, "le suivi s'arrête de lui-même");
    assert.equal(polls, 2, "deux réponses « inconnu » de suite");
    assert.deepEqual(events, [{ event: "run.failed", error: FORGOTTEN }]);
  });

  it("une clé refusée (appareil déconnecté) finit aussi le suivi, avec le refus, au lieu de relire pour toujours", async () => {
    const { events, polls, aborted } = await follow([{ status: 401 }]);
    assert.equal(aborted, false, "le suivi s'arrête de lui-même");
    assert.equal(polls, 2, "deux refus de suite");
    assert.deepEqual(events.map((e) => e.event), ["run.failed"]);
    assert.notEqual(events[0].error, FORGOTTEN);
    // Un seul refus, puis la clé passe : le suivi continue.
    assert.deepEqual((await follow([{ status: 403 }, { status: "running" }, { status: "completed", output: "Fait." }])).events.map((e) => e.event), ["run.completed"]);
  });

  it("un seul « inconnu » (le run tout juste parti) ne suffit pas", async () => {
    const { events } = await follow([{ status: 404 }, { status: "running" }, { status: 404 }, { status: "completed", output: "Fait." }]);
    assert.deepEqual(events.map((e) => e.event), ["run.completed"]);
    assert.equal(events[0].output, "Fait.");
  });

  it("le réseau coupé ne fait rien abandonner : la fin arrive au retour", async () => {
    const offline = new Error("fetch failed");
    const { events } = await follow([offline, offline, offline, offline, { status: "completed", output: "Fait." }]);
    assert.deepEqual(events.map((e) => e.event), ["run.completed"]);
  });

  it("un redémarrage de Hermes arrive tel quel (`interrupted`), distinct d'un Stop (`cancelled`)", async () => {
    assert.deepEqual((await follow([{ status: "interrupted" }])).events.map((e) => e.event), ["run.interrupted"]);
    assert.deepEqual((await follow([{ status: "cancelled" }])).events.map((e) => e.event), ["run.cancelled"]);
  });
});
