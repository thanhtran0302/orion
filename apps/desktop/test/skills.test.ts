/**
 * Les savoir-faire (src/shared/skills.ts, ticket #22) : quand « Apprendre ceci » se montre sous une réponse, ce que la
 * consigne dit à l'agent qui le reçoit, et ce que l'app dit après « Mettre à jour ». Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canLearn, LEARN_NOTE, LEARN_TEXT, updatedNotice } from "../src/shared/skills.ts";
import type { ChatMessage, ToolActivity } from "../src/shared/types.ts";

const step = (status: ToolActivity["status"] = "done"): ToolActivity => ({ id: Math.random().toString(36), tool: "browser_navigate", status });
const reply = (extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: "m1",
  role: "assistant",
  agentId: "lea",
  text: "C'est fait : rendez-vous le 12 mars à 9 h.",
  createdAt: 0,
  status: "done",
  tools: [step(), step(), step()],
  ...extra,
});

describe("« Apprendre ceci » sous une réponse", () => {
  it("se montre sous une démarche aboutie d'au moins 3 étapes faites", () => {
    assert.equal(canLearn(reply()), true);
    assert.equal(canLearn(reply({ tools: [step(), step(), step("error"), step()] })), true, "une étape ratée puis reprise n'empêche rien");
  });

  it("pas sous une réponse courte, en cours, en échec, vide, ou qui propose déjà un savoir-faire ; jamais sous ton message", () => {
    assert.equal(canLearn(reply({ tools: [step(), step(), step("error")] })), false);
    assert.equal(canLearn(reply({ tools: undefined })), false);
    assert.equal(canLearn(reply({ status: "running" })), false);
    assert.equal(canLearn(reply({ status: "error" })), false);
    assert.equal(canLearn(reply({ text: "  " })), false);
    assert.equal(canLearn(reply({ text: 'Voici.\n```orion-skill\n{"title": "x"}\n```' })), false);
    assert.equal(canLearn(reply({ role: "user" })), false);
  });

  it("la consigne de l'agent reconnaît le message, et demande une méthode générale en carte", () => {
    assert.ok(LEARN_NOTE.includes(`« ${LEARN_TEXT} »`));
    assert.match(LEARN_NOTE, /orion-skill/);
    assert.match(LEARN_NOTE, /pas le récit de cette conversation/);
  });
});

describe("après « Mettre à jour »", () => {
  const updates = [
    { name: "facture-pro", title: "Faire une facture" },
    { name: "meteo", title: "Donner la météo" },
  ];

  it("dit ce qui est à jour, et ce qui n'a pas pu l'être", () => {
    assert.equal(updatedNotice(updates, ["facture-pro"], []), "« Faire une facture » est à jour.");
    assert.equal(updatedNotice(updates, ["facture-pro", "meteo"], []), "2 savoir-faire sont à jour.");
    assert.equal(updatedNotice(updates, ["facture-pro"], ["meteo"]), "« Faire une facture » est à jour. « Donner la météo » n'a pas pu être mis à jour.");
    assert.equal(updatedNotice(updates, [], []), "Tes savoir-faire sont à jour.");
  });
});
