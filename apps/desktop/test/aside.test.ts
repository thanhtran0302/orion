/**
 * La question à côté (src/main/asideText.ts) : qui répond, ce que l'agent voit de la conversation à la place de sa
 * session, et quand il faut l'arrêter parce qu'il veut agir. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { acts, asideMessage, historyOf, speakerOf } from "../src/main/asideText.ts";
import type { Agent, ChatMessage, Conversation } from "../src/shared/types.ts";

const agent = (id: string, name: string, extra: Partial<Agent> = {}): Agent => ({ id, name, role: "", instructions: "", color: "blue", createdAt: 0, updatedAt: 0, ...extra });
const orion = agent("orion", "Orion", { master: true });
const lea = agent("lea", "Léa");
const agents = [orion, lea];

let n = 0;
const user = (text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: `m${++n}`, role: "user", text, createdAt: n, ...extra });
const reply = (agentId: string | undefined, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m${++n}`,
  role: "assistant",
  agentId,
  text,
  createdAt: n,
  status: "done",
  ...extra,
});
const conversation = (messages: ChatMessage[], extra: Partial<Conversation> = {}): Conversation => ({
  id: "c1",
  kind: "direct",
  title: "Box internet",
  agentIds: ["orion"],
  sessionId: "orion-c1",
  createdAt: 0,
  updatedAt: 0,
  messages,
  ...extra,
});

describe("qui répond", () => {
  it("le titulaire d'une conversation directe, l'assistant d'une conversation libre", () => {
    assert.equal(speakerOf(conversation([]), agents, "lea"), orion);
    assert.equal(speakerOf(conversation([], { agentIds: [] }), agents), undefined);
  });

  it("dans un groupe : le membre choisi, sinon l'auteur de la dernière réponse, sinon l'agent maître", () => {
    const group = conversation([user("Salut"), reply("lea", "Bonjour")], { kind: "group", agentIds: ["orion", "lea"] });
    assert.equal(speakerOf(group, agents, "orion"), orion);
    assert.equal(speakerOf(group, agents), lea);
    assert.equal(speakerOf({ ...group, messages: [] }, agents), orion);
    assert.equal(speakerOf(group, agents, "inconnu"), lea);
  });
});

describe("ce que l'agent voit de la conversation", () => {
  it("conversation directe : ses réponses sont les siennes, sans nom devant", () => {
    const history = historyOf(conversation([user("Compare les box"), reply("orion", "Free est en FTTH.")]), agents, orion);
    assert.deepEqual(history, [
      { role: "user", content: "Compare les box" },
      { role: "assistant", content: "Free est en FTTH." },
    ]);
  });

  it("groupe : les autres lui parviennent précédés de leur nom, à la suite dans un seul message", () => {
    const group = conversation([user("Un avis ?"), reply("lea", "Prends Free."), reply("orion", "D'accord avec Léa.")], { kind: "group", agentIds: ["orion", "lea"] });
    assert.deepEqual(historyOf(group, agents, orion), [
      { role: "user", content: "The user: Un avis ?\n\nLéa: Prends Free." },
      { role: "assistant", content: "D'accord avec Léa." },
    ]);
  });

  it("ni les PASS ni les bulles vides ; une réponse en cours le dit", () => {
    const history = historyOf(
      conversation([user("Cherche"), reply("orion", "PASS", { status: "passed" }), reply("orion", "", { status: "running" }), reply("orion", "Je regarde", { status: "running" })]),
      agents,
      orion,
    );
    assert.deepEqual(history, [
      { role: "user", content: "Cherche" },
      { role: "assistant", content: "Je regarde\n(reply still being written)" },
    ]);
  });

  it("30 messages au plus", () => {
    const many = Array.from({ length: 40 }, (_, i) => (i % 2 ? reply("orion", `R${i}`) : user(`Q${i}`)));
    const history = historyOf(conversation(many), agents, orion);
    assert.equal(history.length, 30);
    assert.equal(history[0].content, "Q10");
  });
});

describe("le message de la question à côté", () => {
  it("une question suit la conversation, qui finit par l'agent", () => {
    const message = asideMessage(conversation([user("Compare les box"), reply("orion", "Free est en FTTH.")]), agents, [], orion, { question: " C'est quoi FTTH ? " });
    assert.equal(message.rewrite, false);
    assert.equal(message.question, "C'est quoi FTTH ?");
    assert.equal(message.history.length, 2);
    assert.match(message.text, /^\(The user's side question, outside the conversation: they won't see it in the thread\.\)\n\nC'est quoi FTTH \?/);
  });

  it("la conversation finit par l'utilisateur : son dernier message part avec la question", () => {
    const message = asideMessage(conversation([user("Bonjour"), reply("orion", "Salut"), user("Compare les box")]), agents, [], orion, { question: "FTTH ?" });
    assert.equal(message.history.at(-1)?.role, "assistant");
    assert.match(message.text, /^Compare les box\n\n\(The user's side question, outside the conversation: they won't see it in the thread\.\)\n\nFTTH \?/);
  });

  it("l'historique coupé commence par l'agent : une ligne le dit, côté utilisateur", () => {
    // 31 messages : le premier gardé (le 2e) est une réponse d'Orion.
    const many = Array.from({ length: 31 }, (_, i) => (i % 2 ? reply("orion", `R${i}`) : user(`Q${i}`)));
    const message = asideMessage(conversation(many), agents, [], orion, { question: "Et donc ?" });
    assert.deepEqual(message.history.slice(0, 2), [
      { role: "user", content: "(Older messages aren't included.)" },
      { role: "assistant", content: "R1" },
    ]);
  });

  it("les échanges précédents du panneau reviennent pour la question suivante", () => {
    const earlier = [{ question: "C'est quoi FTTH ?", answer: "La fibre jusqu'à chez toi." }];
    const message = asideMessage(conversation([user("Box"), reply("orion", "Free")]), agents, earlier, orion, { question: "Et FTTB ?" });
    assert.deepEqual(message.history, [
      { role: "user", content: "Box" },
      { role: "assistant", content: "Free" },
      { role: "user", content: "(Side question) C'est quoi FTTH ?" },
      { role: "assistant", content: "La fibre jusqu'à chez toi." },
    ]);
  });

  it("« Expliquer » cite le passage, avec la conversation", () => {
    const message = asideMessage(conversation([user("Box"), reply("orion", "Free est en FTTH.")]), agents, [], orion, { selection: { text: "en FTTH", action: "explain" } });
    assert.equal(message.rewrite, false);
    assert.equal(message.history.length, 2);
    assert.match(message.text, /> en FTTH$/);
  });

  it("« Raccourcir » et « Ton » : le passage seul, sans la conversation", () => {
    const convo = conversation([user("Box"), reply("orion", "Free")]);
    const shorter = asideMessage(convo, agents, [], orion, { selection: { text: "Un long brouillon", action: "shorten" } });
    assert.deepEqual([shorter.rewrite, shorter.history], [true, []]);
    assert.equal(shorter.text, "Shorten this text, keeping its meaning and tone.\n\nUn long brouillon");
    const polite = asideMessage(convo, agents, [], orion, { selection: { text: "Envoie.", action: "tone", tone: "polite" } });
    assert.equal(polite.text, "Rewrite this text in a more polite tone.\n\nEnvoie.");
  });
});

describe("l'agent veut agir", () => {
  it("un outil, un sous-agent, un feu vert ou une question l'arrêtent", () => {
    for (const event of ["tool.started", "subagent.start", "clarify.request", "approval.request", "approval.required"]) assert.equal(acts(event), true, event);
  });

  it("le texte, la fin, et une réponse déjà donnée ne l'arrêtent pas", () => {
    for (const event of ["message.delta", "message.interim", "run.completed", "tool.completed", "approval.responded", "approval.settled"]) assert.equal(acts(event), false, event);
  });
});
