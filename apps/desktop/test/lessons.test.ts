/**
 * Le carnet d'erreurs dans la consigne d'un agent (src/shared/lessons.ts) : ses leçons gardées, pas celles d'un autre,
 * ni les proposées, ni celles d'un savoir-faire qu'il a (elles arrivent avec la méthode). Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LESSON_HOWTO, lessonKey, lessonNotesFor, ofName } from "../src/shared/lessons.ts";
import type { Lesson } from "../src/shared/types.ts";

let n = 0;
const lesson = (extra: Partial<Lesson> = {}): Lesson => ({
  id: `l${++n}`,
  agentId: "orion",
  mistake: "J'ai donné le prix TTC.",
  why: "Tu factures en HT.",
  rule: "Pour un devis, je donne d'abord le HT.",
  skill: null,
  state: "kept",
  source: "conversation",
  conversationId: null,
  createdAt: n,
  ...extra,
});

describe("le carnet d'erreurs dans la consigne", () => {
  it("les leçons gardées de l'agent, les plus récentes d'abord, puis comment en proposer une", () => {
    const notes = lessonNotesFor("orion", [lesson(), lesson({ rule: "Je vérifie chaque chiffre.", mistake: "J'ai cité un chiffre faux.", why: "", createdAt: 99 })], new Set());
    assert.equal(notes.length, 2);
    assert.match(notes[0], /^Ton carnet d'erreurs : /);
    assert.deepEqual(notes[0].split("\n").slice(1), ["- « Je vérifie chaque chiffre. » (après : « J'ai cité un chiffre faux. »)", "- « Pour un devis, je donne d'abord le HT. » (après : « J'ai donné le prix TTC. Tu factures en HT. »)"]);
    assert.equal(notes[1], LESSON_HOWTO);
    assert.match(LESSON_HOWTO, /« orion-lesson »/);
  });

  it("pas celles d'un autre agent, ni les proposées, ni celles d'un savoir-faire qu'il a", () => {
    const list = [lesson({ agentId: "lea" }), lesson({ state: "proposed" }), lesson({ skill: "reserver-un-train" })];
    assert.deepEqual(lessonNotesFor("orion", list, new Set(["reserver-un-train"])), ["", LESSON_HOWTO]);
    assert.match(lessonNotesFor("orion", list, new Set())[0], /^Ton carnet/, "un savoir-faire qu'il n'a pas : la leçon reste dans sa consigne");
  });

  it("la consigne reste courte : au plus 6 000 caractères de leçons", () => {
    const many = Array.from({ length: 40 }, (_, i) => lesson({ rule: `${"r".repeat(200)} ${i}`, mistake: "m".repeat(150) }));
    assert.ok(lessonNotesFor("orion", many, new Set())[0].length < 6200);
  });

  it("la même leçon écrite autrement ; « d'Orion », « de Léa »", () => {
    assert.equal(lessonKey("Pour un DEVIS, je donne d’abord le HT !"), lessonKey("pour un devis je donne d'abord le ht"));
    assert.equal(ofName("Orion"), "d'Orion");
    assert.equal(ofName("Léa"), "de Léa");
    assert.equal(ofName("Élodie"), "d'Élodie");
  });
});
