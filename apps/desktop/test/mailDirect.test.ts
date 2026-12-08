/** La vue Mail sans passer par l'agent (`src/shared/mailDirect.ts`, ticket 29) : quand s'en passer, et ce qu'on relit du service. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fallsBack, fileSize, mailActionOf, mailRef, mailThreadOf, mailTime, personName, stillUnread } from "../src/shared/mailDirect.ts";
import { describe as describeView, mailKey, stableHash, type View } from "../src/shared/views.ts";

describe("la vue Mail sans l'agent", () => {
  it("un mail de Gmail se lit et se range sans l'agent ; un mail sans identifiant, ou d'Outlook, passe par lui", () => {
    assert.deepEqual(mailRef({ id: "18c2fa", thread: "18c2f0", account: "Perso" }), { account: "Perso", thread: "18c2f0", message: "18c2fa" });
    assert.deepEqual(mailRef({ id: "18c2fa" }), { message: "18c2fa" });
    assert.equal(mailRef({}), null);
    assert.equal(mailRef({ id: "AAMkAGI2TG93AAA=", thread: "AAQkAGI2/x+y=" }), null, "les identifiants d'Outlook");
  });

  it("les réponses du service qui font retomber sur l'agent", () => {
    for (const code of ["no_gmail", "not_gmail", "not_found", "device_only"]) assert.ok(fallsBack(409, code), code);
    assert.ok(fallsBack(404, undefined), "un service sans la route");
    assert.ok(!fallsBack(409, "reconnect"), "une boîte à reconnecter : l'agent n'y pourrait rien");
    assert.ok(!fallsBack(502, "gmail"));
    assert.ok(!fallsBack(409, "too_late"));
  });

  it("le fil relu : des paragraphes de texte, les liens en https seulement, rien d'autre", () => {
    const thread = mailThreadOf({
      thread: {
        id: "t1",
        account: "Perso",
        subject: "Devis",
        inbox: true,
        unread: true,
        more: 2,
        messages: [
          {
            id: "m1",
            from: "Jean <jean@hexa.fr>",
            to: ["moi@exemple.fr"],
            at: 1000,
            unread: true,
            parts: [[{ text: "Voir " }, { text: "le devis", url: "https://hexa.fr/d" }, { text: "piège", url: "javascript:alert(1)" }, { text: "" }], [], "pas un paragraphe"],
            quote: [[{ text: "avant" }]],
            attachments: [{ name: "devis.pdf", size: 2048, mime: "application/pdf" }, { size: 3 }],
            html: "<b>jamais</b>",
          },
          { from: "sans identifiant" },
        ],
      },
    });
    assert.equal(thread.messages.length, 1);
    const [m] = thread.messages;
    assert.deepEqual(m.parts, [[{ text: "Voir " }, { text: "le devis", url: "https://hexa.fr/d" }, { text: "piège" }]]);
    assert.deepEqual(m.attachments, [{ name: "devis.pdf", mime: "application/pdf", size: 2048 }]);
    assert.ok(!("html" in m));
    assert.equal(thread.more, 2);
    assert.deepEqual(mailThreadOf(null).messages, []);
  });

  it("un geste relu, et ce que la vue dit du non-lu", () => {
    assert.deepEqual(mailActionOf({ action: { id: "a1", kind: "archive", until: 5 } }), { id: "a1", kind: "archive", until: 5 });
    assert.equal(mailActionOf({ action: { id: "a1", kind: "delete" } }), null);
    const thread = mailThreadOf({ messages: [{ id: "m1", unread: false }, { id: "m2", unread: true }], unread: true });
    assert.equal(stillUnread({ id: "m1", unread: true }, thread, undefined), false, "le fil lu dit vrai pour son message");
    assert.equal(stillUnread({ id: "m3", unread: false }, thread, undefined), true, "sinon, le fil entier");
    assert.equal(stillUnread({ id: "m2", unread: true }, thread, true), false, "« Marquer comme lu » l'emporte");
    assert.equal(stillUnread({ id: "m2", unread: false }, null, false), true, "« Annuler » aussi");
    assert.equal(stillUnread({ unread: true }, null, undefined), true, "sans fil : ce que l'agent a dit");
  });

  it("les mots : l'heure d'un message, la taille d'une pièce jointe, un nom sans adresse", () => {
    const now = new Date(2026, 10, 9, 18, 0).getTime();
    assert.equal(mailTime(new Date(2026, 10, 9, 9, 5).getTime(), now), "9 h 05");
    assert.equal(mailTime(new Date(2026, 10, 3, 18, 30).getTime(), now), "mar. 3 nov., 18 h 30");
    assert.equal(mailTime(new Date(2025, 0, 1, 8, 0).getTime(), now), "mer. 1er janv. 2025, 8 h 00");
    assert.equal(mailTime(0, now), "");
    assert.equal(fileSize(800), "800 o");
    assert.equal(fileSize(2048), "2 Ko");
    assert.equal(fileSize(3_400_000), "3,4 Mo");
    assert.equal(fileSize(2_000_000), "2 Mo");
    assert.equal(fileSize(undefined), "");
    assert.equal(personName('"Jean Dupont" <jean@hexa.fr>'), "Jean Dupont");
    assert.equal(personName("<jean@hexa.fr>"), "jean@hexa.fr");
  });

  it("l'agent apprend ce que l'utilisateur a rangé lui-même dans Gmail", () => {
    const mails = [
      { id: "m1", from: "Jean <jean@hexa.fr>", subject: "Devis" },
      { from: "Banque", subject: "Relevé", at: "2026-11-09T08:00" },
    ];
    const view = { type: "mail", key: "boite", title: "Tes mails", spec: { mails }, conversationId: "c1", messageId: "x", lastMessageId: "x", createdAt: 0, updatedAt: 0 } as unknown as View;
    assert.equal(mailKey(mails[0]), "m1");
    assert.equal(mailKey(mails[1]), stableHash("Banque\nRelevé\n2026-11-09T08:00"), "la même empreinte qu'avant ce ticket");
    const items = [
      { id: "i1", data: { mail: "m1", archived: true, gmailRead: true } },
      { id: "i2", data: { mail: mailKey(mails[1]), gmailRead: true } },
    ];
    assert.equal(describeView(view, items, true), "2 mails : Jean, Devis ; Banque, Relevé. Archivés dans Gmail par l'utilisateur : Jean, Devis. Marqués comme lus dans Gmail par l'utilisateur : Banque, Relevé.");
    assert.equal(describeView(view, [], true), "2 mails : Jean, Devis ; Banque, Relevé.");
  });
});
