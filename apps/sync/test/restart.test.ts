/**
 * Arrêter et redémarrer le service pendant un tour de groupe : un arrêt normal (SIGTERM, `systemctl restart`) laisse
 * le tour finir ; au-delà du délai, ou après un arrêt brutal, la réponse est marquée interrompue.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { bench, group, messages, replies, turn, userMessage, waitMessages, type Bench } from "./bench.ts";

const RESTARTED = /Le service du serveur a redémarré pendant la réponse/;

describe("redémarrer pendant un tour", () => {
  let b: Bench;
  before(async () => (b = await bench({ DRAIN_MS: "20000" })));
  after(() => b.close());

  it("un arrêt normal laisse le tour finir, et refuse les nouveaux tours", async () => {
    const c = group();
    await turn(b, c, userMessage("Quel budget ? Réfléchis lentement"));
    await waitMessages(b, c.id, (l) => l[1]?.deliberation?.[0]?.status === "running");
    b.signal("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));

    const refused = await turn(b, group(), userMessage("Un autre tour"));
    assert.equal(refused.status, 503);
    assert.match(refused.data.error.message, /redémarre/);
    // La synchro continue pendant ce temps : les appareils voient la fin du tour.
    assert.equal((await b.call("/changes?since=0")).status, 200);

    assert.equal(await b.exited(), 0);
    assert.match(b.logs(), /1 tour\(s\) de groupe en cours/);
    await b.start();
    const [, reply] = await messages(b, c.id);
    assert.equal(reply.status, "done");
    assert.match(reply.text, /^Réponse avec l'apport du groupe/);
  });

  it("un arrêt brutal : au démarrage suivant, la réponse est marquée interrompue", async () => {
    const c = group();
    await turn(b, c, userMessage("Quel budget ? Réfléchis lentement"));
    await waitMessages(b, c.id, (l) => l[1]?.deliberation?.[0]?.status === "running");
    await b.stop("SIGKILL");
    await b.start();
    const [mine, reply] = await messages(b, c.id);
    assert.equal(mine.triage.state, "done");
    assert.equal(reply.status, "error");
    assert.match(reply.error, RESTARTED);
    assert.equal(reply.interim, undefined);
    assert.ok(reply.deliberation.every((d: { status: string }) => d.status !== "running"));
  });

  it("un second signal arrête tout de suite, en arrêtant aussi le run sur Hermes", async () => {
    const c = group();
    await turn(b, c, userMessage("@Marc réponds avec patience"), ["marc"]);
    await waitMessages(b, c.id, (l) => l[1]?.runId !== undefined);
    const runId = (await messages(b, c.id))[1].runId;
    b.signal("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    b.signal("SIGTERM");
    assert.equal(await b.exited(), 0);
    assert.ok(b.hermes.stops.includes(runId), `arrêts reçus : ${JSON.stringify(b.hermes.stops)}, run : ${runId}\n${b.logs()}`);
    await b.start();
    const [, reply] = await messages(b, c.id);
    assert.equal(reply.status, "error");
    assert.match(reply.error, RESTARTED);
  });
});

describe("délai d'arrêt dépassé", () => {
  let b: Bench;
  before(async () => (b = await bench({ DRAIN_MS: "1000" })));
  after(() => b.close());

  it("les tours qui restent s'arrêtent, marqués interrompus, et le service s'arrête", async () => {
    const c = group();
    await turn(b, c, userMessage("@Marc réponds avec patience"), ["marc"]);
    await waitMessages(b, c.id, (l) => l[1]?.runId !== undefined);
    const started = Date.now();
    assert.equal(await b.stop("SIGTERM"), 0);
    assert.ok(Date.now() - started < 8000, "pas d'attente au-delà du délai");
    assert.match(b.logs(), /Délai dépassé/);
    await b.start();
    const list = await messages(b, c.id);
    assert.equal(replies(list).length, 1);
    assert.equal(list[1].status, "error");
    assert.match(list[1].error, RESTARTED);
    assert.equal(b.hermes.stops.length, 1, "le run Hermes est arrêté, pas laissé orphelin");
  });
});
