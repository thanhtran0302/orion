/**
 * Les routines sur événement (ticket 49) côté app : « Quand » en mots (src/shared/schedule.ts, `triggerText`), les blocs
 * ```orion-trigger``` des agents (src/shared/triggers.ts), et ce qu'un message du Mac doit être pour partir au service.
 * Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleKey } from "../src/main/macMessages.ts";
import { triggerLine, triggerText } from "../src/shared/schedule.ts";
import { isHandle, messageMatches, triggerBlocks } from "../src/shared/triggers.ts";
import type { RoutineTrigger } from "../src/shared/types.ts";

describe("« Quand » en mots", () => {
  it("un mail, un message, un service", () => {
    const table: [Parameters<typeof triggerText>[0], string][] = [
      [{ kind: "mail", mail: { from: "edf.fr" } }, "Quand un mail de edf.fr arrive"],
      [{ kind: "mail", mail: { from: "ecole-jules-ferry.fr", account: "Perso" } }, "Quand un mail de ecole-jules-ferry.fr arrive · boîte Perso"],
      [{ kind: "mail", mail: { subject: ["sortie", "réunion"] } }, "Quand un mail sur « sortie, réunion » arrive"],
      [{ kind: "mail", mail: { words: ["facture"] } }, "Quand un mail qui parle de « facture » arrive"],
      [{ kind: "message", message: { from: { name: "Karim", handles: [] }, words: [] } }, "Quand Karim t'écrit sur iMessage"],
      [{ kind: "message", message: { from: { name: "Karim", handles: ["+33612345678"] }, words: ["maison"] } }, "Quand Karim t'écrit sur iMessage (« maison »)"],
      [{ kind: "message", message: { words: ["urgent"] } }, "Quand un message arrive (« urgent »)"],
      [{ kind: "hook" }, "Quand un service l'appelle"],
      [{ kind: "hook", hook: { label: "Mon formulaire" } }, "Quand « Mon formulaire » l'appelle"],
    ];
    for (const [trigger, text] of table) assert.equal(triggerText(trigger), text);
  });

  it("la deuxième ligne de la carte : sur ton Mac, ou l'adresse dans sa fiche", () => {
    const base = { perHour: 4, firedToday: 0, waiting: 0, waitingUntil: null, dayLimited: false, pausedReason: null, pausedAt: null, instructions: true } as const;
    assert.equal(triggerLine({ ...base, kind: "message", text: "Quand Karim t'écrit sur iMessage" } as RoutineTrigger), "Quand Karim t'écrit sur iMessage · sur ton Mac");
    assert.equal(triggerLine({ ...base, kind: "hook", text: "Quand un service l'appelle" } as RoutineTrigger), "Quand un service l'appelle · son adresse est dans sa fiche");
    assert.equal(triggerLine({ ...base, kind: "mail", text: "Quand un mail de edf.fr arrive" } as RoutineTrigger), "Quand un mail de edf.fr arrive");
  });
});

describe("les blocs orion-trigger", () => {
  const block = (json: string) => `C'est noté.\n\n\`\`\`orion-trigger\n${json}\n\`\`\``;

  it("un mail, un message (un nom à chercher, ou un numéro), un service", () => {
    const text = [
      block('{"name": "Mails de l\'école", "when": {"mail": {"from": "ecole-jules-ferry.fr", "subject": "sortie, réunion"}}, "do": "Résume ce mail en trois lignes."}'),
      block('{"name": "Maison de vacances", "when": {"message": {"from": "Karim", "words": ["maison"]}}, "do": "Note les dates."}'),
      block('{"name": "Livreur", "when": {"message": {"from": "+33 6 12 34 56 78"}}, "do": "Préviens-moi."}'),
      block('{"name": "Demandes du site", "when": {"hook": {"label": "Mon formulaire"}}, "do": "Prépare une réponse."}'),
    ].join("\n");
    assert.deepEqual(triggerBlocks(text), [
      { name: "Mails de l'école", do: "Résume ce mail en trois lignes.", when: { kind: "mail", mail: { from: "ecole-jules-ferry.fr", subject: ["sortie", "réunion"], words: [] } } },
      { name: "Maison de vacances", do: "Note les dates.", when: { kind: "message", message: { from: { name: "Karim", handles: [] }, words: ["maison"] } } },
      { name: "Livreur", do: "Préviens-moi.", when: { kind: "message", message: { from: { name: "+33 6 12 34 56 78", handles: ["+33 6 12 34 56 78"] }, words: [] } } },
      { name: "Demandes du site", do: "Prépare une réponse.", when: { kind: "hook", hook: { label: "Mon formulaire" } } },
    ]);
  });

  it("un bloc mal formé, sans consigne, ou sans rien pour le lancer est ignoré", () => {
    assert.deepEqual(triggerBlocks(block('{"name": "x", "when": {"mail": {"from": "a.fr"}}')), []);
    assert.deepEqual(triggerBlocks(block('{"name": "x", "when": {"mail": {"from": "a.fr"}}}')), []);
    assert.deepEqual(triggerBlocks(block('{"name": "x", "when": {"mail": {}}, "do": "y"}')), []);
    assert.deepEqual(triggerBlocks(block('{"name": "x", "when": {"app": {"toolkit": "github"}}, "do": "y"}')), [], "pas encore les applications");
    assert.equal(isHandle("Karim"), false);
    assert.equal(isHandle("karim@exemple.fr"), true);
  });
});

describe("un message du Mac : seulement ce qui correspond part au service", () => {
  const karim = { from: { name: "Karim", handles: ["+33 6 12 34 56 78", "karim@exemple.fr"] }, words: ["maison"] };
  it("l'expéditeur quelle que soit l'écriture de son numéro, et tous les mots sans accents", () => {
    assert.ok(messageMatches(karim, { sender: "0612345678", text: "La MAISON est réservée" }, handleKey));
    assert.ok(messageMatches(karim, { sender: "Karim@Exemple.fr", text: "maison" }, handleKey));
    assert.ok(!messageMatches(karim, { sender: "0612345678", text: "Ça va ?" }, handleKey), "sans le mot");
    assert.ok(!messageMatches(karim, { sender: "0699999999", text: "La maison" }, handleKey), "un autre contact");
    assert.ok(messageMatches({ words: ["réunion"] }, { sender: "0699999999", text: "Reunion demain" }, handleKey), "n'importe qui, avec le mot");
    assert.ok(!messageMatches({ from: { name: "Karim", handles: [] }, words: [] }, { sender: "0612345678", text: "x" }, handleKey), "un contact à choisir");
    assert.ok(!messageMatches(undefined, { sender: "0612345678", text: "x" }, handleKey));
  });
});
