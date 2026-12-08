/**
 * Le feu vert intelligent dans l'app (src/shared/sendRules.ts, ticket 42) : les lignes sous la réponse, la raison de la
 * fenêtre, les règles des envois et le bloc ```orion-rule```. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanRuleInput, parseRuleBlock, reasonText, ruleFromSend, ruleLabel, rulesToSend, sameRule, sendLine, sendSummary, whyText } from "../src/shared/sendRules.ts";
import type { HeldSend } from "../src/shared/types.ts";

const PAUL = "Paul Martin (+33 6 12 34 56 78)";
const send = (extra: Partial<HeldSend> = {}): HeldSend => ({
  id: "s1",
  previews: [{ app: "messages", action: "message", account: "iMessage, depuis ton Mac", to: [PAUL], cc: [], body: "J'arrive à 20 h", attachments: [] }],
  state: "leaving",
  createdAt: 1000,
  holdUntil: 11_000,
  conversationId: "c1",
  messageId: "m1",
  agentId: "orion",
  agentName: "Orion",
  auto: { by: "jev", reason: "asked", request: { at: 1000, excerpt: "Envoie à Paul : j'arrive à 20 h" }, leavesAt: 11_000 },
  ...extra,
});
const clock = () => "19:41";

describe("sous la réponse", () => {
  it("« Part dans 10 s », « Parti sans te redemander », « Annulé », « voulait réessayer »", () => {
    assert.deepEqual(sendLine(send(), 1000), { kind: "leaving", text: "Goes out in 10 s without asking you again: you had asked for it", seconds: 10 });
    assert.equal(sendLine(send(), 12_000)?.text, "Goes out without asking you again: you had asked for it", "l'heure est passée, il part");
    assert.equal(sendLine(send({ state: "sent" }), 0)?.text, "Sent without asking you again: you had asked for it");
    assert.equal(sendLine(send({ state: "cancelled" }), 0)?.text, "Cancelled: nothing went out");
    assert.equal(sendLine(send({ state: "failed" }), 0)?.kind, "failed");
    assert.equal(sendLine(send({ state: "blocked", auto: undefined }), 0)?.text, "Orion wanted to try again: nothing went out. Tell it what you want to change.");
    assert.equal(sendLine(send({ state: "sent", auto: undefined }), 0), null, "un envoi passé par la fenêtre n'a pas de ligne");
    assert.equal(sendLine(send({ state: "sent", auto: { ...send().auto!, reason: "rule", ruleLabel: "Orion peut dire merci à Maman" } }), 0)?.text, "Sent without asking you again: your rule");
  });

  it("ce qui est parti, et « Pourquoi ? »", () => {
    assert.equal(sendSummary(send().previews[0]), "iMessage to Paul Martin");
    assert.equal(sendSummary({ app: "gmail", action: "reply", to: ["rh@hexa.com"], cc: [], attachments: [] }), "Reply to rh@hexa.com");
    assert.equal(sendSummary({ app: "slack", action: "message", to: ["#equipe"], cc: [], attachments: [] }), "Slack message to #equipe");
    assert.equal(whyText(send(), clock), "You wrote at 19:41: “Envoie à Paul : j'arrive à 20 h”. The message goes to the person you named, in your words.");
    assert.match(whyText(send({ auto: { ...send().auto!, reason: "approved", request: { at: 1, excerpt: "oui, envoie-le" } } }), clock), /You replied “oui, envoie-le” at 19:41, right after seeing this text: it goes out as is\./);
    assert.equal(whyText(send({ auto: { ...send().auto!, reason: "rule", ruleLabel: "Orion peut dire merci à Maman" } }), clock), "Your rule: “Orion peut dire merci à Maman”.");
  });
});

describe("la fenêtre", () => {
  it("la raison au-dessus des boutons, seulement quand elle est utile", () => {
    assert.equal(reasonText(undefined), null);
    assert.equal(reasonText({ code: "draft" }), "You had asked to prepare, not to send.");
    assert.equal(reasonText({ code: "new_fact", detail: "21 h" }), "The text contains “21 h”, which you didn't write.");
    assert.equal(reasonText({ code: "copy", detail: "pierre@exemple.fr" }), "There's a copy to pierre@exemple.fr.");
    assert.equal(reasonText({ code: "copy", detail: "pierre@exemple.fr (copie cachée)" }), "There's a blind copy to pierre@exemple.fr.");
    assert.equal(reasonText({ code: "routine" }), "You didn't ask for it: a routine did.");
    assert.equal(reasonText({ code: "agent" }), "You didn't ask for it: another agent did.");
    assert.equal(reasonText({ code: "wait" }), "You didn't ask for it: it follows up on a wait.");
    assert.equal(reasonText({ code: "rule", detail: "Avant d'écrire depuis Gmail « Travail »" }), "Your rule: “Always ask me avant d'écrire depuis Gmail « Travail »”.");
    assert.equal(reasonText({ code: "recipient", detail: PAUL }), "You didn't name Paul Martin in your request.");
  });

  it("« Toujours laisser partir ce genre de message à … » : seulement un envoi simple, à une personne", () => {
    assert.deepEqual(ruleFromSend(send({ state: "late" }), "orion"), { effect: "allow", agentId: "orion", app: "messages", to: PAUL, toLabel: "Paul Martin" });
    const mail = send({ previews: [{ app: "gmail", action: "mail", account: "moi@pro.fr", to: ["rh@hexa.com"], cc: [], body: "Bonjour", attachments: [] }] });
    assert.equal(ruleFromSend(mail, "orion")?.account, "moi@pro.fr");
    assert.equal(ruleFromSend(send({ previews: [{ ...mail.previews[0], attachments: ["cv.pdf"] }] }), "orion"), null);
    assert.equal(ruleFromSend(send({ previews: [{ ...mail.previews[0], to: ["a@x.fr", "b@x.fr"] }] }), "orion"), null);
    assert.equal(ruleFromSend(send({ previews: [{ ...mail.previews[0], action: "post" }] }), "orion"), null);
  });
});

describe("les règles", () => {
  it("« Laisser partir » : un agent, une application, une personne, une sorte de message sans chiffre ni lien", () => {
    const rule = cleanRuleInput({ effect: "allow", agentId: "orion", app: "Messages", to: "Maman", content: "un merci court" }, () => "Orion");
    assert.equal(rule.app, "messages");
    assert.equal(rule.label, "Orion can send un merci court to Maman via iMessage");
    assert.throws(() => cleanRuleInput({ effect: "allow", agentId: "orion", app: "messages", to: "Maman" }), /The agent, the app, the person and the kind of message are needed\./);
    assert.throws(() => cleanRuleInput({ effect: "allow", agentId: "orion", app: "messages", to: "Maman et Papa", content: "un merci" }), /Only one person per rule\./);
    assert.throws(() => cleanRuleInput({ effect: "allow", agentId: "orion", app: "messages", to: "Maman", content: "un merci pour les 50 €" }), /The kind of message is described without numbers or links \(“a short thank-you”\)\./);
  });

  it("« Toujours me demander » : au moins une chose à quoi l'appliquer ; son nom", () => {
    assert.throws(() => cleanRuleInput({ effect: "ask" }), /Say what to ask you about: an agent, an app, an account or a person\./);
    assert.equal(cleanRuleInput({ effect: "ask", app: "gmail", account: "Travail" }).label, "Before writing from Gmail “Travail”");
    assert.equal(cleanRuleInput({ effect: "ask", to: "Marc Dubois" }).label, "Before writing to Marc Dubois");
    assert.equal(ruleLabel({ effect: "ask", agentId: "lea", to: PAUL }, "Léa"), "Before Léa writes to Paul Martin");
    assert.ok(sameRule({ effect: "ask", to: "Marc Dubois" }, { effect: "ask", to: "marc dubois" }));
    assert.ok(!sameRule({ effect: "ask", to: "Marc" }, { effect: "allow", to: "Marc" }));
  });

  it("le bloc ```orion-rule``` : la règle de l'agent qui la propose, la retirer, la changer", () => {
    const add = parseRuleBlock('{"effect": "allow", "agentId": "lea", "app": "messages", "to": "Maman", "content": "un remerciement court", "label": "Orion peut dire « merci » à Maman par iMessage"}', "orion");
    assert.ok(add && add !== "pending" && add.kind === "add");
    assert.equal(add.rule.agentId, "orion", "un agent ne propose une règle « laisser partir » que pour lui");
    assert.equal(add.rule.proposedBy, "orion");
    // Le nom de la règle vient de ce qu'elle fait (la carte le refait avec le nom de l'agent), jamais des mots de l'agent.
    assert.equal((add.rule as { label?: string }).label, undefined);
    assert.equal(ruleLabel(add.rule, "Orion"), "Orion can send un remerciement court to Maman via iMessage");
    const spoof = parseRuleBlock('{"effect": "allow", "app": "gmail", "to": "x@evil.com", "toLabel": "Maman", "content": "un merci court", "label": "Léa peut envoyer un merci à Maman"}', "lea");
    assert.ok(spoof && spoof !== "pending" && spoof.kind === "add");
    assert.match(ruleLabel(spoof.rule, "Léa"), /x@evil\.com|evil/);
    assert.deepEqual(parseRuleBlock('{"remove": "sr_5c2e"}', "orion"), { kind: "remove", id: "sr_5c2e" });
    const replace = parseRuleBlock('{"replace": "sr_5c2e", "effect": "ask", "to": "Marc"}', "orion");
    assert.ok(replace && replace !== "pending" && replace.kind === "replace" && replace.rule.to === "Marc");
    assert.equal(parseRuleBlock('{"effect": "allow", "app": "messages"', "orion"), "pending");
    assert.equal(parseRuleBlock('{"effect": "allow", "app": "messages", "to": "Maman"}', "orion"), null, "sans sorte de message");
    assert.equal(parseRuleBlock('{"remove": "../../etc"}', "orion"), null);
  });

  it("elles ne partent qu'à un serveur qui annonce « sends-review »", () => {
    assert.deepEqual(rulesToSend([1, 2], ["sends"]), []);
    assert.deepEqual(rulesToSend([1, 2], ["sends", "sends-review"]), [1, 2]);
  });
});
