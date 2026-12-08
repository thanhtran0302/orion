/**
 * Le premier réflexe d'un agent (src/main/reflexText.ts) : chercher dans les applications de l'utilisateur avant de lui
 * demander quoi que ce soit, puis avancer. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appsLine, REFLEX } from "../src/main/reflexText.ts";
import type { ConnectedApp } from "../src/shared/types.ts";

const account = (toolkit: string, more: Partial<ConnectedApp> = {}): ConnectedApp => ({
  id: `ca_${toolkit}_${more.alias ?? ""}`,
  toolkit,
  alias: null,
  identity: null,
  status: "active",
  createdAt: 0,
  ...more,
});

describe("le premier réflexe", () => {
  const text = REFLEX.join(" ");

  it("il cherche lui-même avant de poser une question", () => {
    assert.match(text, /first reflex/);
    assert.match(text, /first dig through everything you have access to, without asking their permission/);
    assert.match(text, /Their connected apps first/);
  });

  it("il ne demande ni photo ni scan de ce qu'il peut trouver", () => {
    assert.match(text, /Never ask them to photograph, scan/);
    assert.match(text, /suggest connecting it with an “orion-connect” block/);
  });

  it("une fois trouvé, il prend le problème en main sans redemander", () => {
    assert.match(text, /take charge of the problem/);
    assert.match(text, /don't ask whether they want you to take care of it: move forward/);
    assert.match(text, /the rules that follow always apply/);
  });

  it("aucun tiret long ni moyen", () => {
    for (const line of [...REFLEX, appsLine([account("gmail", { status: "expired" })]), appsLine([])]) assert.doesNotMatch(line, /[—–]|--/);
  });
});

describe("où il cherche", () => {
  it("liste inconnue : il n'en dit rien", () => {
    assert.equal(appsLine(null), "");
  });

  it("aucune application : il propose de les connecter", () => {
    assert.match(appsLine([]), /hasn't connected any app/);
    assert.match(appsLine([account("gmail", { status: "pending" })]), /hasn't connected any app/);
  });

  it("chaque application avec son nom, son identifiant et ses comptes", () => {
    const names = new Map([
      ["gmail", "Gmail"],
      ["googledrive", "Google Drive"],
      ["notion", "Notion"],
    ]);
    const line = appsLine(
      [
        account("gmail", { alias: "Perso", identity: "moi@gmail.com" }),
        account("gmail", { alias: "Travail", identity: "moi@acme.fr" }),
        account("googledrive"),
        account("notion", { status: "failed" }),
      ],
      names,
    );
    assert.match(line, /where you search first: Gmail: “Perso” moi@gmail\.com, “Travail” moi@acme\.fr; Google Drive \(googledrive\)\. /);
    assert.doesNotMatch(line, /Notion/);
  });

  it("un compte nommé par son adresse ne la répète pas", () => {
    const line = appsLine([account("gmail", { alias: "Moi@gmail.com", identity: "moi@gmail.com" })], new Map([["gmail", "Gmail"]]));
    assert.match(line, /: Gmail: “Moi@gmail\.com”\. /);
  });

  it("une application @mentionnée est celle par laquelle il passe, avec son nom en exemple", () => {
    const names = new Map([
      ["replicate", "Replicate"],
      ["googledrive", "Google Drive"],
    ]);
    const line = appsLine([account("replicate"), account("googledrive")], names);
    assert.match(line, /When they write @ followed by the name of one of them \(“@Replicate”\), they're asking you to do it with that app: use its tools/);
    assert.match(appsLine([account("googledrive")], names), /“@Google Drive”/);
    assert.match(appsLine([account("googledrive")]), /“@googledrive”/);
    assert.doesNotMatch(appsLine([]), /@/);
  });

  it("sans catalogue, l'identifiant suffit ; un compte expiré se reconnecte", () => {
    const line = appsLine([account("slack", { alias: "Équipe", status: "expired" })]);
    assert.match(line, /account/);
    assert.match(line, /account/);
  });
});
