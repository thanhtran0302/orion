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
    assert.match(guard, /never name Hermes or Nous Research/);
    assert.match(guard, /Never give any information about the machine/);
    assert.match(guard, /without explaining how you work/);
    assert.doesNotMatch(guard, /creator/);
  });

  it("chez le créateur : les coulisses, le dépôt à lire, et toujours pas de clé", () => {
    const guard = guardFor("thanhtran0302/OrionSpace");
    assert.match(guard, /the user is the creator of OrionSpace/);
    assert.match(guard, /GitHub repository thanhtran0302\/OrionSpace/);
    assert.match(guard, /docs/);
    assert.match(guard, /never give a key, a password, a token/);
    assert.doesNotMatch(guard, /never name Hermes/);
    assert.doesNotMatch(guard, /without explaining how you work/);
    // Ce qui protège la machine reste.
    assert.match(guard, /Never change your configuration/);
    assert.match(guard, /Never open a file:\/\//);
  });

  it("l'agent Dev : son compte et ses copies à la place du bac à sable, le reste ne change pas", () => {
    const guard = guardFor("thanhtran0302/OrionSpace", parseSetup(CONFIG("dev")));
    assert.match(guard, /Your terminal is the server's `dev` account: the network works, no sudo/);
    assert.match(guard, /buyhouse: Buy House, repository exemple\/buyhouse, in \/home\/dev\/projets\/buyhouse, port 4101/);
    assert.match(guard, /projets_liste[\s\S]*projet_journal[\s\S]*projet_site[\s\S]*projet_mettre_en_ligne \(deploy\); the last two wait for the user's approval/);
    assert.match(guard, /never directly on the main branch/);
    assert.match(guard, /the name <id>-dev and the planned port, on 127\.0\.0\.1/);
    assert.match(guard, /Never write a secret/);
    assert.match(guard, /```orion-changes/);
    assert.doesNotMatch(guard, /sandbox|\/srv\/orion-travail/);
    // L'identité, la configuration, les secrets et le navigateur restent.
    assert.match(guard, /the user is the creator of OrionSpace/);
    assert.match(guard, /never give a key, a password, a token/);
    assert.match(guard, /Never change your configuration/);
    assert.match(guard, /Never open a file:\/\//);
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
