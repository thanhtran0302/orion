/**
 * Les pauses des groupes (src/shared/holds.ts, ticket 16) : la fiche `groupState` écrite par le service, qui est en
 * pause pour le bandeau, et la ligne sous les messages. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { holdNote, isGroupState, pausedMembers } from "../src/shared/holds.ts";

describe("la fiche des pauses", () => {
  it("se reconnaît, même vide ; pas une autre donnée", () => {
    assert.equal(isGroupState({ holds: {}, heldMessages: {} }), true);
    assert.equal(isGroupState({ holds: { lea: { at: 1 } } }), true);
    for (const data of [null, {}, { holds: [] }, { holds: "lea" }, "x"]) assert.equal(isGroupState(data), false, JSON.stringify(data));
  });

  it("le bandeau : les membres en pause, du plus ancien au plus récent, sans ceux qui ont quitté le groupe", () => {
    const state = { holds: { marc: { at: 20 }, lea: { at: 10 }, paul: { at: 5 } }, heldMessages: {} };
    assert.deepEqual(pausedMembers(state, ["orion", "lea", "marc"]), ["lea", "marc"]);
    assert.deepEqual(pausedMembers(null, ["lea"]), []);
  });
});

describe("la ligne sous un message", () => {
  it("une consigne : en pause, de retour, tout arrêté", () => {
    assert.equal(holdNote({ action: "held", agentIds: ["lea"] }, ["Léa"]), "Léa est en pause jusqu'à ta prochaine @mention, ou « reprends @Léa ».");
    assert.equal(holdNote({ action: "held", agentIds: ["lea", "marc"] }, ["Léa", "Marc"]), "Léa et Marc sont en pause jusqu'à ta prochaine @mention, ou « reprenez ».");
    assert.equal(holdNote({ action: "released", agentIds: ["lea"] }, ["Léa"]), "Léa est de retour.");
    assert.equal(holdNote({ action: "stopped", agentIds: [] }, []), "Le groupe s'est arrêté.");
  });

  it("une réponse gardée pour un membre en pause : la première fois, comment le faire revenir", () => {
    assert.equal(holdNote({ action: "kept", agentIds: ["marc"], first: true }, ["Marc"]), "Marc est en pause, à ta demande : ce message l'attend. Mentionne @Marc ou dis « reprends » pour son retour.");
    assert.equal(holdNote({ action: "kept", agentIds: ["marc"] }, ["Marc"]), "Gardé pour Marc, en pause, jusqu'à son retour.");
  });

  it("un agent supprimé depuis : rien à dire", () => {
    assert.equal(holdNote({ action: "held", agentIds: ["parti"] }, []), null);
    assert.equal(holdNote({ action: "kept", agentIds: ["parti"] }, []), null);
  });
});
