import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openWaitsOf, waitBlocks, waitDetail, waitingSince, waitsCount, waitsLabel } from "../src/shared/waits.ts";

describe("Les attentes d'une réponse (blocs orion-wait)", () => {
  it("lit chaque bloc, dans l'ordre ; écarte un bloc incomplet ou mal formé", () => {
    const text = [
      "C'est envoyé. Je reviens vers toi dès qu'Hexa répond.",
      "```orion-wait",
      '{"what": "la réponse d\'Hexa", "from": "hexa.com", "until": "2026-11-26", "then": "Prépare l\'entretien."}',
      "```",
      "```orion-wait",
      '{"what": "relancer le propriétaire", "until": "2026-11-02T09:00", "then": "Relance-le."}',
      "```",
      "```orion-wait",
      '{"what": "sans suite"}',
      "```",
      "```orion-wait",
      "{pas du JSON",
      "```",
    ].join("\n");
    assert.deepEqual(waitBlocks(text), [
      { what: "la réponse d'Hexa", then: "Prépare l'entretien.", from: "hexa.com", until: "2026-11-26" },
      { what: "relancer le propriétaire", then: "Relance-le.", until: "2026-11-02T09:00" },
    ]);
  });
});

describe("La pastille au-dessus du champ (attentes ouvertes de la conversation)", () => {
  // Des heures locales : le test ne dépend pas du fuseau de la machine.
  const at = (day: number, hour = 12) => new Date(2026, 10, day, hour).getTime();
  const wait = (id: string, what: string, until: number, state: "open" | "arrived" | "cancelled" = "open", from?: string) => ({ id, what, until, state, ...(from ? { from } : {}) });

  it("garde les attentes ouvertes de toutes les réponses, les plus proches d'abord, avec leur réponse et leur agent", () => {
    const messages = [
      { id: "m1", agentId: "marc", createdAt: at(1), waits: [wait("m1:0", "la réponse d'Hexa", at(26, 9), "open", "hexa.com"), wait("m1:1", "le colis", at(20), "arrived")] },
      { id: "m2", createdAt: at(2) },
      { id: "m3", createdAt: at(3), waits: [wait("m3:0", "relancer le propriétaire", at(10, 9))] },
      { id: "m4", agentId: "lea", createdAt: at(4), waits: [wait("m4:0", "la réponse du syndic", at(12), "cancelled", "syndic.fr")] },
    ];
    const open = openWaitsOf(messages);
    assert.deepEqual(
      open.map((w) => [w.id, w.messageId, w.agentId, w.since]),
      [
        ["m3:0", "m3", undefined, at(3)],
        ["m1:0", "m1", "marc", at(1)],
      ],
    );
    assert.deepEqual(openWaitsOf([{ id: "m5", createdAt: at(5) }]), []);
  });

  it("repliée : ce qu'il attend s'il n'y en a qu'une, sinon combien", () => {
    assert.equal(waitsLabel([{ what: "la réponse d'Hexa" }]), "J'attends : la réponse d'Hexa");
    assert.equal(waitsLabel([{ what: "a" }, { what: "b" }]), "2 attentes en cours");
    assert.equal(waitsCount(1), "1 attente en cours");
  });

  it("dépliée : de qui, jusqu'à quand, depuis quand ; le nom de l'agent dans un groupe", () => {
    assert.equal(waitDetail({ from: "@hexa.com", until: at(26, 9), since: at(5) }, at(7)), "un mail de hexa.com · jusqu'au 26 nov. · depuis 2 jours");
    assert.equal(waitDetail({ until: at(10, 9), since: at(6, 23) }, at(7, 8), "Marc"), "Marc · le 10 nov. à 09:00 · depuis hier");
    assert.equal(waitingSince(at(7, 1), at(7, 23)), "depuis aujourd'hui");
  });
});
