/**
 * Les tours de groupe menés par le service (`src/groups.ts`) : qui participe, la concertation, la réponse, Stop, feux
 * verts, questions, file d'attente. Le faux Hermes décide d'après les mots du message (voir `fake-hermes.ts`).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { bench, group, MEMBERS, messages, PROFILE_KEY, replies, turn, until, userMessage, waitMessages, type Bench } from "./bench.ts";

let b: Bench;
before(async () => (b = await bench()));
after(() => b.close());

const done = (list: any[]) => replies(list).length > 0;
const runsOf = (session: string) => b.hermes.runs.filter((r) => r.session === session);
/** « Réessayer » : l'app renvoie le même message, avec la réponse à refaire. */
const retry = (c: ReturnType<typeof group>, u: ReturnType<typeof userMessage>, id: unknown) =>
  b.call("/groups/turn", { conversation: c, user: u, members: MEMBERS, addressed: [], payload: { images: [], documents: [] }, retry: id });

describe("qui participe", () => {
  it("à plusieurs : ils se concertent, puis le mieux placé répond seul", async () => {
    const c = group();
    const u = userMessage("Quel budget pour un voyage à Lyon ?");
    assert.equal((await turn(b, c, u)).status, 202);
    const [mine, reply] = await waitMessages(b, c.id, done);

    assert.equal(mine.id, u.id);
    assert.deepEqual(mine.triage, { state: "done", agentIds: ["lea", "marc"], lead: "lea", why: "Deux rôles concernés." });
    assert.equal(reply.agentId, "lea");
    assert.equal(reply.status, "done");
    assert.equal(reply.onServer, true);
    assert.equal(reply.device, "orion-sync");
    assert.equal(reply.profile, "lea");
    assert.match(reply.text, /^Reply with the group's input/, "« Léa: » est retiré");
    assert.deepEqual(reply.deliberation, [{ agentId: "marc", text: "The train costs **€35**.", status: "done" }]);
    assert.deepEqual(reply.usage, { input: 3000, output: 300, cacheRead: 30 }, "choix + Marc + Léa");
    assert.ok(reply.createdAt > mine.createdAt);
    assert.equal(reply.tools.length, 1);
    assert.equal(reply.tools[0].status, "done");

    // Chaque membre a sa session, Léa passe par son profil dédié, et chacun reçoit sa consigne.
    const lea = runsOf(`${c.sessionId}-lea`);
    const marc = runsOf(`${c.sessionId}-marc`);
    assert.equal(lea.length, 1);
    assert.equal(lea[0].profile, "lea");
    assert.equal(lea[0].instructions, "Tu es Léa.");
    assert.match(lea[0].input, /The group's discussion[\s\S]*- Marc: The train costs/);
    assert.equal(marc.length, 1);
    assert.match(marc[0].input, /Léa will write the group's single reply/);

    // Le tour suivant : Marc voit la réponse de Léa (il n'en connaissait que son apport), Léa ne revoit pas la sienne.
    await turn(b, c, userMessage("Et pour un voyage à Nice, quel budget ?"));
    await waitMessages(b, c.id, (l) => replies(l).length === 2);
    const marc2 = runsOf(`${c.sessionId}-marc`)[1].input;
    const lea2 = runsOf(`${c.sessionId}-lea`)[1].input;
    assert.match(marc2, /Léa: Reply with the group's input/);
    assert.doesNotMatch(marc2, /The user: Quel budget pour un voyage à Lyon/, "il a déjà vu le premier message");
    assert.doesNotMatch(lea2, /Reply with the group's input/);
    assert.match(lea2, /The user: Et pour un voyage à Nice/);
  });

  it("personne quand le message n'appelle pas de réponse : Orion y réagit, pour dire que le groupe l'a lu", async () => {
    const c = group();
    await turn(b, c, userMessage("Merci !"));
    await waitMessages(b, c.id, (l) => l[0]?.triage?.state === "done");
    await new Promise((r) => setTimeout(r, 800));
    const list = await messages(b, c.id);
    assert.equal(list.length, 1);
    assert.deepEqual(list[0].triage.agentIds, []);
    assert.equal(list[0].reactions.length, 1);
    const [reaction] = list[0].reactions;
    assert.deepEqual({ ...reaction, at: 0 }, { emoji: "👍", from: "agent", agentId: "orion", at: 0, auto: true });
  });

  it("un seul quand un seul rôle est concerné, sans concertation", async () => {
    const c = group();
    await turn(b, c, userMessage("Tu as un conseil ?"));
    const [, reply] = await waitMessages(b, c.id, done);
    assert.equal(reply.agentId, "lea");
    assert.equal(reply.deliberation, undefined);
    assert.match(reply.text, /^Reply alone to “Tu as un conseil \?”\./);
  });

  it("les @mentionnés, sans choix", async () => {
    const c = group();
    const before = b.hermes.runs.length;
    await turn(b, c, userMessage("@Marc tu regardes ?"), ["marc"]);
    const [mine, reply] = await waitMessages(b, c.id, done);
    assert.equal(mine.triage, undefined);
    assert.equal(reply.agentId, "marc");
    assert.equal(b.hermes.runs.length - before, 1, "pas de tâche de choix");
  });

  it("en mode « Sur mention », sans mention : Orion seul", async () => {
    const c = group({ mode: "mentions" });
    await turn(b, c, userMessage("Quel budget ?"));
    const [, reply] = await waitMessages(b, c.id, done);
    assert.equal(reply.agentId, "orion");
  });

  it("sans décision lisible : Orion seul", async () => {
    const c = group();
    await turn(b, c, userMessage("triage cassé, réponds quand même"));
    const [mine, reply] = await waitMessages(b, c.id, done);
    assert.deepEqual(mine.triage.agentIds, ["orion"]);
    assert.equal(reply.agentId, "orion");
  });

  it("un membre qui n'a rien à ajouter passe (PASS)", async () => {
    const c = group();
    await turn(b, c, userMessage("Quel budget ? Marc, rien à dire là-dessus"));
    const [, reply] = await waitMessages(b, c.id, done);
    assert.deepEqual(reply.deliberation, [{ agentId: "marc", text: "", status: "passed" }]);
    assert.match(reply.text, /^Reply alone to “Quel budget \? Marc, rien à dire là-dessus”\./);
  });
});

describe("pendant le tour", () => {
  it("Stop arrête le run en cours et tout le tour", async () => {
    const c = group();
    await turn(b, c, userMessage("Quel budget ? Réfléchis lentement"));
    await waitMessages(b, c.id, (l) => l[1]?.deliberation?.[0]?.status === "running");
    await new Promise((r) => setTimeout(r, 300));
    const res = await b.call("/groups/stop", { conversationId: c.id });
    assert.deepEqual(res.data, { stopped: true });
    const [, reply] = await waitMessages(b, c.id, done);
    assert.equal(reply.status, "stopped");
    assert.equal(reply.deliberation.length, 0, "un apport vide disparaît");
    assert.equal(runsOf(`${c.sessionId}-lea`).length, 0, "Léa ne répond pas");
    assert.deepEqual((await b.call("/groups/stop", { conversationId: c.id })).data, { stopped: false });
  });

  it("un run que Hermes a perdu (redémarré) : le tour finit en le disant, au lieu d'attendre pour toujours", async () => {
    const c = group();
    await turn(b, c, userMessage("Un conseil ? Prends patience"));
    const [, started] = await waitMessages(b, c.id, (l) => typeof l[1]?.runId === "string");
    const run = b.hermes.runs.find((r) => r.id === started.runId)!;
    b.hermes.runs.splice(b.hermes.runs.indexOf(run), 1);
    for (const listener of run.listeners) listener.end();
    run.listeners.clear();
    const [, reply] = await waitMessages(b, c.id, done, 15_000);
    assert.equal(reply.status, "error");
    assert.match(reply.error, /Interrupted: your server's agent restarted and lost this reply\. Try again\./);
  });

  it("un feu vert passe par le service", async () => {
    const c = group();
    await turn(b, c, userMessage("@Léa supprime le dossier d'essai"), ["lea"]);
    const list = await waitMessages(b, c.id, (l) => l[1]?.approvals?.[0]?.state === "pending");
    const reply = list[1];
    const approval = reply.approvals[0];
    assert.deepEqual(approval.choices, ["once", "deny"]);
    const wrong = await b.call("/groups/approve", { conversationId: c.id, messageId: reply.id, approvalId: "inconnu", choice: "once" });
    assert.equal(wrong.status, 409);
    const bad = await b.call("/groups/approve", { conversationId: c.id, messageId: reply.id, approvalId: approval.id, choice: "peut-être" });
    assert.equal(bad.status, 400);
    const ok = await b.call("/groups/approve", { conversationId: c.id, messageId: reply.id, approvalId: approval.id, choice: "once" });
    assert.equal(ok.status, 200);
    const [, end] = await waitMessages(b, c.id, done);
    assert.equal(end.approvals[0].state, "answered");
    assert.equal(end.text, "It's deleted.");
    const sent = b.hermes.approvals.at(-1)!;
    assert.equal(sent.choice, "once");
    assert.equal(sent.execution_generation, 1);
    assert.equal(sent.request_id, approval.requestId);
  });

  it("une question de l'agent, à choix", async () => {
    const c = group();
    await turn(b, c, userMessage("@Marc une question pour toi : quel jour partir ?"), ["marc"]);
    const list = await waitMessages(b, c.id, (l) => l[1]?.questions?.[0]?.state === "pending");
    const question = list[1].questions[0];
    assert.equal(question.question, "Which day?", "sans la ligne « Reply skip » de Hermes");
    assert.deepEqual(question.choices, ["Saturday (Recommended)", "Sunday"]);
    const ok = await b.call("/groups/answer", { conversationId: c.id, messageId: list[1].id, questionId: question.id, answer: "Samedi (Recommended)" });
    assert.equal(ok.status, 200);
    const [, end] = await waitMessages(b, c.id, done);
    assert.equal(end.questions[0].state, "answered");
    assert.equal(end.questions[0].answer, "Samedi", "sans « (Recommended) »");
    assert.equal(end.text, "Samedi (Recommended) it is.");
    const again = await b.call("/groups/answer", { conversationId: c.id, messageId: list[1].id, questionId: question.id, answer: "Dimanche" });
    assert.equal(again.status, 409);
  });

  it("un message envoyé pendant un tour attend, puis le tour suivant le traite", async () => {
    const c = group();
    await turn(b, c, userMessage("Quel budget ? Réfléchis lentement"));
    await waitMessages(b, c.id, (l) => l[1]?.deliberation?.[0]?.status === "running");
    const next = userMessage("Et en avion ?");
    await turn(b, c, next);
    assert.equal((await messages(b, c.id)).find((m) => m.id === next.id).delivery, "queued");
    const list = await waitMessages(b, c.id, (l) => replies(l).length === 2, 20_000);
    const mine = list.find((m) => m.id === next.id);
    assert.equal(mine.delivery, undefined);
    assert.equal(mine.triage.state, "done");
    assert.ok(list.indexOf(mine) < list.length - 1, "la seconde réponse vient après");
  });

  it("Réessayer refait une réponse arrêtée, dans la même bulle", async () => {
    const c = group();
    const u = userMessage("Quel budget ? Réfléchis lentement");
    await turn(b, c, u);
    const list = await waitMessages(b, c.id, (l) => l[1]?.deliberation?.[0]?.status === "running");
    assert.equal((await retry(c, u, list[1].id)).status, 409, "pas une réponse en cours");
    await b.call("/groups/stop", { conversationId: c.id });
    const [, stopped] = await waitMessages(b, c.id, done);
    assert.equal(stopped.status, "stopped");

    assert.equal((await retry(c, u, stopped.id)).status, 202);
    const [mine, reply, ...more] = await waitMessages(b, c.id, (l) => l[1]?.status === "done", 20_000);
    assert.equal(more.length, 0, "pas de seconde bulle");
    assert.equal(reply.id, stopped.id);
    assert.equal(reply.agentId, "lea");
    assert.deepEqual(reply.deliberation, [{ agentId: "marc", text: "The train costs **€35**.", status: "done" }]);
    assert.ok(reply.createdAt > mine.createdAt);
    // Léa n'avait pas répondu, et Marc avait été arrêté : le message de l'utilisateur leur arrive.
    assert.match(runsOf(`${c.sessionId}-lea`)[0].input, /The user: Quel budget/);
    assert.match(runsOf(`${c.sessionId}-marc`)[1].input, /The user: Quel budget/);
  });

  it("Réessayer sans réponse : la bulle se referme", async () => {
    // Personne n'a besoin de répondre : la bulle (ici créée par l'app, inconnue du service) disparaît.
    const c = group();
    const u = userMessage("Merci !");
    const local = randomUUID();
    assert.equal((await retry(c, u, local)).status, 202);
    const list = await waitMessages(b, c.id, (l) => l.some((m) => m.id === local && m.status === "passed"));
    assert.equal(list.length, 2);

    // Stop pendant le choix des participants : « Arrêté », et Réessayer reste possible.
    const d = group();
    const v = userMessage("Tu as un conseil ?");
    const stopped = randomUUID();
    await retry(d, v, stopped);
    await b.call("/groups/stop", { conversationId: d.id });
    const [, reply] = await waitMessages(b, d.id, (l) => l[1]?.status === "stopped");
    assert.equal(reply.id, stopped);
    assert.equal(reply.onServer, true);
  });

  it("l'horloge d'un appareil en avance ne range pas la réponse avant le message", async () => {
    const c = group();
    const u = userMessage("Tu as un conseil ?", { createdAt: Date.now() + 60_000 });
    await turn(b, c, u);
    const [mine, reply] = await waitMessages(b, c.id, done);
    assert.equal(mine.id, u.id);
    assert.ok(reply.createdAt > u.createdAt);
  });

  it("la conversation remonte en tête de liste à la fin du tour", async () => {
    const c = group({ updatedAt: 1000 });
    await turn(b, c, userMessage("Tu as un conseil ?"));
    await waitMessages(b, c.id, done);
    await until(async () => {
      const { data } = await b.call<{ changes: any[] }>("/changes?since=0");
      return data.changes.some((x) => x.kind === "conversation" && x.id === c.id && x.data?.updatedAt > 1000);
    });
  });
});

describe("requêtes refusées", () => {
  it("un tour mal formé, ou sans clé", async () => {
    assert.equal((await b.call("/groups/turn", { conversation: {}, user: {}, members: [], addressed: [], payload: {} })).status, 400);
    const c = group();
    const u = userMessage("x");
    assert.equal((await b.call("/groups/turn", { conversation: c, user: u, members: [], addressed: [], payload: { images: [], documents: [] } })).status, 400);
    assert.equal((await b.call("/groups/turn", { conversation: c, user: u, members: [{ id: "a" }], addressed: [], payload: { images: [], documents: [] } })).status, 400);
    assert.equal((await b.call("/groups/turn", { conversation: c, user: u, members: [], addressed: [] }, null)).status, 401);
    assert.equal((await b.call("/groups/answer", { conversationId: c.id, messageId: "m", questionId: "q", answer: [] })).status, 400);
  });

  it("Réessayer : seulement une réponse finie de la même conversation", async () => {
    const c = group();
    const u = userMessage("Tu as un conseil ?");
    await turn(b, c, u);
    const [, reply] = await waitMessages(b, c.id, done);
    assert.equal((await retry(c, u, u.id)).status, 409, "pas un message de l'utilisateur");
    assert.equal((await retry(group(), userMessage("x"), reply.id)).status, 409, "pas la réponse d'une autre conversation");
    assert.equal((await retry(c, u, 42)).status, 400);
    assert.equal((await messages(b, c.id)).length, 2);
  });

  it("un profil dédié sans sa clé : la réponse le dit", async () => {
    const c = group();
    const members = [{ id: "lea", name: "Léa", role: "Budget", profile: "lea", instructions: "Tu es Léa." }];
    await b.call("/groups/turn", { conversation: c, user: userMessage("Bonjour"), members, addressed: [], payload: { images: [], documents: [] } });
    const [, reply] = await waitMessages(b, c.id, done);
    assert.equal(reply.status, "error");
    assert.match(reply.error, /This server doesn't have the key for the profile “lea”: save it again in Orion\./);
    assert.notEqual(PROFILE_KEY, undefined);
  });
});

describe("les moteurs de secours", () => {
  it("une réponse faite par un moteur de secours le dit (relayed) ; une réponse normale, non", async () => {
    const c = group({ mode: "mentions" });
    b.hermes.servedBy.set(`${c.sessionId}-orion`, "glm-5.2");
    await turn(b, c, userMessage("Quel budget ?"));
    const [, relayedReply] = await waitMessages(b, c.id, done);
    assert.equal(relayedReply.agentId, "orion");
    assert.equal(relayedReply.relayed, true);

    const normal = group({ mode: "mentions" });
    b.hermes.servedBy.set(`${normal.sessionId}-orion`, "GLM_5.3");
    await turn(b, normal, userMessage("Quel budget ?"));
    const [, reply] = await waitMessages(b, normal.id, done);
    assert.equal(reply.relayed, undefined, "le même modèle, écrit autrement, n'est pas un relais");
  });
});

describe("« stop @Marc »", () => {
  it("pendant sa contribution : seul Marc s'arrête, Léa répond ; ensuite il n'est plus choisi, et une @mention le fait revenir", async () => {
    const c = group();
    await turn(b, c, userMessage("Quel budget ? Réfléchis lentement"));
    await waitMessages(b, c.id, (l) => l[1]?.deliberation?.[0]?.status === "running" && l[1]?.deliberation?.[0]?.agentId === "marc");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await turn(b, c, userMessage("stop @Marc"), ["marc"])).status, 202);
    let list = await waitMessages(b, c.id, (l) => replies(l).length > 0);
    const reply = replies(list)[0];
    assert.equal(reply.agentId, "lea");
    assert.equal(reply.status, "done", "Léa finit sa réponse");
    assert.deepEqual(reply.deliberation, [], "l'apport de Marc disparaît");
    const stop = list.find((m) => m.text === "stop @Marc");
    assert.deepEqual(stop.hold, { action: "held", agentIds: ["marc"] });
    assert.equal(stop.delivery, undefined, "la consigne ne va pas aux agents");

    // Un sujet pour Léa et Marc : Marc, en pause, n'est pas choisi.
    await turn(b, c, userMessage("Et pour un voyage, quel budget ?"));
    list = await waitMessages(b, c.id, (l) => replies(l).length > 1);
    const second = replies(list)[1];
    assert.equal(second.agentId, "lea");
    assert.equal(second.deliberation, undefined, "personne d'autre ne participe");
    const marcRuns = runsOf(`${c.sessionId}-marc`).length;

    // Une @mention le fait revenir : il répond.
    await turn(b, c, userMessage("@Marc tu en penses quoi ?"), ["marc"]);
    list = await waitMessages(b, c.id, (l) => replies(l).length > 2);
    assert.equal(replies(list)[2].agentId, "marc");
    assert.ok(runsOf(`${c.sessionId}-marc`).length > marcRuns);
  });

  it("« reprends @Marc » : une consigne s'il était en pause, sinon un message pour lui", async () => {
    const c = group({ mode: "mentions" });
    await turn(b, c, userMessage("stop @Marc"), ["marc"]);
    await turn(b, c, userMessage("reprends @Marc"), ["marc"]);
    let list = await waitMessages(b, c.id, (l) => l.some((m) => m.text === "reprends @Marc" && m.hold));
    assert.deepEqual(list.find((m) => m.text === "reprends @Marc").hold, { action: "released", agentIds: ["marc"] });
    assert.equal(replies(list).length, 0, "aucun agent ne répond à une consigne");
    // Marc n'est plus en pause : la même phrase va à Marc, qui répond.
    await turn(b, c, userMessage("continue @Marc"), ["marc"]);
    list = await waitMessages(b, c.id, (l) => replies(l).length > 0);
    assert.equal(replies(list)[0].agentId, "marc");
    assert.equal(list.find((m) => m.text === "continue @Marc").hold, undefined);
  });

  it("« stop » seul : tout le tour s'arrête, comme le bouton", async () => {
    const c = group();
    await turn(b, c, userMessage("Quel budget ? Réfléchis lentement"));
    await waitMessages(b, c.id, (l) => l[1]?.deliberation?.[0]?.status === "running");
    await new Promise((r) => setTimeout(r, 300));
    await turn(b, c, userMessage("Stop !"));
    const list = await waitMessages(b, c.id, done);
    assert.equal(replies(list)[0].status, "stopped");
    assert.deepEqual(list.find((m) => m.text === "Stop !").hold, { action: "stopped", agentIds: [] });
    assert.equal(runsOf(`${c.sessionId}-lea`).length, 0, "Léa ne répond pas");
  });
});

describe("les réactions", () => {
  const write = (c: ReturnType<typeof group>, message: any) =>
    b.call("/changes", { device: "mac", changes: [{ kind: "message", id: message.id, parent: c.id, data: message, at: Date.now() }] });

  it("ta réaction sur une réponse : son auteur l'apprend au tour suivant, en une ligne, sans tour pour elle", async () => {
    const c = group();
    await turn(b, c, userMessage("Quel budget pour un voyage à Lyon ?"));
    const [, reply] = await waitMessages(b, c.id, done);
    assert.equal(reply.agentId, "lea");
    const runs = b.hermes.runs.length;
    const { device: _device, ...data } = reply;
    assert.equal((await write(c, { ...data, reactions: [{ emoji: "👍", from: "user", at: Date.now() }] })).status, 200);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(b.hermes.runs.length, runs, "une réaction ne fait travailler personne");

    await turn(b, c, userMessage("Et pour un voyage à Nice, quel budget ?"));
    await waitMessages(b, c.id, (l) => replies(l).length === 2);
    const lea = runsOf(`${c.sessionId}-lea`)[1].input;
    assert.match(lea, /the user reacted without writing anything: 👍 to “Reply with the group's input/);
    assert.doesNotMatch(runsOf(`${c.sessionId}-marc`)[1].input, /reacted without writing anything/, "seulement à l'auteur");

    // Le tour d'après : elle l'a déjà appris.
    await turn(b, c, userMessage("Et pour un voyage à Lille, quel budget ?"));
    await waitMessages(b, c.id, (l) => replies(l).length === 3);
    assert.doesNotMatch(runsOf(`${c.sessionId}-lea`)[2].input, /reacted without writing anything/);
  });

  it("un « merci » auquel un agent a réagi : celui qui le lit ensuite n'y revient pas", async () => {
    const c = group();
    const thanks = userMessage("Merci !", { reactions: [{ emoji: "❤️", from: "agent", agentId: "orion", at: Date.now(), auto: true }] });
    await write(c, thanks);
    await turn(b, c, userMessage("Quel budget pour un voyage à Lyon ?"));
    await waitMessages(b, c.id, done);
    assert.match(runsOf(`${c.sessionId}-lea`)[0].input, /The user: Merci !\n\(It didn't call for an answer: it got ❤️\. Don't come back to it\.\)/);
  });
});
