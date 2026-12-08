/**
 * Les applications connectées, côté app (src/main/account.ts) : le catalogue, les comptes, un lien d'autorisation, renommer,
 * déconnecter, contre le faux Orion Sync (test/fakes.ts), écrit d'après le contrat de docs/connecteurs.md.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { AccountError, appsAccounts, appsCatalog, claimResume, forgetResume, linkApp, removeApp, renameApp, type LinkResume } from "../src/main/account.ts";
import { startFakeSync, type FakeSync } from "./fakes.ts";

let sync: FakeSync;
let access: { url: string; token: string };

before(async () => {
  sync = await startFakeSync(null);
  access = { url: sync.url, token: sync.addDevice("Mac de Camille", "mac").key };
});
after(() => sync.close());
beforeEach(() => {
  sync.apps = { catalog: sync.apps?.catalog ?? [], accounts: [] };
});

/** Ce que fait le navigateur sur l'écran du fournisseur. */
const authorize = (url: string, refuse = false) => fetch(refuse ? `${url}?refuser` : url).then((r) => r.text());

async function rejects(promise: Promise<unknown>, code: string, message?: string): Promise<void> {
  const error = await promise.then(
    () => assert.fail(`attendu : ${code}`),
    (e: unknown) => e,
  );
  assert.ok(error instanceof AccountError, String(error));
  assert.equal(error.code, code);
  if (message) assert.equal(error.message, message);
}

describe("les applications connectées", () => {
  it("le catalogue arrive tel que le serveur le propose", async () => {
    const catalog = await appsCatalog(access);
    assert.deepEqual(
      catalog.map((a) => [a.toolkit, a.auth]),
      [
        ["gmail", "oauth"],
        ["slack", "oauth"],
        ["sendgrid", "key"],
        ["googlecalendar", "oauth"],
        ["notion", "oauth"],
        ["linear", "oauth"],
      ],
    );
  });

  it("un lien, puis le compte en attente, puis actif avec son identité une fois autorisé", async () => {
    const link = await linkApp(access, "gmail");
    assert.match(link.url, /\/autoriser\/ca_/);
    assert.deepEqual(
      (await appsAccounts(access)).map((a) => [a.toolkit, a.alias, a.status]),
      [["gmail", "Gmail", "pending"]],
    );
    assert.match(await authorize(link.url), /C'est fait/);
    const [account] = await appsAccounts(access);
    assert.deepEqual({ ...account, createdAt: 0 }, { id: link.id, toolkit: "gmail", alias: "Gmail", identity: "camille@example.com", status: "active", createdAt: 0 });
  });

  it("plusieurs comptes de la même application, chacun avec son nom", async () => {
    await authorize((await linkApp(access, "slack")).url);
    await authorize((await linkApp(access, "slack")).url);
    await authorize((await linkApp(access, "slack", "Exemple")).url);
    assert.deepEqual(
      (await appsAccounts(access)).map((a) => a.alias),
      ["Slack", "Slack 2", "Exemple"],
    );
    await rejects(linkApp(access, "slack", "exemple"), "alias_taken", "Tu as déjà un compte Slack nommé « exemple ».");
  });

  it("une autorisation refusée laisse le compte en échec", async () => {
    await authorize((await linkApp(access, "notion")).url, true);
    assert.equal((await appsAccounts(access))[0].status, "failed");
  });

  it("renomme et déconnecte un compte", async () => {
    const { id, url } = await linkApp(access, "linear");
    await authorize(url);
    assert.equal((await renameApp(access, id, "Travail")).alias, "Travail");
    await removeApp(access, id);
    assert.deepEqual(await appsAccounts(access), []);
    // Déjà déconnecté : c'est fait aussi.
    await removeApp(access, id);
  });

  it("une application hors catalogue est refusée", async () => {
    await rejects(linkApp(access, "github"), "unknown_toolkit", "Cette application n'est pas proposée.");
  });

  it("depuis une carte : la conversation part avec le lien, et une seule reprise, celle qui demande la première", async () => {
    sync.features.push("apps-resume");
    try {
      const resume: LinkResume = {
        conversationId: "c1",
        messageId: "m-carte",
        app: "Gmail",
        kind: "direct",
        title: "Billets",
        sessionId: "orion-c1",
        agent: { id: "marceau", name: "Marceau", instructions: "Tu es Marceau." },
        names: [{ id: "marceau", name: "Marceau" }],
      };
      const first = await linkApp(access, "gmail", "Perso", resume);
      assert.deepEqual(sync.appLinks.get(first.id)?.resume, resume);
      await authorize(first.url);
      assert.equal(await claimResume(access, first.id), true);
      // Le serveur l'avait déjà fait : l'app ne relance pas.
      const second = await linkApp(access, "gmail", undefined, resume);
      sync.appLinks.get(second.id)!.state = "service";
      assert.equal(await claimResume(access, second.id), false);
      // « Annuler » : personne ne relance.
      const third = await linkApp(access, "gmail", undefined, resume);
      await forgetResume(access, third.id);
      assert.equal(sync.appLinks.get(third.id)?.state, "cancelled");
      assert.equal(await claimResume(access, third.id), false);
      // Un lien que le serveur ne suit pas (la fenêtre Applications) : à l'app, comme avant.
      const plain = await linkApp(access, "gmail");
      assert.equal(sync.appLinks.has(plain.id), false);
      assert.equal(await claimResume(access, plain.id), true);
    } finally {
      sync.features = sync.features.filter((f) => f !== "apps-resume");
      sync.appLinks.clear();
    }
  });

  it("un serveur d'avant les connecteurs : « mets à jour ton serveur »", async () => {
    sync.apps = null;
    try {
      await rejects(appsCatalog(access), "outdated", "Ton serveur doit être mis à jour pour connecter tes applications.");
    } finally {
      sync.apps = { catalog: [], accounts: [] };
    }
  });
});
