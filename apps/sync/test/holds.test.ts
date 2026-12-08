/**
 * « stop @Léa » (`src/holds.ts`, `src/groups.ts`) : une consigne seulement quand le message n'a rien d'autre, sinon un
 * message pour le groupe. Puis, avec le service : la pause gardée dans la base (fiche `groupState`) et après un
 * redémarrage, les messages gardés pour le membre en pause et sa reprise, les boutons « Arrêter » et « Reprendre ».
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { directive, heldIntro, MAX_HELD_MESSAGES, namedIn, rememberHeld, stateOf } from "../src/holds.ts";
import { bench, everything, group, messages, replies, turn, until, userMessage, waitMessages, type Bench } from "./bench.ts";

const none = { hold: [], release: [], stopAll: false, releaseAll: false };

describe("les consignes « stop » et « reprends »", () => {
  it("mettre en pause un membre mentionné, dans un sens ou dans l'autre, avec des politesses", () => {
    for (const text of ["stop @Léa", "@Léa stop", "Arrête @Léa !", "@Léa stop stp", "pause @Léa", "@Léa pause", "@Léa tais-toi", "Arrête-toi @Léa s'il te plaît", "chut @Léa"]) {
      assert.deepEqual(directive(text, ["lea"]), { ...none, hold: ["lea"] }, text);
    }
    assert.deepEqual(directive("stop @Léa @Marc", ["lea", "marc"]), { ...none, hold: ["lea", "marc"] });
  });

  it("tout arrêter : « stop » seul, « arrête tout »", () => {
    for (const text of ["stop", "Stop !", "arrête tout", "stop maintenant", "Arrêtez"]) assert.deepEqual(directive(text, []), { ...none, stopAll: true }, text);
  });

  it("faire revenir : avec une mention, ou tout le monde sans mention, ou par le groupe mentionné", () => {
    assert.deepEqual(directive("reprends @Léa", ["lea"]), { ...none, release: ["lea"] });
    assert.deepEqual(directive("@Léa tu peux reprendre ?", ["lea"]), { ...none, release: ["lea"] });
    assert.deepEqual(directive("Reprenez", []), { ...none, releaseAll: true });
    assert.deepEqual(directive("@Week-end reprenez", ["orion", "lea", "marc"]), { ...none, release: ["orion", "lea", "marc"] });
  });

  it("un message qui dit autre chose reste un message pour le groupe", () => {
    for (const text of ["arrête la recherche @Léa", "@Léa arrête de chercher des hôtels à plus de 100 €", "Quel budget ?", "stop et reprends @Léa", "Léa, stop au café après 16 h ?", ""]) {
      assert.equal(directive(text, ["lea"]), null, text);
    }
  });

  it("une citation ou du code n'est pas une consigne", () => {
    for (const text of ['"stop @Léa"', "« stop @Léa »", "“stop @Léa”", "> stop @Léa", "`stop @Léa`", "```\nstop @Léa\n```", 'Il m\'a écrit "stop @Léa"']) {
      assert.equal(directive(text, ["lea"]), null, text);
    }
    // Ce qui suit la citation compte encore.
    assert.deepEqual(directive("> Léa a dit ça\nstop @Léa", ["lea"]), { ...none, hold: ["lea"] });
  });
});

describe("l'état des pauses", () => {
  it("une mention par le nom ou le prénom, pas un mot qui commence pareil", () => {
    assert.equal(namedIn("@Léa tu en penses quoi ?", "Léa"), true);
    assert.equal(namedIn("et toi @léa ?", "Léa"), true);
    assert.equal(namedIn("@Marc, regarde", "Marc Dupont"), true);
    assert.equal(namedIn("@Léane regarde", "Léa"), false);
    assert.equal(namedIn("Léa regarde", "Léa"), false);
  });

  it("les messages gardés : une fois chacun, les 20 derniers", () => {
    const state = stateOf(null);
    for (let i = 0; i < 25; i++) rememberHeld(state, "lea", `m${i}`);
    rememberHeld(state, "lea", "m24");
    assert.equal(state.heldMessages.lea.length, MAX_HELD_MESSAGES);
    assert.equal(state.heldMessages.lea[0], "m5");
    assert.equal(state.heldMessages.lea.at(-1), "m24");
  });

  it("une fiche abîmée ne met personne en pause", () => {
    assert.deepEqual(stateOf({ holds: { lea: { at: 1, noted: true }, marc: "oui", x: null }, heldMessages: { lea: ["a", 2], marc: "b" } }), {
      holds: { lea: { at: 1, noted: true } },
      heldMessages: { lea: ["a"] },
    });
    assert.deepEqual(stateOf("n'importe quoi"), { holds: {}, heldMessages: {} });
  });

  it("ce que le membre reçoit à son retour : chaque message, coupé à 1 000 caractères", () => {
    assert.equal(heldIntro([]), "");
    const intro = heldIntro(["Et le tarif\ndu dimanche ?", "x".repeat(1200)]);
    assert.match(intro, /^\(Tu étais en pause, arrêté par l'utilisateur\. Pendant ta pause, ces messages t'étaient adressés :\)\n- « Et le tarif du dimanche \? »\n- « x{1000}… »$/);
  });
});

// ---------------------------------------------------------------- Avec le service

let b: Bench;
before(async () => (b = await bench()));
after(() => b?.close());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const runsOf = (session: string) => b.hermes.runs.filter((r) => r.session === session);
const hold = (conversationId: string, agentId: string, held: unknown) => b.call("/groups/hold", { conversationId, agentId, held });

/** La fiche des pauses du groupe, telle que les appareils la reçoivent. */
async function groupState(conversationId: string): Promise<any> {
  return (await everything(b)).filter((c) => c.kind === "groupState" && c.id === conversationId).at(-1)?.data;
}

async function waitState(conversationId: string, test: (state: any) => boolean): Promise<any> {
  let state: any;
  await until(async () => Boolean((state = await groupState(conversationId))) && test(state), 10_000, () => state);
  return state;
}

/** Marc répond une fois, puis « stop @Marc » : de quoi lui répondre pendant sa pause. */
async function pausedMarc(c: ReturnType<typeof group>) {
  await turn(b, c, userMessage("@Marc un conseil pour le train ?"), ["marc"]);
  const list = await waitMessages(b, c.id, (l) => replies(l).length === 1);
  await turn(b, c, userMessage("stop @Marc"), ["marc"]);
  await waitState(c.id, (s) => Boolean(s.holds.marc));
  return { messageId: replies(list)[0].id, agentId: "marc", excerpt: "Réponse seule" };
}

describe("les pauses, gardées par le service", () => {
  it("une réponse à un membre en pause lui est gardée ; « reprends @Marc » le fait revenir, et il y répond", async () => {
    const c = group({ mode: "mentions" });
    const replyTo = await pausedMarc(c);
    const first = userMessage("Et le tarif du dimanche ?", { replyTo });
    await turn(b, c, first, ["marc"]);
    const second = userMessage("Avec une carte jeune ?", { replyTo });
    await turn(b, c, second, ["marc"]);
    let list = await waitMessages(b, c.id, (l) => Boolean(l.find((m) => m.id === second.id)?.hold));
    assert.deepEqual(list.find((m) => m.id === first.id).hold, { action: "kept", agentIds: ["marc"], first: true }, "la première fois, l'app explique");
    assert.deepEqual(list.find((m) => m.id === second.id).hold, { action: "kept", agentIds: ["marc"] });
    await sleep(500);
    assert.equal(replies(await messages(b, c.id)).length, 1, "personne ne répond à sa place");
    assert.deepEqual((await groupState(c.id)).heldMessages, { marc: [first.id, second.id] });

    const runs = runsOf(`${c.sessionId}-marc`).length;
    await turn(b, c, userMessage("reprends @Marc"), ["marc"]);
    list = await waitMessages(b, c.id, (l) => replies(l).length === 2);
    const back = replies(list)[1];
    assert.equal(back.agentId, "marc");
    assert.equal(back.status, "done");
    assert.deepEqual(list.find((m) => m.text === "reprends @Marc").hold, { action: "released", agentIds: ["marc"] });
    const input = runsOf(`${c.sessionId}-marc`)[runs].input;
    assert.match(input, /^\(Tu étais en pause, arrêté par l'utilisateur\. Pendant ta pause, ces messages t'étaient adressés :\)\n- « Et le tarif du dimanche \? »\n- « Avec une carte jeune \? »/);
    assert.match(input, /tu reviens de ta pause/);
    assert.deepEqual(await waitState(c.id, (s) => !s.heldMessages.marc), { holds: {}, heldMessages: {} });
  });

  it("une @mention le fait revenir : il répond, avec ce qu'on lui a gardé ; un message pour un autre avance sans lui", async () => {
    const c = group({ mode: "mentions" });
    const replyTo = await pausedMarc(c);
    // Une réponse à Marc qui mentionne Léa : Léa répond, et le message est gardé pour Marc.
    const mixed = userMessage("@Léa tu peux regarder le prix ?", { replyTo });
    await turn(b, c, mixed, ["lea"]);
    let list = await waitMessages(b, c.id, (l) => replies(l).length === 2);
    assert.equal(replies(list)[1].agentId, "lea");
    assert.deepEqual(list.find((m) => m.id === mixed.id).hold, { action: "kept", agentIds: ["marc"], first: true });

    const runs = runsOf(`${c.sessionId}-marc`).length;
    await turn(b, c, userMessage("@Marc tu en penses quoi ?"), ["marc"]);
    list = await waitMessages(b, c.id, (l) => replies(l).length === 3);
    assert.equal(replies(list)[2].agentId, "marc");
    assert.match(runsOf(`${c.sessionId}-marc`)[runs].input, /ces messages t'étaient adressés :\)\n- « @Léa tu peux regarder le prix \? »/);
    assert.deepEqual(await waitState(c.id, (s) => !s.heldMessages.marc), { holds: {}, heldMessages: {} });
  });

  it("le groupe mentionné ne le fait pas revenir ; « @Week-end reprenez » fait revenir tout le monde", async () => {
    const c = group({ mode: "mentions" });
    await turn(b, c, userMessage("stop @Léa @Marc"), ["lea", "marc"]);
    await waitState(c.id, (s) => Boolean(s.holds.lea && s.holds.marc));
    await turn(b, c, userMessage("@Week-end vous en pensez quoi ?"), ["orion", "lea", "marc"]);
    let list = await waitMessages(b, c.id, (l) => replies(l).length === 1);
    assert.equal(replies(list)[0].agentId, "orion");
    assert.equal(replies(list)[0].deliberation, undefined, "Léa et Marc, en pause, ne participent pas");

    await turn(b, c, userMessage("@Week-end reprenez"), ["orion", "lea", "marc"]);
    list = await waitMessages(b, c.id, (l) => Boolean(l.find((m) => m.text === "@Week-end reprenez")?.hold));
    assert.deepEqual(list.find((m) => m.text === "@Week-end reprenez").hold, { action: "released", agentIds: ["lea", "marc"] });
    await waitState(c.id, (s) => Object.keys(s.holds).length === 0);
  });

  it("les pauses survivent à un redémarrage ; « Reprendre » après lui : il reçoit ce qu'on lui a gardé à son prochain tour", async () => {
    const c = group();
    const replyTo = await pausedMarc(c);
    const kept = userMessage("Et le tarif du dimanche ?", { replyTo });
    await turn(b, c, kept, ["marc"]);
    await waitState(c.id, (s) => s.heldMessages.marc?.length === 1);

    assert.equal(await b.stop(), 0);
    await b.start();
    // Un sujet pour Léa et Marc : Marc, toujours en pause, n'est pas choisi.
    await turn(b, c, userMessage("Quel budget pour le week-end ?"));
    let list = await waitMessages(b, c.id, (l) => replies(l).length === 2);
    assert.equal(replies(list)[1].agentId, "lea");
    assert.equal(replies(list)[1].deliberation, undefined, "personne d'autre ne participe");

    // « Reprendre » : le service ne connaît plus la consigne de Marc depuis le redémarrage, il répondra à son prochain tour.
    await b.stop();
    await b.start();
    assert.equal((await hold(c.id, "marc", false)).status, 200);
    const state = await waitState(c.id, (s) => !s.holds.marc);
    assert.deepEqual(state.heldMessages, { marc: [kept.id] });
    await sleep(800);
    assert.equal(replies(await messages(b, c.id)).length, 2);

    const runs = runsOf(`${c.sessionId}-marc`).length;
    await turn(b, c, userMessage("Et pour un voyage, quel budget ?"));
    list = await waitMessages(b, c.id, (l) => replies(l).length === 3);
    assert.deepEqual(replies(list)[2].deliberation?.map((d: any) => d.agentId), ["marc"], "Marc donne son avis");
    assert.match(runsOf(`${c.sessionId}-marc`)[runs].input, /^\(Tu étais en pause[\s\S]*- « Et le tarif du dimanche \? »[\s\S]*Concertation avant de répondre/);
    await waitState(c.id, (s) => !s.heldMessages.marc);
  });
});

describe("les boutons « Arrêter » et « Reprendre »", () => {
  it("« Arrêter Marc » pendant son apport : seul Marc s'arrête ; « Reprendre » le fait revenir sans rien dire", async () => {
    const c = group();
    await turn(b, c, userMessage("Quel budget ? Réfléchis lentement"));
    await waitMessages(b, c.id, (l) => l[1]?.deliberation?.[0]?.status === "running" && l[1]?.deliberation?.[0]?.agentId === "marc");
    await sleep(300);
    const res = await hold(c.id, "marc", true);
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, { ok: true });
    const list = await waitMessages(b, c.id, (l) => replies(l).length > 0);
    const reply = replies(list)[0];
    assert.equal(reply.agentId, "lea");
    assert.equal(reply.status, "done", "Léa finit sa réponse");
    assert.deepEqual(reply.deliberation, [], "l'apport de Marc disparaît");
    assert.ok((await groupState(c.id)).holds.marc.at > 0);

    assert.equal((await hold(c.id, "marc", false)).status, 200);
    await waitState(c.id, (s) => !s.holds.marc);
    await sleep(500);
    assert.equal(replies(await messages(b, c.id)).length, 1, "rien à rattraper : il ne dit rien");
  });

  it("« Arrêter » le rédacteur : sa réponse s'arrête là, le message suivant est traité", async () => {
    const c = group();
    await turn(b, c, userMessage("@Marc un plan pour samedi ? Prends patience"), ["marc"]);
    await waitMessages(b, c.id, (l) => typeof l[1]?.runId === "string");
    await sleep(300);
    await turn(b, c, userMessage("@Léa et pour dimanche ?"), ["lea"]);
    await hold(c.id, "marc", true);
    const list = await waitMessages(b, c.id, (l) => replies(l).length === 2, 20_000);
    assert.equal(replies(list)[0].agentId, "marc");
    assert.equal(replies(list)[0].status, "stopped");
    assert.equal(replies(list)[1].agentId, "lea");
    assert.equal(replies(list)[1].status, "done");
  });

  it("refusés : un membre d'ailleurs, un groupe inconnu, une demande mal formée", async () => {
    const c = group({ mode: "mentions" });
    await turn(b, c, userMessage("Quel budget ?"));
    await waitMessages(b, c.id, (l) => replies(l).length === 1);
    assert.equal((await hold(c.id, "inconnu", true)).status, 404);
    assert.equal((await hold(randomUUID(), "marc", true)).status, 404);
    assert.equal((await hold(c.id, "marc", "oui")).status, 400);
    assert.equal((await b.call("/groups/hold", { conversationId: c.id, agentId: "marc" }, null)).status, 401);
    // Les appareils n'écrivent pas les pauses.
    const forged = await b.call("/changes", { device: "mac", changes: [{ kind: "groupState", id: c.id, data: { holds: { marc: { at: 1 } }, heldMessages: {} }, at: Date.now() }] });
    assert.equal(forged.status, 400);
  });

  it("supprimer le groupe supprime ses pauses", async () => {
    const c = group({ mode: "mentions" });
    await turn(b, c, userMessage("stop @Marc"), ["marc"]);
    await waitState(c.id, (s) => Boolean(s.holds.marc));
    await b.call("/changes", { device: "mac", changes: [{ kind: "conversation", id: c.id, data: null, at: Date.now() + 1000 }] });
    await until(async () => (await everything(b)).some((x) => x.kind === "groupState" && x.id === c.id && x.data === null));
    assert.equal((await hold(c.id, "marc", false)).status, 404, "le groupe n'existe plus");
  });
});
