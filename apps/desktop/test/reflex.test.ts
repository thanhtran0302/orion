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
    assert.match(text, /premier réflexe/);
    assert.match(text, /fouille d'abord tout ce à quoi tu as accès, sans lui demander la permission/);
    assert.match(text, /Ses applications connectées en premier/);
  });

  it("il ne demande ni photo ni scan de ce qu'il peut trouver", () => {
    assert.match(text, /Ne lui demande jamais de photographier, scanner/);
    assert.match(text, /propose de la connecter avec un bloc « orion-connect »/);
  });

  it("une fois trouvé, il prend le problème en main sans redemander", () => {
    assert.match(text, /prends le problème en main/);
    assert.match(text, /ne lui demande pas s'il veut que tu t'en occupes : avance/);
    assert.match(text, /les règles qui suivent s'appliquent toujours/);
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
    assert.match(appsLine([]), /aucune application/);
    assert.match(appsLine([account("gmail", { status: "pending" })]), /aucune application/);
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
    assert.match(line, /où tu cherches en premier : Gmail : « Perso » moi@gmail\.com, « Travail » moi@acme\.fr ; Google Drive \(googledrive\)\. /);
    assert.doesNotMatch(line, /Notion/);
  });

  it("un compte nommé par son adresse ne la répète pas", () => {
    const line = appsLine([account("gmail", { alias: "Moi@gmail.com", identity: "moi@gmail.com" })], new Map([["gmail", "Gmail"]]));
    assert.match(line, /: Gmail : « Moi@gmail\.com »\. /);
  });

  it("une application @mentionnée est celle par laquelle il passe, avec son nom en exemple", () => {
    const names = new Map([
      ["replicate", "Replicate"],
      ["googledrive", "Google Drive"],
    ]);
    const line = appsLine([account("replicate"), account("googledrive")], names);
    assert.match(line, /Quand il écrit @ suivi du nom de l'une d'elles \(« @Replicate »\), il te demande de le faire avec cette application : passe par ses outils/);
    assert.match(appsLine([account("googledrive")], names), /« @Google Drive »/);
    assert.match(appsLine([account("googledrive")]), /« @googledrive »/);
    assert.doesNotMatch(appsLine([]), /@/);
  });

  it("sans catalogue, l'identifiant suffit ; un compte expiré se reconnecte", () => {
    const line = appsLine([account("slack", { alias: "Équipe", status: "expired" })]);
    assert.match(line, /: slack : « Équipe », expiré\./);
    assert.match(line, /propose de le reconnecter avec un bloc « orion-connect »/);
  });
});
