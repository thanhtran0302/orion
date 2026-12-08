/**
 * Une réponse menée d'ici que l'orchestrateur n'a pas suivie jusqu'au bout (src/main/resumed.ts) : l'app fermée ou tuée
 * par iOS pendant qu'elle s'écrivait, reprise au lancement ou finie par le service. Son agent a vu ce qui la précède
 * (sinon il recevait de nouveau la question avec le message suivant) ; ce qui la suit reste à lire ; les messages restés
 * « en file » derrière elle sont retrouvés. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { queuedAfter, queuedBehind, seenThrough } from "../src/main/resumed.ts";
import type { ChatMessage, Conversation } from "../src/shared/types.ts";

let n = 0;
const user = (extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: `m${++n}`, role: "user", text: `message ${n}`, createdAt: n, ...extra });
const reply = (agentId: string | undefined, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: `m${++n}`, role: "assistant", agentId, text: `réponse ${n}`, createdAt: n, status: "done", ...extra });
const conversation = (messages: ChatMessage[], cursors?: Record<string, number>): Conversation => ({
  id: "c1",
  kind: "direct",
  title: "Box internet",
  agentIds: ["orion"],
  sessionId: "orion-c1",
  createdAt: 0,
  updatedAt: 0,
  messages,
  ...(cursors ? { cursors } : {}),
});

describe("le repère d'une réponse reprise au lancement", () => {
  it("avance après elle : la question à laquelle elle a répondu ne repart pas avec le message suivant", () => {
    // Le repère d'Orion est resté où l'avait mis le tour d'avant (après R0), avant U1 et sa réponse R1.
    const r1 = reply("orion");
    const c = conversation([user(), reply("orion"), user(), r1], { orion: 2 });
    assert.equal(seenThrough(c, r1), true);
    assert.equal(c.cursors?.orion, 4);
  });

  it("laisse à lire ce qui la suit : un message en file, un message qui attend le réseau", () => {
    const r1 = reply("orion");
    const queued = user({ delivery: "queued" });
    const waiting = user({ outbox: "waiting" });
    const c = conversation([user(), reply("orion"), user(), r1, queued, waiting], { orion: 2 });
    seenThrough(c, r1);
    assert.equal(c.cursors?.orion, c.messages.indexOf(queued), "le repère s'arrête juste après la réponse");
  });

  it("ne recule jamais : un tour venu entre-temps l'a peut-être poussé plus loin", () => {
    const r1 = reply("orion");
    const c = conversation([user(), r1, user(), reply("orion")], { orion: 4 });
    assert.equal(seenThrough(c, r1), false);
    assert.equal(c.cursors?.orion, 4);
  });

  it("sans repère, rien ne change : l'orchestrateur compte déjà ce qui précède la dernière réponse de l'agent", () => {
    const r1 = reply("orion");
    const c = conversation([user(), r1]);
    assert.equal(seenThrough(c, r1), false);
    assert.equal(c.cursors, undefined);
  });

  it("une réponse encore en cours ne bouge rien", () => {
    const r1 = reply("orion", { status: "running" });
    const c = conversation([user(), reply("orion"), user(), r1], { orion: 2 });
    assert.equal(seenThrough(c, r1), false);
    assert.equal(c.cursors?.orion, 2);
  });

  it("le repère de celui qui a répondu : un membre d'un groupe, l'assistant d'une conversation libre", () => {
    const lea = reply("lea");
    const group = conversation([user(), lea], { lea: 0, orion: 0 });
    seenThrough(group, lea);
    assert.deepEqual(group.cursors, { lea: 2, orion: 0 });
    const free = reply(undefined);
    const libre = conversation([user(), free], { assistant: 0 });
    seenThrough(libre, free);
    assert.deepEqual(libre.cursors, { assistant: 2 });
  });

  it("la réponse trouvée par son identifiant : la synchro donne une copie, l'objet de la conversation garde sa place", () => {
    const r1 = reply("orion");
    const c = conversation([user(), reply("orion"), user(), r1], { orion: 2 });
    assert.equal(seenThrough(c, { ...r1 }), true);
    assert.equal(c.cursors?.orion, 4);
  });
});

describe("les messages restés en file derrière une réponse", () => {
  it("sont ceux de l'utilisateur rangés après elle, et elle est la dernière réponse avant eux", () => {
    const r1 = reply("orion");
    const u2 = user({ delivery: "queued" });
    const u3 = user({ delivery: "queued" });
    const c = conversation([user(), r1, u2, user({ delivery: "steered" }), u3]);
    assert.deepEqual(queuedAfter(c, r1), [u2, u3]);
    assert.equal(queuedBehind(c), r1);
  });

  it("un rappel écrit par le service entre la réponse et eux ne compte pas", () => {
    const r1 = reply("orion");
    const c = conversation([user(), r1, reply("orion", { reminder: { jobId: "r", key: "orion:r", name: "Rappel" } }), user({ delivery: "queued" })]);
    assert.equal(queuedBehind(c), r1);
  });

  it("rien en file : rien à reprendre", () => {
    const r1 = reply("orion");
    const c = conversation([user(), r1, user()]);
    assert.equal(queuedBehind(c), undefined);
    assert.deepEqual(queuedAfter(c, r1), []);
  });
});
