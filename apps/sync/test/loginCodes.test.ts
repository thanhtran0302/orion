/**
 * Reconnaître un code ou un lien de connexion dans un mail (src/loginCodes.ts, ticket #41) : de vrais textes, le site
 * de l'expéditeur, les refus, et les liens qui mènent ailleurs. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { aroundCode, extractCode, htmlText, loginLink, mailCode, mailFromSite, refusedCategory, senderName, sentFromDomain, siteOf } from "../src/loginCodes.ts";

const lumen = siteOf("https://www.lumen-demo.fr/connexion")!;
const ameli = siteOf("ameli.fr")!;

describe("le code d'un mail", () => {
  it("comme sur le Mac : le site, et le code d'un message court", () => {
    assert.deepEqual(lumen, { domain: "lumen-demo.fr", host: "lumen-demo.fr", names: ["lumendemo", "lumen"] });
    assert.deepEqual(extractCode("Votre code Lumen : 482913\n\n@lumen-demo.fr #482913"), { code: "482913", bound: "lumen-demo.fr" });
    assert.deepEqual(extractCode("G-482913 is your Google verification code."), { code: "482913" });
  });

  it("le code du sujet, ou le seul code près d'un mot qui l'annonce ; l'année, l'adresse et le téléphone du pied de mail ne comptent pas", () => {
    assert.deepEqual(mailCode("482913 est votre code Lumen", ""), { code: "482913" });
    const ameliText = [
      "Bonjour,",
      "Pour vous connecter à votre compte ameli depuis un nouvel appareil, saisissez le code de sécurité suivant :",
      "",
      "731 044",
      "",
      "Ce code est valable 10 minutes.",
      "Assurance Maladie, 50 avenue du Professeur André Lemierre, 75986 Paris Cedex 20. Tél. 3646. © 2026",
    ].join("\n");
    assert.deepEqual(mailCode("Votre code de sécurité ameli", ameliText), { code: "731044" });
    assert.deepEqual(mailCode("Connexion à SNCF Connect", "Votre code de vérification : K7XQ2M\nIl expire dans 15 minutes."), { code: "K7XQ2M" });
    assert.deepEqual(mailCode("Connexion à Lumen", "Votre code de connexion : 482913\nIl expire dans 10 minutes.\n© 2026 Lumen, 75008 Paris"), { code: "482913" }, "un pied de mail tout près");
    assert.deepEqual(mailCode("Lumen", "Bonjour,\n482913 est ton code de connexion.\n2026"), { code: "482913" }, "le code avant son mot, sur la même ligne");
    assert.equal(mailCode("Bienvenue !", "Votre code promo NOEL2026 vous attend. Livraison au 75008 Paris."), null, "un code promo n'est pas un code de connexion");
    assert.equal(mailCode("Vos codes", "Code 4821 pour la porte, code 7733 pour le garage."), null, "deux codes : on ne devine pas");
    assert.equal(mailCode("Facture", "Votre facture n° 2026-1187 du 7 novembre est disponible."), null);
  });

  it("le texte d'un mail en HTML : sans balises ni styles, avec ses lignes", () => {
    const html = '<html><head><style>.x{color:red}</style></head><body><p>Votre code&nbsp;:</p><div class="code">482&#32;913</div><p>&copy; Lumen</p></body></html>';
    assert.equal(htmlText(html), "Votre code :\n482 913\n© Lumen");
    assert.equal(htmlText("Déjà du texte"), "Déjà du texte");
  });

  it("un mail piégé ne fige pas le service et ne fait pas jeter la lecture", () => {
    assert.equal(htmlText("<p>Code&#x110000; : 482913</p>"), "Code : 482913");
    const started = Date.now();
    htmlText(`${"<head>".repeat(150_000)}<p>482913</p>`);
    htmlText(`${"<!--".repeat(150_000)}<p>482913</p>`);
    assert.ok(Date.now() - started < 1000, "en un passage");
  });

  it("ce qui entoure le code, pour les refus : pas le pied du mail", () => {
    const text = `Votre code : 482913.\n${"x".repeat(400)}\nMot de passe oublié ? Réinitialisez-le ici.`;
    assert.equal(refusedCategory(lumen, { text: aroundCode(text, "482913") }), null);
    assert.equal(refusedCategory(lumen, { text }), "recovery", "le mail entier, lui, parlerait de récupération");
    assert.match(aroundCode("Code : 482 913", "482913"), /482 913/);
  });
});

describe("le mail vient-il du site", () => {
  const mail = (from: string, subject: string) => ({ from, subject });

  it("l'adresse de l'expéditeur dans le domaine du site, sous-domaines compris", () => {
    assert.equal(sentFromDomain(mail("Lumen <no-reply@lumen-demo.fr>", "Code"), lumen), true);
    assert.equal(sentFromDomain(mail("Lumen <no-reply@mail.lumen-demo.fr>", "Code"), lumen), true);
    assert.equal(sentFromDomain(mail("Lumen <no-reply@lumen-demo.fr.evil.com>", "Code"), lumen), false);
    assert.equal(sentFromDomain(mail("Lumen <no-reply@notlumen-demo.fr>", "Code"), lumen), false);
  });

  it("sinon le nom du site, à la fois dans le nom affiché et dans le sujet (Ameli écrit depuis assurance-maladie.fr)", () => {
    assert.equal(mailFromSite(mail("Ameli <ne-pas-repondre@assurance-maladie.fr>", "Votre code de sécurité ameli"), null, ameli), true);
    assert.equal(mailFromSite(mail("Ameli <ne-pas-repondre@assurance-maladie.fr>", "Votre code de sécurité"), null, ameli), false, "le nom seul ne suffit pas");
    assert.equal(mailFromSite(mail("Doctolib <no-reply@doctolib.fr>", "Code Doctolib"), null, lumen), false);
    assert.equal(mailFromSite(mail("X <a@b.fr>", "Code"), { code: "1", bound: "lumen-demo.fr" }, lumen), true, "la ligne « @site »");
    assert.equal(mailFromSite(mail("Lumen <a@lumen-demo.fr>", "Code"), { code: "1", bound: "autre.fr" }, lumen), false);
    assert.equal(senderName('"Lumen" <no-reply@lumen-demo.fr>'), "Lumen");
    assert.equal(senderName("no-reply@lumen-demo.fr"), "no-reply@lumen-demo.fr");
  });

  it("refusés : un mail de banque, un paiement, Google, quel que soit le site demandé", () => {
    assert.equal(refusedCategory(lumen, { sender: "PayPal", text: "Votre code : 482913" }), "bank");
    assert.equal(refusedCategory(lumen, { sender: "Lumen", text: "Code 482913 pour confirmer votre achat de 49,90 €" }), "payment");
    assert.equal(refusedCategory(lumen, { sender: "Google", text: "G-482913" }), "platform");
    assert.equal(refusedCategory(siteOf("accounts.google.com")!), "platform");
  });
});

describe("le lien de connexion d'un mail", () => {
  it("un seul lien de connexion, en https, sur le domaine du site : le bouton et l'adresse en clair n'en font qu'un", () => {
    const raw = '<a href="https://www.lumen-demo.fr/auth/magic?token=abc&amp;u=1">Se connecter</a> ou copiez https://www.lumen-demo.fr/auth/magic?token=abc&u=1. <a href="https://www.lumen-demo.fr/aide">Aide</a> <img src="https://cdn.lumen-demo.fr/logo.png">';
    assert.deepEqual(loginLink(raw, lumen), { link: "https://www.lumen-demo.fr/auth/magic?token=abc&u=1" });
  });

  it("un lien qui passe par un traceur n'est jamais ouvert : on dit seulement où il mène", () => {
    const raw = '<a href="https://click.mailer-tracker.com/ls/click?upn=xyz&login=1">Se connecter</a> <a href="https://www.lumen-demo.fr/desinscription">Se désinscrire</a>';
    assert.deepEqual(loginLink(raw, lumen), { elsewhere: "click.mailer-tracker.com" });
  });

  it("ni http, ni deux liens différents, ni rien qui ressemble à une connexion", () => {
    assert.equal(loginLink("http://www.lumen-demo.fr/login?token=abc", lumen), null);
    assert.equal(loginLink("https://lumen-demo.fr/login?t=1 https://lumen-demo.fr/login?t=2", lumen), null);
    assert.equal(loginLink("https://www.lumen-demo.fr/catalogue/robes", lumen), null);
    assert.equal(loginLink("https://user:pass@lumen-demo.fr/login?t=1", lumen), null);
  });
});
