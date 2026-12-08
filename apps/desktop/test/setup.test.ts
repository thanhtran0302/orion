/**
 * « Configure-moi » (ticket 18, src/shared/setup.ts) : quel agent le propose, combien de temps la configuration dure,
 * la phrase écrite à l'avance, et la carte de la fiche. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Agent, ChatMessage, Conversation } from "../src/shared/types.ts";
import { blankAgent, offersSetup, parseAgentUpdate, SETUP_MAX_MESSAGES, setupActive, setupGreeting, setupOffer } from "../src/shared/setup.ts";

const zoe: Agent = { id: "zoe", name: "Zoé", role: "", instructions: "", color: "pink", createdAt: 0, updatedAt: 0 };
const conversation = (patch: Partial<Conversation> = {}): Conversation => ({ id: "c", kind: "direct", title: "", agentIds: ["zoe"], sessionId: "s", createdAt: 0, updatedAt: 0, messages: [], ...patch });
const user = (text: string, createdAt: number): ChatMessage => ({ id: `u${createdAt}`, role: "user", text, createdAt });

describe("un agent vierge propose « Configure-moi »", () => {
  it("un prénom seul : vierge ; un rôle ou une mission : non ; Orion jamais", () => {
    assert.equal(blankAgent(zoe), true);
    assert.equal(blankAgent({ ...zoe, role: "Trie mes mails" }), false);
    assert.equal(blankAgent({ ...zoe, instructions: "Chaque matin…" }), false);
    assert.equal(blankAgent({ ...zoe, master: true }), false);
  });

  it("la carte : sa conversation directe, encore vide", () => {
    assert.equal(offersSetup(conversation(), zoe), true);
    assert.equal(offersSetup(conversation({ messages: [user("Bonjour", 1)] }), zoe), false);
    assert.equal(offersSetup(conversation({ kind: "group", agentIds: ["zoe", "orion"] }), zoe), false);
    assert.equal(offersSetup(conversation({ setup: { at: 1 } }), zoe), false);
    assert.equal(offersSetup(conversation(), { ...zoe, role: "Trie mes mails" }), false);
  });

  it("la phrase de la carte et la réponse écrite à l'avance, au tutoiement ou au vouvoiement", () => {
    assert.equal(setupOffer("Zoé"), "I'm Zoé. Tell me what you expect from me: I'll set myself up in a few questions.");
    assert.match(setupGreeting("tu"), /^Great! Tell me in a few words what you want me to do\. For example: “sort my emails every morning” or “watch ticket prices to Lisbon”\./);
    assert.match(setupGreeting("vous"), /^Great! Tell me in a few words what you'd like me to do\. For example: “sort my emails every morning” or “watch ticket prices to Lisbon”\./);
  });
});

describe("la configuration dure…", () => {
  const at = 100;
  const asked = (n: number, last = "D'accord") => Array.from({ length: n }, (_, i) => user(i === n - 1 ? last : "Oui", at + i + 1));

  it("tant que sa fiche est vide, jusqu'à 6 messages de l'utilisateur", () => {
    assert.equal(setupActive(conversation({ setup: { at }, messages: asked(1) }), zoe), true);
    assert.equal(setupActive(conversation({ setup: { at }, messages: asked(SETUP_MAX_MESSAGES) }), zoe), true);
    assert.equal(setupActive(conversation({ setup: { at }, messages: asked(SETUP_MAX_MESSAGES + 1) }), zoe), false);
  });

  it("s'arrête quand la fiche est appliquée, ou sur « annule »", () => {
    assert.equal(setupActive(conversation({ setup: { at }, messages: asked(2) }), { ...zoe, role: "Trie mes mails" }), false);
    assert.equal(setupActive(conversation({ setup: { at }, messages: asked(2, "Annule, je vais le faire moi-même") }), zoe), false);
    assert.equal(setupActive(conversation({ messages: asked(1) }), zoe), false);
  });
});

describe("la carte « Ma fiche » (bloc orion-agent-update)", () => {
  it("un rôle et une mission, et le prénom quand c'est Orion qui l'écrit", () => {
    assert.deepEqual(parseAgentUpdate('{"role": "Trie tes mails chaque matin.", "instructions": "Chaque matin à 8 h, lis…"}'), { role: "Trie tes mails chaque matin.", instructions: "Chaque matin à 8 h, lis…" });
    assert.deepEqual(parseAgentUpdate('{"name": "Zoé", "role": "Trie tes mails."}'), { name: "Zoé", role: "Trie tes mails.", instructions: "" });
  });

  it("encore en cours d'écriture, vide ou illisible : rien", () => {
    assert.equal(parseAgentUpdate('{"role": "Trie'), null);
    assert.equal(parseAgentUpdate('{"name": "Zoé"}'), null);
    assert.equal(parseAgentUpdate("[1, 2]"), null);
  });

  it("les limites d'une fiche : rôle 140, mission 4 000", () => {
    const block = parseAgentUpdate(JSON.stringify({ role: "r".repeat(200), instructions: "m".repeat(5000) }))!;
    assert.equal(block.role.length, 140);
    assert.equal(block.instructions.length, 4000);
  });
});
