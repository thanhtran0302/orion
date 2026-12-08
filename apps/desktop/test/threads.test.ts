/**
 * Les fils (ticket #24, partie c) : d'où un fil peut s'ouvrir, son titre, trois au plus (src/shared/threads.ts), ce que
 * l'agent reçoit à son premier tour (src/main/threadText.ts), et la liste et la suppression en cascade
 * (src/main/conversations.ts, avec un faux Electron). Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { Agent, ChatMessage, Conversation } from "../src/shared/types.ts";

// Le code importe ses voisins sans extension (Vite s'en charge) : ici, on ajoute « .ts ». Electron : juste son dossier.
const userData = mkdtempSync(join(tmpdir(), "orion-threads-"));
after(() => rmSync(userData, { recursive: true, force: true }));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "electron") {
      const source = `export const app = { getPath: () => ${JSON.stringify(userData)} }; export const safeStorage = {};`;
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
    }
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});
const { MAX_THREADS, THREADS_FULL, bringBack, canThread, forkPoint, newThread, threadTitle } = await import("../src/shared/threads.ts");
const { needsIntro, threadIntro } = await import("../src/main/threadText.ts");
const { loadAgents } = await import("../src/main/agents.ts");
const { allConversations, createThread, dropConversation, flush, getConversation, putConversation, putMessage, removeConversation, summaries } = await import("../src/main/conversations.ts");
const { takeRemovals } = await import("../src/main/changes.ts");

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
const ids = (i: number) => ({ id: `t${i}`, session: `orion-t${i}` });
const nobody = () => false;

describe("d'où un fil s'ouvre", () => {
  it("d'une conversation directe, avec un agent ou libre", () => {
    assert.ok(canThread(conversation([]), nobody));
    assert.ok(canThread(conversation([], { agentIds: [] }), nobody));
  });

  it("ni d'un groupe, ni du fil d'une mission, ni d'un autre fil", () => {
    assert.ok(!canThread(conversation([], { kind: "group", agentIds: ["orion", "lea"] }), nobody));
    assert.ok(!canThread(conversation([], { mission: { id: "x", parentConversationId: "c0", parentMessageId: "m0" } }), nobody));
    const thread = conversation([], { parent: { conversationId: "c0", messageId: "m0", forkedAt: 0 } });
    assert.ok(!canThread(thread, (id) => id === "c0"));
    // Sa conversation d'origine a été supprimée (sur un ancien appareil) : c'est une conversation comme une autre.
    assert.ok(canThread(thread, nobody));
  });
});

describe("le message dont part le fil", () => {
  it("par défaut, le dernier qui compte : ni PASS, ni message qui attend le réseau, ni bulle vide", () => {
    const last = reply("orion", "Free est en FTTH.");
    const messages = [user("Compare les box"), last, reply("orion", "", { status: "running" }), user("et Bouygues ?", { outbox: "waiting" })];
    assert.equal(forkPoint(messages), last);
  });

  it("celui choisi, s'il est là et parti", () => {
    const first = user("Compare les box");
    const messages = [first, reply("orion", "Free est en FTTH.")];
    assert.equal(forkPoint(messages, first.id), first);
    assert.throws(() => forkPoint(messages, "ailleurs"), /is no longer in the conversation/);
    const waiting = user("et Bouygues ?", { outbox: "waiting" });
    assert.throws(() => forkPoint([...messages, waiting], waiting.id), /hasn't gone out yet/);
  });

  it("une conversation vide : rien dont partir", () => {
    assert.throws(() => forkPoint([]), /Write in the conversation first/);
  });
});

describe("un nouveau fil", () => {
  const parent = conversation([user("Compare les box"), reply("orion", "Free est en FTTH.")], { trust: "ask" });
  const fork = parent.messages[1];

  it("le même agent, le même niveau de confiance, sa propre session, « Fil 2 »", () => {
    const thread = newThread(parent, [], fork, ids(1), 1000);
    assert.equal(thread.kind, "direct");
    assert.deepEqual(thread.agentIds, ["orion"]);
    assert.equal(thread.sessionId, "orion-t1");
    assert.notEqual(thread.sessionId, parent.sessionId);
    assert.equal(thread.trust, "ask");
    assert.equal(thread.title, "Thread 2");
    assert.deepEqual(thread.parent, { conversationId: "c1", messageId: fork.id, forkedAt: 1000 });
    assert.deepEqual(thread.messages, []);
  });

  it("le titre suivant libre : « Fil 3 », ou « Fil 2 » revenu après sa fermeture", () => {
    assert.equal(threadTitle(["Thread 2"]), "Thread 3");
    assert.equal(threadTitle(["Thread 3", "Résumé du mail"]), "Thread 2");
  });

  it("trois fils au plus", () => {
    const open = [1, 2, 3].map((i) => newThread(parent, [], fork, ids(i), i));
    assert.equal(MAX_THREADS, 3);
    assert.throws(() => newThread(parent, open, fork, ids(4), 4), { message: THREADS_FULL });
  });
});

describe("« Rapporter dans la conversation »", () => {
  it("la dernière réponse aboutie du fil, sans ses cartes", () => {
    const thread = conversation([user("Résume"), reply("orion", "Trois points.\n\n```orion-view\n{}\n```"), reply("orion", "", { status: "running" })]);
    assert.equal(bringBack(thread), "From our side thread:\n\nTrois points.");
  });

  it("rien tant qu'il n'a pas répondu", () => {
    assert.equal(bringBack(conversation([user("Résume"), reply("orion", "Je regarde", { status: "error" })])), null);
  });
});

describe("le premier tour d'un fil", () => {
  const parent = conversation([user("Compare les box"), reply("orion", "Free est en FTTH."), user("Et la fibre chez Léa ?"), reply("lea", "Elle est éligible."), user("Merci")]);
  const thread = (messages: ChatMessage[] = [], forkAt = parent.messages[3]) =>
    conversation(messages, { id: "t1", title: "Thread 2", sessionId: "orion-t1", parent: { conversationId: "c1", messageId: forkAt.id, forkedAt: forkAt.createdAt } });

  it("la conversation d'origine jusqu'au message choisi, pas au-delà, ses réponses à lui en « Toi »", () => {
    const intro = threadIntro(thread([user("Et pour ma mère ?")]), parent, orion, agents);
    assert.match(intro, /beside the conversation “Box internet”/);
    assert.match(intro, /The user: Compare les box/);
    assert.match(intro, /You: Free est en FTTH\./);
    assert.match(intro, /Léa: Elle est éligible\./);
    assert.doesNotMatch(intro, /Merci/);
    assert.ok(intro.endsWith("(End of the original conversation. Their message in this thread:)"));
  });

  it("une seule fois : dès qu'il a répondu dans le fil, sa session sait tout", () => {
    const answered = thread([user("Et pour ma mère ?"), reply("orion", "Elle aussi."), user("Et mon frère ?")]);
    assert.ok(!needsIntro(answered, "orion"));
    assert.equal(threadIntro(answered, parent, orion, agents), "");
    // Une réponse ratée ne compte pas : le prochain tour la reçoit de nouveau.
    assert.ok(needsIntro(thread([user("Et pour ma mère ?"), reply("orion", "", { status: "error" })]), "orion"));
    // Un autre agent appelé dans le fil la reçoit à son premier tour.
    assert.ok(needsIntro(answered, "lea"));
  });

  it("rien hors d'un fil, ni quand la conversation d'origine n'est plus là", () => {
    assert.equal(threadIntro(parent, parent, orion, agents), "");
    assert.equal(threadIntro(thread(), undefined, orion, agents), "");
  });

  it("le message choisi supprimé depuis : ce qui avait été écrit quand le fil s'est ouvert", () => {
    const gone = thread([], { ...parent.messages[1], id: "disparu" });
    const intro = threadIntro(gone, parent, orion, agents);
    assert.match(intro, /Free est en FTTH/);
    assert.doesNotMatch(intro, /Elle est éligible/);
  });

  it("au plus 30 messages et 30 000 caractères, les plus récents, et le nombre de ceux laissés", () => {
    const long = conversation(Array.from({ length: 40 }, (_, i) => (i % 2 ? reply("orion", `réponse ${i}`) : user(`question ${i}`))));
    const intro = threadIntro(thread([], long.messages.at(-1)), long, orion, agents);
    assert.match(intro, /\(10 older messages not included\)/);
    assert.doesNotMatch(intro, /question 8\b/);
    assert.match(intro, /question 10\b/);
    const big = conversation(Array.from({ length: 10 }, () => user("x".repeat(5_000))));
    const capped = threadIntro(thread([], big.messages.at(-1)), big, orion, agents);
    assert.ok(capped.length < 32_000);
    assert.match(capped, /\(5 older messages not included\)/);
  });

  it("une réponse encore en cours quand le fil s'est ouvert le dit", () => {
    const working = conversation([user("Compare les box"), reply("orion", "Je compare", { status: "running" })]);
    assert.match(threadIntro(thread([], working.messages[1]), working, orion, agents), /You: Je compare\n\(reply still being written\)/);
  });
});

describe("les fils dans l'app (conversations.ts)", () => {
  loadAgents();
  const main = conversation([user("Compare les box"), reply("orion", "Free est en FTTH.")], { id: "main", title: "Box internet", updatedAt: 1 });
  const { messages: _messages, ...meta } = main;
  putConversation(meta);
  for (const m of main.messages) putMessage("main", m);

  it("s'ouvre depuis le dernier message, sous sa conversation dans la liste", () => {
    const thread = createThread("main");
    assert.equal(thread.parent?.messageId, main.messages[1].id);
    assert.equal(getConversation("main")?.messages.length, 2, "rien ne change dans la conversation d'origine");
    assert.equal(summaries().find((s) => s.id === thread.id)?.threadOf, "main");
    assert.equal(summaries().find((s) => s.id === "main")?.threadOf, undefined);
    assert.throws(() => createThread(thread.id), /not from a group or another thread/);
  });

  it("trois au plus, puis supprimés avec leur conversation", () => {
    createThread("main", main.messages[0].id);
    createThread("main");
    assert.throws(() => createThread("main"), { message: THREADS_FULL });
    const threads = allConversations().filter((c) => c.parent?.conversationId === "main");
    assert.equal(threads.length, 3);
    assert.deepEqual(new Set(threads.map((t) => t.title)), new Set(["Thread 2", "Thread 3", "Thread 4"]));
    takeRemovals();
    const gone = removeConversation("main");
    assert.equal(gone.length, 4);
    assert.equal(allConversations().length, 0);
    // Tes autres appareils les suppriment aussi, chacun.
    assert.deepEqual(new Set(takeRemovals().map((r) => `${r.kind}:${r.id}`)), new Set(gone.map((id) => `conversation:${id}`)));
  });

  it("un fil dont la conversation d'origine a disparu ailleurs : une conversation comme une autre", () => {
    putConversation(meta);
    for (const m of main.messages) putMessage("main", m);
    const thread = createThread("main");
    putMessage(thread.id, user("Et pour ma mère ?"));
    // Une vieille app a supprimé la conversation seule : son fil reste ici, hors de tout fil.
    dropConversation("main");
    assert.equal(summaries().find((s) => s.id === thread.id)?.threadOf, undefined);
    assert.equal(createThread(thread.id).parent?.conversationId, thread.id);
    flush(); // l'écriture regroupée part maintenant, avant que le dossier soit effacé
  });
});
