/**
 * Le clavier de l'écran des agents sur iOS (src/renderer/src/lib/screenKeys.ts) : ce qu'on tape dans le champ caché
 * devient des touches pour l'écran. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FILLER, KEY, keysFromInput, keysymOf } from "../src/renderer/src/lib/screenKeys.ts";

describe("Clavier de l'écran (iOS)", () => {
  it("une lettre, un chiffre, un accent", () => {
    assert.deepEqual(keysFromInput(`${FILLER}a`), [0x61]);
    assert.deepEqual(keysFromInput(`${FILLER}7`), [0x37]);
    assert.deepEqual(keysFromInput(`${FILLER}é`), [0xe9]);
  });

  it("un mot collé, avec une majuscule", () => {
    assert.deepEqual(keysFromInput(`${FILLER}Ok`), [0x4f, 0x6b]);
  });

  it("effacer, et Entrée", () => {
    assert.deepEqual(keysFromInput(FILLER.slice(0, -1)), [KEY.backspace]);
    assert.deepEqual(keysFromInput(`${FILLER}\n`), [KEY.enter]);
  });

  it("une correction : effacer puis écrire", () => {
    assert.deepEqual(keysFromInput(`${FILLER.slice(0, -2)}xy`), [KEY.backspace, KEY.backspace, 0x78, 0x79]);
  });

  it("hors Latin-1 : le point de code Unicode", () => {
    assert.equal(keysymOf("€"), 0x01000000 + 0x20ac);
    assert.equal(keysymOf("😀"), 0x01000000 + 0x1f600);
  });

  it("le curseur au début du champ : le caractère passe quand même, sans effacement", () => {
    assert.deepEqual(keysFromInput(`O${FILLER}`), [0x4f]);
  });

  it("rien n'a changé : aucune touche", () => {
    assert.deepEqual(keysFromInput(FILLER), []);
  });
});
