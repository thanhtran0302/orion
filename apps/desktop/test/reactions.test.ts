/**
 * Les réactions (src/shared/reactions.ts, src/main/reactions.ts) : ta réaction sur une réponse et ce que l'agent en
 * apprend au message suivant ; un « merci » qui ne fait pas travailler l'agent, et quand il travaille quand même (une
 * question en suspens, une réponse en cours, un « ok » sans Jev). Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import type { ChatMessage, Conversation } from "../src/shared/types.ts";

// Le code importe ses voisins sans extension (Vite s'en charge) : ici, on ajoute « .ts ».
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});
const { REACTIONS, ackReaction, asksSomething, autoReactionNote, emojisOnly, maybeAck, reactionNote, thanksOnly, userReaction, withUserReaction } = await import("../src/shared/reactions.ts");
const { dropAutoReaction, react, reactInstead } = await import("../src/main/reactions.ts");

let n = 0;
const user = (text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: `m${++n}`, role: "user", text, createdAt: n * 1000, ...extra });
const reply = (agentId: string | undefined, text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m${++n}`,
  role: "assistant",
  agentId,
  text,
  createdAt: n * 1000,
  status: "done",
  ...extra,
});
const conversation = (messages: ChatMessage[], extra: Partial<Conversation> = {}): Conversation => ({
  id: "c1",
  kind: "direct",
  title: "Train",
  agentIds: ["lea"],
  sessionId: "lea-c1",
  createdAt: 0,
  updatedAt: 0,
  messages,
  ...extra,
});
const published: ChatMessage[] = [];
const publish = (_c: Conversation, m: ChatMessage) => void published.push(m);

describe("un message qui ne fait que remercier", () => {
  it("merci, avec ou sans politesse, ou un emoji de plaisir", () => {
    for (const text of ["merci", "Merci !", "merci beaucoup", "Merci bien 🙏", "mille mercis", "merci à toi", "Thanks", "thank you so much", "🙏", "❤️", "🥰🥰", "👏🏽"]) {
      assert.ok(thanksOnly(text), text);
    }
  });

  it("pas un merci qui demande autre chose, ni un « ok » ou un 👍 qui peut être un oui", () => {
    for (const text of ["merci, et pour demain ?", "merci, envoie-le", "ok merci", "parfait merci", "top", "👍", "✅", "merci mais non", "merci pour les 3 options", "Merci de m'envoyer le lien", ""]) {
      assert.ok(!thanksOnly(text), text);
    }
  });

  it("un message court peut n'être qu'un « bien reçu » ; une question, un lien ou une mention, jamais", () => {
    assert.ok(maybeAck("ok"));
    assert.ok(maybeAck("Parfait, noté"));
    assert.ok(maybeAck("👍"));
    assert.ok(!maybeAck("ok ?"));
    assert.ok(!maybeAck("ok @Léa"));
    assert.ok(!maybeAck("ok https://exemple.fr"));
    assert.ok(!maybeAck("ok\net demain"));
    assert.ok(!maybeAck("x".repeat(61)));
  });

  it("l'agent répond d'un 👍, ou du même emoji s'il en est une", () => {
    assert.equal(ackReaction("ok"), "👍");
    assert.equal(ackReaction("😂"), "😂");
    assert.equal(ackReaction("😂😂"), "😂");
    assert.equal(ackReaction("🎉"), "👍");
    assert.deepEqual(emojisOnly("👍🏽 ❤️"), ["👍", "❤"]);
    assert.equal(emojisOnly("ok 👍"), null);
  });

  it("une réponse attend quelque chose : une question à la fin, une carte en suspens", () => {
    assert.ok(asksSomething(reply("lea", "Voilà trois trains.\n\nTu veux que je réserve le premier ?")));
    assert.ok(asksSomething(reply("lea", "Tu veux que je réserve ?\n— Léa")));
    assert.ok(!asksSomething(reply("lea", "C'est réservé : https://sncf.fr/billet?id=4.")));
    assert.ok(!asksSomething(reply("lea", "Pourquoi ? Parce que c'est moins cher.\n\nJ'ai réservé le premier.\nBon voyage.\nÀ bientôt.")));
    assert.ok(asksSomething(reply("lea", "Je lance.", { approvals: [{ id: "a1", detail: "rm", state: "pending" } as never] })));
  });
});

describe("ta réaction sur une réponse", () => {
  it("se pose, se change, se retire ; la réaction d'un agent reste", () => {
    const agent = { emoji: "❤️", from: "agent" as const, agentId: "lea", at: 1, auto: true as const };
    const one = withUserReaction(undefined, "👍", 10);
    assert.deepEqual(one, [{ emoji: "👍", from: "user", at: 10 }]);
    assert.deepEqual(withUserReaction(one, "😂", 11), [{ emoji: "😂", from: "user", at: 11 }]);
    assert.equal(withUserReaction(one, null, 12), undefined);
    assert.deepEqual(withUserReaction([agent], null, 12), [agent]);
    assert.equal(REACTIONS.length, 6);
  });

  it("seulement sur la réponse d'un agent, et seulement les emojis du sélecteur ; elle part aux autres appareils", () => {
    const answer = reply("lea", "Le train de 8 h.");
    const c = conversation([user("Un train ?"), answer]);
    published.length = 0;
    react(c, answer.id, "👍", publish);
    assert.equal(userReaction(answer)?.emoji, "👍");
    assert.equal(published[0], answer);
    react(c, answer.id, null, publish);
    assert.equal(answer.reactions, undefined);
    assert.throws(() => react(c, answer.id, "🦄", publish), /This reaction doesn't exist\./);
    assert.throws(() => react(c, c.messages[0].id, "👍", publish), /This reply no longer exists\./);
  });

  it("l'agent l'apprend au message suivant, en une ligne : seulement les siennes, seulement celles qu'il ne connaît pas", () => {
    const first = reply("lea", "Le **train** de 8 h, voie 4. " + "Puis le bus. ".repeat(10));
    const other = reply("marc", "Le bus de 9 h.");
    const messages = [user("Un train ?"), first, other];
    first.reactions = [{ emoji: "👍", from: "user", at: first.createdAt + 500 }];
    other.reactions = [{ emoji: "❤️", from: "user", at: other.createdAt + 500 }];
    const note = reactionNote(messages, "lea");
    assert.match(note, /^\(Since your last reply, the user reacted without writing anything: 👍 to “Le train de 8 h, voie 4\. Puis le bus\. Puis le bus\. Puis le b…”\. No need to reply to it\.\)/);
    assert.match(note, /\(Since your last reply, the user reacted without writing anything: 👍 to “Le train de 8 h, voie 4\. Puis le bus\. Puis le bus\. Puis le b…”\. No need to reply to it\.\)/);
    assert.doesNotMatch(note, /❤️/, "pas celle sur la réponse de Marc");
    assert.equal(reactionNote(messages, "marc").includes("❤️"), true);
    // Elle a répondu depuis : sa session l'a eue avec ce message-là.
    const later = reply("lea", "Le retour à 18 h.", { createdAt: first.createdAt + 900 });
    assert.equal(reactionNote([...messages, later], "lea"), "");
    // Une réponse en cours (« Réessayer ») ne compte pas : la réaction n'a pas encore été dite.
    assert.notEqual(reactionNote([...messages, { ...later, status: "running" }], "lea"), "");
    // L'assistant d'une conversation libre (sans agent).
    const free = reply(undefined, "Bonjour.", { reactions: [{ emoji: "😂", from: "user", at: Number.MAX_SAFE_INTEGER }] });
    assert.match(reactionNote([free], undefined), /\(Since your last reply, the user reacted without writing anything: 😂 to “Bonjour\.”\. No need to reply to it\.\)/);
    assert.equal(reactionNote([user("Salut")], "lea"), "");
  });
});

describe("l'agent réagit au lieu de répondre", () => {
  it("un merci après une réponse finie : celui qui vient de répondre y réagit, sans travailler", async () => {
    const answer = reply("lea", "C'est réservé, bon voyage.");
    const thanks = user("merci beaucoup !");
    const c = conversation([user("Réserve le train"), answer, thanks]);
    published.length = 0;
    assert.equal(await reactInstead(c, thanks, publish), true);
    assert.equal(thanks.reactions?.length, 1);
    const [r] = thanks.reactions!;
    assert.deepEqual({ ...r, at: 0 }, { emoji: "❤️", from: "agent", agentId: "lea", at: 0, auto: true });
    assert.equal(published.at(-1), thanks);
    // L'agent le lit avec le message suivant, en sachant qu'il n'a pas à y revenir.
    assert.equal(autoReactionNote(thanks, "lea"), "(It didn't call for a reply: you reacted with ❤️. Don't come back to it.)");
    assert.equal(autoReactionNote(thanks, "marc"), "(It didn't call for a reply: it got ❤️. Don't come back to it.)");
    // Un deuxième merci derrière : de même.
    const again = user("merci encore");
    c.messages.push(again);
    assert.equal(await reactInstead(c, again, publish), true);
    // « Lui faire répondre » : la réaction s'efface.
    dropAutoReaction(again);
    assert.equal(again.reactions, undefined);
  });

  it("il répond quand même : sa réponse attendait quelque chose, une réponse est en cours ou a échoué, ou il y a une pièce jointe", async () => {
    const asks = conversation([user("Un train ?"), reply("lea", "Tu veux le premier ?"), user("merci")]);
    assert.equal(await reactInstead(asks, asks.messages[2], publish), false);
    const running = conversation([user("Un train ?"), reply("lea", "", { status: "running" }), user("merci")]);
    assert.equal(await reactInstead(running, running.messages[2], publish), false);
    const failed = conversation([user("Un train ?"), reply("lea", "", { status: "error" }), user("merci")]);
    assert.equal(await reactInstead(failed, failed.messages[2], publish), false);
    const first = conversation([user("merci")]);
    assert.equal(await reactInstead(first, first.messages[0], publish), false, "rien à remercier");
    const file = conversation([user("Un train ?"), reply("lea", "Voilà."), user("merci", { attachments: [{ id: "a", name: "billet.pdf", mime: "application/pdf", size: 1 }] })]);
    assert.equal(await reactInstead(file, file.messages[2], publish), false);
    // Un message resté sans réponse avant lui (pas un merci) : il attend encore sa réponse.
    const waiting = conversation([reply("lea", "Voilà."), user("Et le retour ?"), user("merci")]);
    assert.equal(await reactInstead(waiting, waiting.messages[2], publish), false);
  });

  it("un « ok » : seulement si Jev est sûr qu'il n'attend rien ; sans lui, l'agent répond", async () => {
    const c = conversation([user("Un train ?"), reply("lea", "Le train de 8 h."), user("ok")]);
    assert.equal(await reactInstead(c, c.messages[2], publish), false, "sans Jev");
    assert.equal(await reactInstead(c, c.messages[2], publish, async () => false), false, "Jev : il attend une réponse");
    assert.equal(c.messages[2].reactions, undefined);
    let judged = 0;
    const sure = async () => (judged++, true);
    assert.equal(await reactInstead(c, c.messages[2], publish, sure), true);
    assert.equal(c.messages[2].reactions?.[0].emoji, "👍");
    // Un message long, une question : Jev n'est même pas consulté.
    const long = conversation([user("Un train ?"), reply("lea", "Le train de 8 h."), user("ok, et prends aussi le retour ?")]);
    assert.equal(await reactInstead(long, long.messages[2], publish, sure), false);
    assert.equal(judged, 1);
    // Pendant que Jev jugeait, une réponse est partie : l'agent répond comme avant.
    const raced = conversation([user("Un train ?"), reply("lea", "Le train de 8 h."), user("parfait")]);
    const slow = async () => {
      raced.messages.push(reply("lea", "", { status: "running" }));
      return true;
    };
    assert.equal(await reactInstead(raced, raced.messages[2], publish, slow), false);
  });

  it("dans un groupe : un merci, oui ; le reste, c'est le choix de qui répond qui en décide", async () => {
    const group = conversation([user("Un train ?"), reply("marc", "Le train de 8 h."), reply("lea", "PASS", { status: "passed" }), user("Merci 🙏")], { kind: "group", agentIds: ["lea", "marc"] });
    assert.equal(await reactInstead(group, group.messages[3], publish), true);
    assert.equal(group.messages[3].reactions?.[0].agentId, "marc", "celui qui a répondu, pas celui qui a passé");
  });
});
