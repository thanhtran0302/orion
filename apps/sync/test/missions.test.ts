/**
 * Les missions (`src/missions.ts`) : Léa confie un travail à Marc depuis sa conversation directe (menée par l'app). Le
 * service ouvre un fil, y fait travailler Marc dans sa propre session, puis relance Léa avec le compte rendu ; ou arrête
 * la mission ; ou la dit échouée après un redémarrage. Marc peut poser une question à l'utilisateur (« BESOIN DE TOI : ») :
 * la mission l'attend, même après un redémarrage, et sa réponse le fait reprendre ; sans réponse, elle s'arrête.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { needOf } from "../src/missions.ts";
import { bench, everything, messages, until, waitMessages, type Bench } from "./bench.ts";

let b: Bench;
before(async () => (b = await bench()));
after(() => b.close());

const LEA = { id: "lea-1", name: "Léa", role: "Démarches", instructions: "Tu es Léa." };
const MARC = { id: "marc-1", name: "Marc", role: "Budget", instructions: "Tu es Marc, titulaire de ta conversation." };
const names = [LEA, MARC].map(({ id, name }) => ({ id, name }));

/** Ce qu'a l'app quand la réponse de Léa est finie : la conversation et la réponse, par la synchro. */
async function leaReplied(text = "Je demande à Marc de comparer les devis.") {
  const conversationId = randomUUID();
  const sessionId = `orion-${conversationId.slice(0, 8)}`;
  const now = Date.now();
  const reply = { id: randomUUID(), role: "assistant", agentId: LEA.id, text, createdAt: now, status: "done" };
  const conversation = { id: conversationId, kind: "direct", title: "Déménagement", agentIds: [LEA.id], sessionId, createdAt: now, updatedAt: now };
  await b.call("/changes", {
    device: "mac",
    changes: [
      { kind: "conversation", id: conversationId, data: conversation, at: now },
      { kind: "message", id: reply.id, parent: conversationId, data: reply, at: now },
    ],
  });
  return { conversationId, sessionId, reply };
}

function start(conversationId: string, sessionId: string, messageId: string, brief: string, to = MARC) {
  return b.call<any>("/missions/start", {
    conversationId,
    messageId,
    kind: "direct",
    title: "Déménagement",
    from: { ...LEA, sessionId },
    missions: [{ id: `${messageId}:0`, to, brief, doneWhen: "un tableau avec prix, date et assurance" }],
    request: "Trouve-moi le déménageur le moins cher pour le 14",
    names,
  });
}

const missionOf = async (conversationId: string, messageId: string) => (await messages(b, conversationId)).find((m) => m.id === messageId)?.missions?.[0];

describe("une mission", () => {
  it("le fil, le travail de Marc dans sa session, puis Léa reprend avec le compte rendu", async () => {
    const { conversationId, sessionId, reply } = await leaReplied();
    const res = await start(conversationId, sessionId, reply.id, "Compare les devis de Box & Co et Demeco.");
    assert.equal(res.status, 200);
    const [mission] = res.data.missions;
    assert.equal(mission.state, "running");
    assert.equal(mission.to, MARC.id);
    assert.ok(mission.threadId);

    // Le fil : une conversation à part avec Marc, et la bulle de Léa qui dit la mission.
    const all = await everything(b);
    const thread = all.find((r) => r.kind === "conversation" && r.id === mission.threadId)!.data;
    assert.deepEqual(thread.agentIds, [MARC.id]);
    assert.equal(thread.title, "Mission from Léa: Compare les devis de Box & Co et Demeco.");
    assert.equal(thread.mission.parentMessageId, reply.id);
    assert.match(thread.sessionId, /^orion-m-/);
    const [handoff] = await messages(b, mission.threadId);
    assert.equal(handoff.agentId, LEA.id);
    assert.match(handoff.text, /^Compare les devis de Box & Co et Demeco\.\n\n\*\*Done when:\*\* un tableau avec prix, date et assurance/);

    // Marc travaille dans sa session, avec sa consigne et l'enveloppe de la mission.
    await until(() => b.hermes.runs.some((r) => r.session === thread.sessionId && r.status === "completed"), 10_000, () => `${b.logs().slice(-3000)}\nRUNS ${JSON.stringify(b.hermes.runs.map((r) => [r.session, r.status, r.input.slice(0, 60)]))}`);
    const work = b.hermes.runs.find((r) => r.session === thread.sessionId)!;
    assert.equal(work.instructions, MARC.instructions);
    assert.match(work.input, /^\[Mission given by Léa, another Orion agent, for the user\]/);
    assert.match(work.input, /The user had asked: “Trouve-moi le déménageur le moins cher pour le 14”/);
    assert.match(work.input, /It isn't their approval/);

    // Fini : la mission le dit, et Léa reprend dans sa conversation, dans sa session, avec le compte rendu.
    await until(async () => (await missionOf(conversationId, reply.id))?.followUp !== undefined, 15_000);
    const done = await missionOf(conversationId, reply.id);
    assert.equal(done.state, "done");
    assert.equal(done.observed, "1 web search");
    const back = b.hermes.runs.findLast((r) => r.session === sessionId)!;
    assert.equal(back.instructions, LEA.instructions);
    assert.match(back.input, /^\[Mission report: Marc finished “Compare les devis de Box & Co et Demeco\.”\]/);
    assert.match(back.input, /What Orion saw during the work: 1 web search\./);
    assert.match(back.input, /> Here is the table of quotes\./);
    const list = await waitMessages(b, conversationId, (l) => l.some((m) => m.id === done.followUp && m.status === "done"));
    const report = list.find((m) => m.id === done.followUp);
    assert.equal(report.agentId, LEA.id);
    assert.equal(report.onServer, true);
  });

  it("une deuxième fois (un autre appareil, ou un rappel) : rien ne repart", async () => {
    const { conversationId, sessionId, reply } = await leaReplied();
    const first = await start(conversationId, sessionId, reply.id, "Compare les devis.");
    const again = await start(conversationId, sessionId, reply.id, "Compare les devis.");
    assert.equal(again.data.missions.length, 1);
    assert.equal(again.data.missions[0].threadId, first.data.missions[0].threadId);
    const threads = (await everything(b)).filter((r) => r.kind === "conversation" && r.data?.mission?.parentMessageId === reply.id);
    assert.equal(threads.length, 1);
  });

  it("refusée : à soi-même, ou depuis un fil (le travail ne se confie pas plus loin)", async () => {
    const { conversationId, sessionId, reply } = await leaReplied();
    const self = await start(conversationId, sessionId, reply.id, "Fais-le toi-même.", LEA);
    assert.equal(self.data.missions[0].state, "refused");
    assert.equal(self.data.missions[0].refusal, "Léa can't give a mission to themselves.");

    // Marc, dans son fil, voudrait confier le travail plus loin.
    const other = await leaReplied();
    const { data } = await start(other.conversationId, other.sessionId, other.reply.id, "Compare.");
    const threadId = data.missions[0].threadId;
    const now = Date.now();
    const marcReply = { id: randomUUID(), role: "assistant", agentId: MARC.id, text: "Je le confie à Léa.", createdAt: now + 10, status: "done" };
    await b.call("/changes", { device: "mac", changes: [{ kind: "message", id: marcReply.id, parent: threadId, data: marcReply, at: now }] });
    const deeper = await b.call<any>("/missions/start", {
      conversationId: threadId,
      messageId: marcReply.id,
      kind: "direct",
      title: "Mission",
      from: { ...MARC, sessionId: "orion-m-x" },
      missions: [{ id: `${marcReply.id}:0`, to: LEA, brief: "Fais-le." }],
      names,
    });
    assert.equal(deeper.data.missions[0].state, "refused");
    assert.match(deeper.data.missions[0].refusal, /Léa can't receive this work from here: a mission can't be passed on further\./);
  });

  it("arrêtée : le fil s'arrête, et Léa n'est pas relancée", async () => {
    const { conversationId, sessionId, reply } = await leaReplied();
    const { data } = await start(conversationId, sessionId, reply.id, "Compare les devis. Prends patience.");
    const threadId = data.missions[0].threadId;
    await until(() => b.hermes.runs.some((r) => r.status === "running" && r.input.includes("Prends patience")), 10_000);
    const leaRuns = b.hermes.runs.filter((r) => r.session === sessionId).length;
    const stop = await b.call<any>("/missions/stop", { messageId: reply.id, missionId: data.missions[0].id });
    assert.deepEqual(stop.data, { stopped: true });
    await until(async () => (await missionOf(conversationId, reply.id))?.state === "stopped", 10_000);
    const [, work] = await waitMessages(b, threadId, (l) => l[1]?.status && l[1].status !== "running");
    assert.equal(work.status, "stopped");
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(b.hermes.runs.filter((r) => r.session === sessionId).length, leaRuns, "pas de compte rendu");
  });

  it("le service redémarre pendant la mission : elle échoue, en le disant", async () => {
    const { conversationId, sessionId, reply } = await leaReplied();
    await start(conversationId, sessionId, reply.id, "Compare les devis. Prends patience.");
    await until(() => b.hermes.runs.some((r) => r.status === "running" && r.input.includes("Prends patience")), 10_000);
    await b.stop("SIGKILL");
    await b.start();
    await until(async () => (await missionOf(conversationId, reply.id))?.state === "failed", 10_000);
    assert.match((await missionOf(conversationId, reply.id)).refusal, /The server's service restarted during the mission\. Ask for it again\./);
  });

  it("depuis un groupe : Léa reprend dans le groupe, dans sa session de membre", async () => {
    const groupId = randomUUID();
    const now = Date.now();
    const sessionId = `orion-g-${groupId.slice(0, 8)}-${LEA.id}`;
    const user = { id: randomUUID(), role: "user", text: "Organisez le déménagement", createdAt: now - 10 };
    const reply = { id: randomUUID(), role: "assistant", agentId: LEA.id, text: "Je demande à Marc.", createdAt: now, status: "done", onServer: true };
    await b.call("/changes", {
      device: "mac",
      changes: [
        { kind: "conversation", id: groupId, data: { id: groupId, kind: "group", title: "Famille", agentIds: [LEA.id, "nina-1"], sessionId: `orion-g-${groupId.slice(0, 8)}`, createdAt: now, updatedAt: now }, at: now },
        { kind: "message", id: user.id, parent: groupId, data: user, at: now },
        { kind: "message", id: reply.id, parent: groupId, data: reply, at: now },
      ],
    });
    const res = await b.call<any>("/missions/start", {
      conversationId: groupId,
      messageId: reply.id,
      kind: "group",
      title: "Famille",
      from: { ...LEA, sessionId },
      missions: [{ id: `${reply.id}:0`, to: MARC, brief: "Compare les devis, pour le groupe." }],
      request: user.text,
      names,
    });
    assert.equal(res.data.missions[0].state, "running");
    await until(async () => (await missionOf(groupId, reply.id))?.followUp !== undefined, 15_000);
    const back = b.hermes.runs.findLast((r) => r.session === sessionId)!;
    assert.equal(back.instructions, LEA.instructions);
    assert.match(back.input, /^\[Group “Famille”\]/);
    assert.match(back.input, /\n\[Mission report: Marc finished “Compare les devis, pour le groupe\.”\]/);
    const done = await missionOf(groupId, reply.id);
    const list = await waitMessages(b, groupId, (l) => l.some((m) => m.id === done.followUp && m.status === "done"));
    const report = list.find((m) => m.id === done.followUp);
    assert.equal(report.agentId, LEA.id);
    assert.equal(report.relaunch, "mission");
  });
});

/** Une app qui sait montrer les questions (« mission-questions ») confie la mission avec `ask`. */
function startAsking(bench: Bench, conversationId: string, sessionId: string, messageId: string, brief: string) {
  return bench.call<any>("/missions/start", {
    conversationId,
    messageId,
    kind: "direct",
    title: "Déménagement",
    from: { ...LEA, sessionId },
    missions: [{ id: `${messageId}:0`, to: MARC, brief, doneWhen: "un tableau avec prix" }],
    request: "Trouve-moi le déménageur le moins cher pour le 14",
    names,
    ask: true,
  });
}

/** Ce que l'app envoie quand l'utilisateur répond (depuis la carte, ou dans le fil). */
function answer(bench: Bench, sessionId: string, messageId: string, text: string) {
  return bench.call<any>("/missions/answer", {
    messageId,
    missionId: `${messageId}:0`,
    user: { id: randomUUID(), text, createdAt: Date.now() },
    kind: "direct",
    title: "Déménagement",
    from: { ...LEA, sessionId },
    to: MARC,
    names,
  });
}

describe("une question à l'utilisateur pendant la mission", () => {
  it("la mission attend, la réponse s'écrit dans le fil, Marc reprend, puis Léa avec le compte rendu", async () => {
    const { conversationId, sessionId, reply } = await leaReplied();
    const { data } = await startAsking(b, conversationId, sessionId, reply.id, "Compare les devis. Demande-moi mon budget.");
    const threadId = data.missions[0].threadId;
    const work = () => b.hermes.runs.find((r) => r.session !== sessionId && r.input.includes("Demande-moi mon budget"))!;
    await until(async () => (await missionOf(conversationId, reply.id))?.state === "needs_input", 10_000);
    assert.match(work().input, /end your reply with a line “NEED YOU:” followed by your exact question/);
    const waiting = await missionOf(conversationId, reply.id);
    assert.equal(waiting.question, "What's your maximum budget?");
    assert.equal(typeof waiting.askedAt, "number");
    assert.equal(waiting.observed, "1 web search");
    // Léa n'est pas relancée tant que Marc attend.
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(b.hermes.runs.filter((r) => r.session === sessionId).length, 0);

    const res = await answer(b, sessionId, reply.id, "1 500 € au plus");
    assert.equal(res.status, 200);
    assert.equal(res.data.missions[0].state, "running");
    assert.equal(res.data.missions[0].question, undefined);
    // La réponse est dans le fil, et Marc reprend dans sa session, avec elle.
    const list = await waitMessages(b, threadId, (l) => l.some((m) => m.role === "user" && m.text === "1 500 € au plus"));
    assert.ok(list.findIndex((m) => m.role === "user") > list.findIndex((m) => m.agentId === MARC.id));
    await until(async () => (await missionOf(conversationId, reply.id))?.followUp !== undefined, 15_000);
    const resumed = b.hermes.runs.findLast((r) => r.session === work().session)!;
    assert.match(resumed.input, /^\[The user's answer to your question\]\n“1 500 € au plus”/);
    assert.equal(resumed.instructions, MARC.instructions);
    const done = await missionOf(conversationId, reply.id);
    assert.equal(done.state, "done");
    const back = b.hermes.runs.findLast((r) => r.session === sessionId)!;
    assert.match(back.input, /^\[Mission report: Marc finished/);
    assert.match(back.input, /Marc asked the user: “What's your maximum budget\?”\. The user answered: “1 500 € au plus”\./);
    assert.match(back.input, /> Here is the table of quotes, with your budget \(1 500 € au plus\)\./);

    // Une deuxième réponse (un autre appareil) : la mission n'attend plus.
    assert.equal((await answer(b, sessionId, reply.id, "2 000 €")).status, 409);
  });

  it("une deuxième question : la mission attend de nouveau", async () => {
    const { conversationId, sessionId, reply } = await leaReplied();
    await startAsking(b, conversationId, sessionId, reply.id, "Compare. Demande-moi.");
    await until(async () => (await missionOf(conversationId, reply.id))?.state === "needs_input", 10_000);
    await answer(b, sessionId, reply.id, "Et encore une chose");
    await until(async () => (await missionOf(conversationId, reply.id))?.question === "And for what date?", 10_000);
    assert.equal((await missionOf(conversationId, reply.id)).state, "needs_input");
  });

  it("arrêtée pendant qu'elle attend : rien ne repart, et une réponse arrive trop tard", async () => {
    const { conversationId, sessionId, reply } = await leaReplied();
    const { data } = await startAsking(b, conversationId, sessionId, reply.id, "Compare. Demande-moi.");
    await until(async () => (await missionOf(conversationId, reply.id))?.state === "needs_input", 10_000);
    const stop = await b.call<any>("/missions/stop", { messageId: reply.id, missionId: data.missions[0].id });
    assert.deepEqual(stop.data, { stopped: true });
    assert.equal((await missionOf(conversationId, reply.id)).state, "stopped");
    assert.equal((await answer(b, sessionId, reply.id, "1 500 €")).status, 409);
    assert.equal(b.hermes.runs.filter((r) => r.session === sessionId).length, 0, "pas de compte rendu");
  });

  it("le service redémarre pendant qu'elle attend : elle attend toujours, et la réponse la fait reprendre", async () => {
    const { conversationId, sessionId, reply } = await leaReplied();
    await startAsking(b, conversationId, sessionId, reply.id, "Compare. Demande-moi.");
    await until(async () => (await missionOf(conversationId, reply.id))?.state === "needs_input", 10_000);
    await b.stop("SIGKILL");
    await b.start();
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await missionOf(conversationId, reply.id)).state, "needs_input");
    assert.equal((await answer(b, sessionId, reply.id, "1 500 €")).status, 200);
    await until(async () => (await missionOf(conversationId, reply.id))?.followUp !== undefined, 15_000);
    assert.equal((await missionOf(conversationId, reply.id)).state, "done");
    assert.equal(b.hermes.runs.findLast((r) => r.session === sessionId)!.instructions, LEA.instructions);
  });

  it("une app d'avant (sans `ask`) : pas de question en attente, elle va dans le compte rendu", async () => {
    const { conversationId, sessionId, reply } = await leaReplied();
    await start(conversationId, sessionId, reply.id, "Compare, pour une app d'avant. Demande-moi.");
    await until(async () => (await missionOf(conversationId, reply.id))?.followUp !== undefined, 15_000);
    assert.equal((await missionOf(conversationId, reply.id)).state, "done");
    const work = b.hermes.runs.find((r) => r.input.includes("Compare, pour une app d'avant."))!;
    assert.match(work.input, /say so at the end of your reply: Léa will ask them for it/);
  });

  it("la question lue à la fin de la réponse, en gras ou non", () => {
    assert.equal(needOf("Voilà.\n\n**BESOIN DE TOI :** Quel budget ?"), "Quel budget ?");
    assert.equal(needOf("Voilà.\nbesoin de toi : Quel jour ?\nSamedi ou dimanche."), "Quel jour ?\nSamedi ou dimanche.");
    assert.equal(needOf("Voilà le tableau. J'ai eu besoin de toi pour rien."), undefined);
    assert.equal(needOf("BESOIN DE TOI :"), undefined);
  });
});

describe("une question restée sans réponse", () => {
  let quick: Bench;
  before(async () => (quick = await bench({ MISSION_ANSWER_MS: "1500" })));
  after(() => quick.close());

  it("la mission s'arrête, en le disant, et Léa reprend avec ce qu'elle a", async () => {
    const conversationId = randomUUID();
    const sessionId = `orion-${conversationId.slice(0, 8)}`;
    const now = Date.now();
    const reply = { id: randomUUID(), role: "assistant", agentId: LEA.id, text: "Je demande à Marc.", createdAt: now, status: "done" };
    await quick.call("/changes", {
      device: "mac",
      changes: [
        { kind: "conversation", id: conversationId, data: { id: conversationId, kind: "direct", title: "Déménagement", agentIds: [LEA.id], sessionId, createdAt: now, updatedAt: now }, at: now },
        { kind: "message", id: reply.id, parent: conversationId, data: reply, at: now },
      ],
    });
    await startAsking(quick, conversationId, sessionId, reply.id, "Compare. Demande-moi.");
    const mission = async () => (await messages(quick, conversationId)).find((m) => m.id === reply.id)?.missions?.[0];
    await until(async () => (await mission())?.state === "failed", 10_000);
    assert.equal((await mission()).refusal, "With no answer from you within 24 hours, the mission stopped.");
    await until(async () => (await mission())?.followUp !== undefined, 10_000);
    const back = quick.hermes.runs.findLast((r) => r.session === sessionId)!;
    assert.match(back.input, /^\[Mission report: Marc couldn't finish/);
    assert.match(back.input, /Marc was waiting for the user's answer to their question: “What's your maximum budget\?”/);
  });
});
