/**
 * Les règles de la plateforme (src/guard.ts) : un client n'apprend rien des coulisses ; le créateur d'OrionSpace
 * (`CREATOR_REPO`) en parle avec son agent, qui sait où les lire, sans jamais donner de clé.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { creatorRepo, guardFor, guardOf } from "../src/guard.ts";
import { parseSetup } from "../src/projects.ts";
import { CONFIG } from "./fake-projets.ts";

describe("les règles de la plateforme", () => {
  it("chez un client : ne nomme ni le logiciel ni le fournisseur, rien sur la machine", () => {
    const guard = guardFor();
    assert.match(guard, /ne nomme jamais Hermes ni Nous Research/);
    assert.match(guard, /Ne donne jamais d'information sur la machine/);
    assert.match(guard, /sans expliquer comment tu fonctionnes/);
    assert.doesNotMatch(guard, /créateur/);
  });

  it("chez le créateur : les coulisses, le dépôt à lire, et toujours pas de clé", () => {
    const guard = guardFor("thanhtran0302/OrionSpace");
    assert.match(guard, /l'utilisateur est le créateur d'OrionSpace/);
    assert.match(guard, /dépôt GitHub thanhtran0302\/OrionSpace/);
    assert.match(guard, /docs/);
    assert.match(guard, /ne donne jamais de clé, de mot de passe, de jeton/);
    assert.doesNotMatch(guard, /ne nomme jamais Hermes/);
    assert.doesNotMatch(guard, /sans expliquer comment tu fonctionnes/);
    // Ce qui protège la machine reste.
    assert.match(guard, /Ne modifie jamais ta configuration/);
    assert.match(guard, /N'y ouvre jamais d'adresse file:\/\//);
  });

  it("l'agent Dev : son compte et ses copies à la place du bac à sable, le reste ne change pas", () => {
    const guard = guardFor("thanhtran0302/OrionSpace", parseSetup(CONFIG("dev")));
    assert.match(guard, /Ton terminal est le compte `dev` du serveur : le réseau marche, pas de sudo/);
    assert.match(guard, /buyhouse : Buy House, dépôt exemple\/buyhouse, dans \/home\/dev\/projets\/buyhouse, port 4101/);
    assert.match(guard, /projets_liste[\s\S]*projet_journal[\s\S]*projet_site[\s\S]*projet_mettre_en_ligne ; les deux derniers attendent l'accord de l'utilisateur/);
    assert.match(guard, /jamais directement sur la branche principale/);
    assert.match(guard, /le nom <id>-dev et le port prévu, sur 127\.0\.0\.1/);
    assert.match(guard, /N'écris jamais un secret/);
    assert.match(guard, /```orion-changes/);
    assert.doesNotMatch(guard, /bac à sable|\/srv\/orion-travail/);
    // L'identité, la configuration, les secrets et le navigateur restent.
    assert.match(guard, /l'utilisateur est le créateur d'OrionSpace/);
    assert.match(guard, /ne donne jamais de clé, de mot de passe, de jeton/);
    assert.match(guard, /Ne modifie jamais ta configuration/);
    assert.match(guard, /N'y ouvre jamais d'adresse file:\/\//);
    // Sans projets allumés dans ce processus, tous les profils ont les règles de tous.
    assert.equal(guardOf("dev"), guardFor(creatorRepo()));
  });

  it("CREATOR_REPO : un dépôt « propriétaire/nom », sinon rien", () => {
    const before = process.env.CREATOR_REPO;
    try {
      process.env.CREATOR_REPO = " thanhtran0302/OrionSpace ";
      assert.equal(creatorRepo(), "thanhtran0302/OrionSpace");
      for (const wrong of ["", "on", "https://github.com/a/b", "a/b/c", "a b/c"]) {
        process.env.CREATOR_REPO = wrong;
        assert.equal(creatorRepo(), undefined, wrong);
      }
      delete process.env.CREATOR_REPO;
      assert.equal(creatorRepo(), undefined);
    } finally {
      if (before === undefined) delete process.env.CREATOR_REPO;
      else process.env.CREATOR_REPO = before;
    }
  });
});
