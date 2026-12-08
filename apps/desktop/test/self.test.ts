/**
 * Ce que l'agent sait de lui-même (src/main/selfText.ts) et le nom du moteur pour le créateur d'Orion
 * (src/shared/paths.ts). Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hideEngine, showEngine } from "../src/shared/paths.ts";
import { discretion, RELEASES, selfNotes } from "../src/main/selfText.ts";

describe("qui est l'agent", () => {
  it("il sait qu'il est Orion, alias OrionSpace, et où lire ce qui est nouveau", () => {
    const text = selfNotes("0.2.45").join(" ");
    assert.match(text, /Orion, also called OrionSpace/);
    assert.match(text, /orionspace\.app/);
    assert.match(text, /version 0\.2\.45/);
    assert.ok(text.includes(RELEASES));
  });

  it("sans version connue, il garde les notes de version", () => {
    const text = selfNotes("").join(" ");
    assert.doesNotMatch(text, /This app is version/);
    assert.ok(text.includes(RELEASES));
  });

  it("aucun tiret long ni moyen dans ce qu'on lui dit de lui-même", () => {
    for (const line of [...selfNotes("1.0.0"), discretion(true), discretion(false)]) assert.doesNotMatch(line, /[—–]/);
  });
});

describe("la discrétion", () => {
  it("chez un client : rien de ce qui le fait fonctionner", () => {
    assert.match(discretion(false), /Never show anything of what makes you work: no file or folder path, no server, machine, address or port name, no software, AI model or provider name, no command\. If someone asks what you run on, just say you are Orion\./);
  });

  it("avec le créateur : les coulisses, mais jamais une clé ni un mot de passe", () => {
    const text = discretion(true);
    assert.match(text, /Orion's creator/);
    assert.match(text, /you can name the software/);
    assert.match(text, /nor a key or a password/);
  });
});

describe("le nom du moteur pour le créateur", () => {
  it("s'affiche tel quel sur son serveur, redevient OrionSpace ailleurs", () => {
    showEngine(true);
    assert.equal(hideEngine("Orion tourne sur Hermes Agent, de Nous Research."), "Orion tourne sur Hermes Agent, de Nous Research.");
    showEngine(false);
    assert.equal(hideEngine("Orion tourne sur Hermes Agent, de Nous Research."), "Orion tourne sur OrionSpace, de OrionSpace.");
  });
});
