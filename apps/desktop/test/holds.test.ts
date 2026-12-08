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
    assert.equal(holdNote({ action: "held", agentIds: ["lea"] }, ["Léa"]), "Léa is paused until your next @mention, or “resume @Léa”.");
    assert.equal(holdNote({ action: "held", agentIds: ["lea", "marc"] }, ["Léa", "Marc"]), "Léa and Marc are paused until your next @mention, or “resume”.");
    assert.equal(holdNote({ action: "released", agentIds: ["lea"] }, ["Léa"]), "Léa is back.");
    assert.equal(holdNote({ action: "stopped", agentIds: [] }, []), "The group has stopped.");
  });

  it("une réponse gardée pour un membre en pause : la première fois, comment le faire revenir", () => {
    assert.equal(holdNote({ action: "kept", agentIds: ["marc"], first: true }, ["Marc"]), "Marc is paused, at your request: this message is waiting for them. Mention @Marc or say “resume” to bring them back.");
    assert.equal(holdNote({ action: "kept", agentIds: ["marc"] }, ["Marc"]), "Kept for Marc, paused, until they're back.");
  });

  it("un agent supprimé depuis : rien à dire", () => {
    assert.equal(holdNote({ action: "held", agentIds: ["parti"] }, []), null);
    assert.equal(holdNote({ action: "kept", agentIds: ["parti"] }, []), null);
  });
});
