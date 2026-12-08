/**
 * Les sous-tâches en arrière-plan (`src/delegations.ts`) : repérées après un tour de groupe ou signalées par une app,
 * suivies jusqu'à leur retour dans la session Hermes, puis l'agent relancé pour donner la suite ; ou arrêtées à la
 * demande. Le faux Hermes les simule (« délègue », voir `fake-hermes.ts`).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { bench, group, KEY, MEMBERS, messages, turn, userMessage, waitMessages, type Bench } from "./bench.ts";

let b: Bench;
before(async () => (b = await bench({ DELEGATIONS_POLL_MS: "200" })));
after(() => b.close());

const marc = MEMBERS.find((m) => m.id === "marc")!;
const delegationsOf = (list: any[]) => list.flatMap((m) => m.delegations ?? []);

/** Ce qu'une app envoie pour faire suivre (ou arrêter) les sous-tâches d'une réponse. */
function watch(conversationId: string, kind: "direct" | "group", messageId: string, delegation: any) {
  return { conversationId, messageId, kind, title: "Recherche", agent: { id: marc.id, name: marc.name, instructions: marc.instructions }, names: MEMBERS.map(({ id, name }) => ({ id, name })), delegation };
}

describe("dans un groupe mené par le service", () => {
  it("repérées après la réponse, suivies, puis l'agent reprend avec les résultats", async () => {
    const c = group();
    await turn(b, c, userMessage("@Marc délègue la recherche"), ["marc"]);
    const list = await waitMessages(b, c.id, (l) => l.some((m) => m.role === "assistant" && m.status === "done" && m.delegations));
    const reply = list.find((m) => m.delegations);
    assert.match(reply.text, /^C'est parti/);
    assert.equal(reply.delegations.length, 1);
    const [launched] = reply.delegations;
    assert.equal(launched.state, "running");
    assert.equal(launched.agentId, "marc");
    assert.equal(launched.sessionId, `${c.sessionId}-marc`);
    assert.deepEqual(
      launched.tasks.map((t: any) => [t.goal, t.status]),
      [
        ["Chercher A. Avec des détails.", "running"],
        ["Chercher B", "running"],
      ],
    );

    // Le retour : les tâches finies, puis la suite de Marc, dans sa session, avec le rappel des résultats.
    const done = await waitMessages(b, c.id, (l) => l.some((m) => m.text?.startsWith("Voici la synthèse") && m.status === "done"));
    const back = delegationsOf(done)[0];
    assert.equal(back.state, "done");
    assert.deepEqual(
      back.tasks.map((t: any) => [t.status, t.durationS]),
      [
        ["done", 12.5],
        ["done", 13.5],
      ],
    );
    assert.ok(back.endedAt >= back.startedAt);
    const followUp = done.find((m) => m.text?.startsWith("Voici la synthèse"));
    assert.equal(back.followUp, followUp.id);
    assert.equal(followUp.agentId, "marc");
    assert.equal(followUp.onServer, true);
    assert.ok(followUp.createdAt > reply.createdAt);
    const run = b.hermes.runs.findLast((r) => r.session === `${c.sessionId}-marc`)!;
    assert.match(run.input, /^\[Groupe « Week-end »\]/);
    assert.match(run.input, /sous-tâches que tu as lancées en arrière-plan sont terminées/);
    assert.match(run.input, /À toi, Marc : donne au groupe la suite/);
    assert.equal(run.instructions, "Tu es Marc.");
  });

  it("« Arrêter » : l'agent les arrête, et leur retour ne relance personne", async () => {
    const c = group();
    await turn(b, c, userMessage("@Marc délègue lentement la recherche"), ["marc"]);
    const list = await waitMessages(b, c.id, (l) => l.some((m) => m.status === "done" && m.delegations));
    const reply = list.find((m) => m.delegations);
    const res = await b.call("/delegations/stop", watch(c.id, "group", reply.id, reply.delegations[0]));
    assert.equal(res.status, 202);

    const stopped = await waitMessages(b, c.id, (l) => delegationsOf(l)[0]?.state === "stopped");
    assert.deepEqual(
      delegationsOf(stopped)[0].tasks.map((t: any) => t.status),
      ["stopped", "stopped"],
    );
    const stopRun = b.hermes.runs.findLast((r) => r.session === `${c.sessionId}-marc`)!;
    assert.match(stopRun.input, /^\[Orion\] L'utilisateur demande d'arrêter/);
    assert.match(stopRun.input, new RegExp(reply.delegations[0].id));
    await new Promise((r) => setTimeout(r, 1000));
    const after = await messages(b, c.id);
    assert.equal(after.filter((m) => m.role === "assistant").length, 1, "pas de relance");
    assert.equal(delegationsOf(after)[0].followUp, undefined);
  });
});

describe("dans une conversation directe menée par l'app", () => {
  /** L'app a lancé la réponse : la session a les sous-tâches, la réponse est écrite par la synchro. */
  async function launched(text: string) {
    const conversationId = randomUUID();
    const sessionId = `orion-${conversationId.slice(0, 8)}`;
    const before = b.hermes.delegations.length;
    const res = await fetch(`${b.hermes.url}/v1/runs`, {
      method: "POST",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ input: text, session_id: sessionId }),
    });
    assert.equal(res.status, 202);
    while (b.hermes.delegations.length === before) await new Promise((r) => setTimeout(r, 20));
    const d = b.hermes.delegations.at(-1)!;
    const now = Date.now();
    const delegation = { id: d.id, agentId: "marc", sessionId, tasks: d.goals.map((goal) => ({ goal, status: "running" })), state: "running", startedAt: now };
    const reply = { id: randomUUID(), role: "assistant", agentId: "marc", text: "C'est parti.", createdAt: now, status: "done", delegations: [delegation] };
    const conversation = { id: conversationId, kind: "direct", title: "Recherche", agentIds: ["marc"], sessionId, createdAt: now, updatedAt: now };
    await b.call("/changes", {
      device: "mac",
      changes: [
        { kind: "conversation", id: conversationId, data: conversation, at: now },
        { kind: "message", id: reply.id, parent: conversationId, data: reply, at: now },
      ],
    });
    return { conversationId, sessionId, reply, delegation };
  }

  it("le service les suit et mène lui-même la suite de l'agent", async () => {
    const { conversationId, sessionId, reply, delegation } = await launched("délègue la recherche");
    assert.equal((await b.call("/delegations/watch", watch(conversationId, "direct", reply.id, delegation))).status, 202);
    const list = await waitMessages(b, conversationId, (l) => l.some((m) => m.status === "done" && /Voici la synthèse/.test(m.text)));
    const followUp = list.find((m) => /Voici la synthèse/.test(m.text));
    assert.equal(followUp.onServer, true);
    assert.equal(followUp.agentId, "marc");
    assert.equal(delegationsOf(list)[0].followUp, followUp.id);
    const run = b.hermes.runs.findLast((r) => r.session === sessionId)!;
    assert.match(run.input, /^\(Les sous-tâches que tu as lancées/);
    assert.match(run.input, /Donne maintenant la suite/);

    // Une seconde demande (une app qui la renvoie) ne relance rien de plus.
    await b.call("/delegations/watch", watch(conversationId, "direct", reply.id, delegation));
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal((await messages(b, conversationId)).filter((m) => m.role === "assistant").length, 2);
  });

  it("pas de relance si l'agent a déjà répondu depuis le retour des résultats", async () => {
    const { conversationId, reply, delegation } = await launched("délègue la recherche");
    // Une réponse de Marc postérieure au retour : Hermes lui a déjà donné les résultats avec ce message-là.
    const later = { id: randomUUID(), role: "assistant", agentId: "marc", text: "J'ai les résultats.", createdAt: Date.now() + 60_000, status: "done" };
    await b.call("/changes", { device: "mac", changes: [{ kind: "message", id: later.id, parent: conversationId, data: later, at: Date.now() }] });
    await b.call("/delegations/watch", watch(conversationId, "direct", reply.id, delegation));
    await waitMessages(b, conversationId, (l) => delegationsOf(l)[0]?.state === "done");
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal((await messages(b, conversationId)).filter((m) => m.role === "assistant").length, 2);
  });

  it("refuse une demande incomplète, et s'annonce", async () => {
    assert.equal((await b.call("/delegations/watch", { conversationId: "c", messageId: "m" })).status, 400);
    const { conversationId, reply, delegation } = await launched("délègue la recherche");
    const bad = watch(conversationId, "direct", reply.id, { ...delegation, state: "bizarre" });
    assert.equal((await b.call("/delegations/watch", bad)).status, 400);
    const health = await b.call("/health");
    assert.ok(health.data.features.includes("delegations"));
  });
});
