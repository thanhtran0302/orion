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
    assert.deepEqual(sendLine(send(), 1000), { kind: "leaving", text: "Part dans 10 s sans te redemander : tu l'avais demandé", seconds: 10 });
    assert.equal(sendLine(send(), 12_000)?.text, "Part sans te redemander : tu l'avais demandé", "l'heure est passée, il part");
    assert.equal(sendLine(send({ state: "sent" }), 0)?.text, "Parti sans te redemander : tu l'avais demandé");
    assert.equal(sendLine(send({ state: "cancelled" }), 0)?.text, "Annulé : rien n'est parti");
    assert.equal(sendLine(send({ state: "failed" }), 0)?.kind, "failed");
    assert.equal(sendLine(send({ state: "blocked", auto: undefined }), 0)?.text, "Orion voulait réessayer : rien n'est parti. Dis-lui ce que tu veux changer.");
    assert.equal(sendLine(send({ state: "sent", auto: undefined }), 0), null, "un envoi passé par la fenêtre n'a pas de ligne");
    assert.equal(sendLine(send({ state: "sent", auto: { ...send().auto!, reason: "rule", ruleLabel: "Orion peut dire merci à Maman" } }), 0)?.text, "Parti sans te redemander : ta règle");
  });

  it("ce qui est parti, et « Pourquoi ? »", () => {
    assert.equal(sendSummary(send().previews[0]), "iMessage à Paul Martin");
    assert.equal(sendSummary({ app: "gmail", action: "reply", to: ["rh@hexa.com"], cc: [], attachments: [] }), "Réponse à rh@hexa.com");
    assert.equal(sendSummary({ app: "slack", action: "message", to: ["#equipe"], cc: [], attachments: [] }), "Message Slack à #equipe");
    assert.equal(whyText(send(), clock), "Tu as écrit à 19:41 : « Envoie à Paul : j'arrive à 20 h ». Le message part à la personne que tu as nommée, avec tes mots.");
    assert.match(whyText(send({ auto: { ...send().auto!, reason: "approved", request: { at: 1, excerpt: "oui, envoie-le" } } }), clock), /Tu as répondu « oui, envoie-le » à 19:41/);
    assert.equal(whyText(send({ auto: { ...send().auto!, reason: "rule", ruleLabel: "Orion peut dire merci à Maman" } }), clock), "Ta règle : « Orion peut dire merci à Maman ».");
  });
});

describe("la fenêtre", () => {
  it("la raison au-dessus des boutons, seulement quand elle est utile", () => {
    assert.equal(reasonText(undefined), null);
    assert.equal(reasonText({ code: "draft" }), "Tu avais demandé de préparer, pas d'envoyer.");
    assert.equal(reasonText({ code: "new_fact", detail: "21 h" }), "Le texte contient « 21 h », que tu n'as pas écrit.");
    assert.equal(reasonText({ code: "copy", detail: "pierre@exemple.fr" }), "Il y a une copie à pierre@exemple.fr.");
    assert.equal(reasonText({ code: "copy", detail: "pierre@exemple.fr (copie cachée)" }), "Il y a une copie cachée à pierre@exemple.fr.");
    assert.equal(reasonText({ code: "routine" }), "Ce n'est pas toi qui l'as demandé : une routine.");
    assert.equal(reasonText({ code: "agent" }), "Ce n'est pas toi qui l'as demandé : un autre agent.");
    assert.equal(reasonText({ code: "wait" }), "Ce n'est pas toi qui l'as demandé : la suite d'une attente.");
    assert.equal(reasonText({ code: "rule", detail: "Avant d'écrire depuis Gmail « Travail »" }), "Ta règle : « Toujours me demander avant d'écrire depuis Gmail « Travail » ».");
    assert.equal(reasonText({ code: "recipient", detail: PAUL }), "Tu n'as pas nommé Paul Martin dans ta demande.");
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
    assert.equal(rule.label, "Orion peut envoyer un merci court à Maman par iMessage");
    assert.throws(() => cleanRuleInput({ effect: "allow", agentId: "orion", app: "messages", to: "Maman" }), /sorte de message/);
    assert.throws(() => cleanRuleInput({ effect: "allow", agentId: "orion", app: "messages", to: "Maman et Papa", content: "un merci" }), /Une seule personne/);
    assert.throws(() => cleanRuleInput({ effect: "allow", agentId: "orion", app: "messages", to: "Maman", content: "un merci pour les 50 €" }), /sans chiffre ni lien/);
  });

  it("« Toujours me demander » : au moins une chose à quoi l'appliquer ; son nom", () => {
    assert.throws(() => cleanRuleInput({ effect: "ask" }), /Dis pour quoi/);
    assert.equal(cleanRuleInput({ effect: "ask", app: "gmail", account: "Travail" }).label, "Avant d'écrire depuis Gmail « Travail »");
    assert.equal(cleanRuleInput({ effect: "ask", to: "Marc Dubois" }).label, "Avant d'écrire à Marc Dubois");
    assert.equal(ruleLabel({ effect: "ask", agentId: "lea", to: PAUL }, "Léa"), "Avant que Léa écrive à Paul Martin");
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
    assert.equal(ruleLabel(add.rule, "Orion"), "Orion peut envoyer un remerciement court à Maman par iMessage");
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
