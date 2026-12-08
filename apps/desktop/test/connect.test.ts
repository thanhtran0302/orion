/**
 * La carte « Connecter » d'une réponse (src/renderer/src/lib/connect.ts) : lire le bloc de l'agent, trouver
 * l'application dans le catalogue, et savoir quoi proposer d'après les comptes. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CatalogApp, ConnectedApp } from "../src/shared/types.ts";
import { accountLabel, cardState, continueText, linkedAccount, mentionApps, parseBlock, resolveApp } from "../src/renderer/src/lib/connect.ts";

const app = (toolkit: string, name: string): CatalogApp => ({ toolkit, name, hint: "", category: "Autres", logo: "", auth: "oauth" });
const catalog = [app("gmail", "Gmail"), app("googlecalendar", "Google Agenda"), app("notion", "Notion")];

let n = 0;
const account = (toolkit: string, status: ConnectedApp["status"], alias: string | null = null, identity: string | null = null): ConnectedApp => ({
  id: `ca_${++n}`,
  toolkit,
  alias,
  identity,
  status,
  createdAt: n,
});

describe("Le bloc orion-connect", () => {
  it("se lit avec un slug, un nom, une raison et un compte", () => {
    assert.deepEqual(parseBlock('{"toolkit": "gmail", "app": "Gmail", "why": "Pour ton billet", "account": "Perso"}'), {
      toolkit: "gmail",
      app: "Gmail",
      why: "Pour ton billet",
      account: "Perso",
    });
  });

  it("encore en cours d'écriture, vide ou sans application : rien", () => {
    assert.equal(parseBlock('{"toolkit": "gm'), null);
    assert.equal(parseBlock("{}"), null);
    assert.equal(parseBlock('{"why": "Pour ton billet"}'), null);
    assert.equal(parseBlock('"gmail"'), null);
  });

  it("ignore les champs vides ou d'un autre type", () => {
    assert.deepEqual(parseBlock('{"toolkit": " notion ", "why": "", "account": 3}'), { toolkit: "notion", app: undefined, why: undefined, account: undefined });
  });
});

describe("L'application dans le catalogue", () => {
  it("par son slug, sans tenir compte de la casse", () => {
    assert.equal(resolveApp({ toolkit: "GMAIL" }, catalog)?.toolkit, "gmail");
  });

  it("par son nom, sans accents ni espaces : les anciens blocs n'avaient que le nom", () => {
    assert.equal(resolveApp({ app: "google agenda" }, catalog)?.toolkit, "googlecalendar");
    assert.equal(resolveApp({ toolkit: "google-agenda" }, catalog)?.toolkit, "googlecalendar");
  });

  it("un slug inconnu retombe sur le nom", () => {
    assert.equal(resolveApp({ toolkit: "notion_v2", app: "Notion" }, catalog)?.toolkit, "notion");
  });

  it("inconnue du serveur : null", () => {
    assert.equal(resolveApp({ toolkit: "leboncoin", app: "Leboncoin" }, catalog), null);
  });
});

describe("Ce que la carte propose", () => {
  it("aucun compte : connecter", () => {
    assert.deepEqual(cardState("gmail", [account("notion", "active")]), { kind: "connect" });
  });

  it("un compte qui marche suffit, même si un autre a expiré", () => {
    const ok = account("gmail", "active", "Perso");
    assert.deepEqual(cardState("gmail", [account("gmail", "expired", "Travail"), ok]), { kind: "connected", account: ok });
  });

  it("seulement un compte expiré : le reconnecter", () => {
    const old = account("gmail", "expired", "Perso");
    assert.deepEqual(cardState("gmail", [old]), { kind: "reconnect", account: old });
  });

  it("une autorisation qui n'a pas abouti se refait aussi", () => {
    const failed = account("gmail", "failed");
    assert.deepEqual(cardState("gmail", [failed]), { kind: "reconnect", account: failed });
  });

  it("un compte nommé passe d'abord : expiré, il se reconnecte même si un autre marche", () => {
    const work = account("gmail", "expired", "Travail");
    assert.deepEqual(cardState("gmail", [account("gmail", "active", "Perso"), work], "travail"), { kind: "reconnect", account: work });
  });

  it("un compte nommé qui n'existe pas : un nouveau compte sous ce nom", () => {
    assert.deepEqual(cardState("gmail", [account("gmail", "active", "Perso")], "Travail"), { kind: "connect", alias: "Travail" });
  });

  it("un compte nommé qui marche : connecté", () => {
    const work = account("gmail", "active", "Travail");
    assert.deepEqual(cardState("gmail", [account("gmail", "active", "Perso"), work], "Travail"), { kind: "connected", account: work });
  });
});

describe("Le texte qui relance l'agent", () => {
  it("nomme l'application et le compte", () => {
    const gmail = account("gmail", "active", "Perso", "moi@gmail.com");
    assert.equal(accountLabel(gmail), "Perso, moi@gmail.com");
    assert.equal(continueText(catalog[0], gmail), "C'est connecté : Gmail (Perso, moi@gmail.com). Tu peux continuer.");
  });

  it("sans compte connu : seulement l'application", () => {
    assert.equal(continueText(catalog[2]), "C'est connecté : Notion. Tu peux continuer.");
  });
});

describe("Le compte d'une autorisation suivie", () => {
  it("le même identifiant", () => {
    const pending = account("gmail", "pending");
    assert.equal(linkedAccount({ accountId: pending.id, toolkit: "gmail", since: 0 }, [account("gmail", "active"), pending]), pending);
    assert.equal(linkedAccount({ accountId: "ca_parti", toolkit: "gmail", since: 0 }, [account("gmail", "active")]), undefined);
  });

  it("une application à clé : le compte créé depuis le clic prend la place du formulaire", () => {
    const old: ConnectedApp = { ...account("sendgrid", "active"), createdAt: 1_000 };
    const fresh: ConnectedApp = { ...account("sendgrid", "active"), createdAt: 500_000 };
    assert.equal(linkedAccount({ accountId: "kl_abc", toolkit: "sendgrid", since: 450_000 }, [old, fresh]), fresh);
    assert.equal(linkedAccount({ accountId: "kl_abc", toolkit: "sendgrid", since: 600_000 }, [old, fresh]), undefined, "rien de nouveau : le formulaire n'est pas encore envoyé");
  });
});

describe("Les applications qu'on @mentionne", () => {
  it("rien tant que les comptes ou le catalogue ne sont pas lus", () => {
    assert.deepEqual(mentionApps(null, catalog), []);
    assert.deepEqual(mentionApps([account("gmail", "active")], null), []);
  });

  it("une par application, avec son nom du catalogue et ses comptes, rangées par nom", () => {
    const perso = account("gmail", "active", "Perso");
    const work = account("gmail", "expired", "Travail");
    const agenda = account("googlecalendar", "active");
    const apps = mentionApps([perso, agenda, work], catalog);
    assert.deepEqual(
      apps.map((a) => [a.toolkit, a.name, a.accounts.map((c) => c.id)]),
      [
        ["gmail", "Gmail", [perso.id, work.id]],
        ["googlecalendar", "Google Agenda", [agenda.id]],
      ],
    );
  });

  it("ni un compte en cours d'autorisation ni un compte en échec", () => {
    assert.deepEqual(mentionApps([account("notion", "pending"), account("gmail", "failed")], catalog), []);
  });

  it("une application absente du catalogue garde son identifiant, sans logo", () => {
    const [replicate] = mentionApps([account("replicate", "active")], catalog);
    assert.equal(replicate.name, "replicate");
    assert.equal(replicate.logo, undefined);
  });
});
