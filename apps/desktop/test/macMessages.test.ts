/**
 * Messages et appels du Mac (src/main/macMessages.ts), sur de fausses bases qui ont la forme de celles d'Apple :
 * `chat.db` (Messages) et `CallHistory.storedata` (les appels). Lancer avec `pnpm test`.
 */
process.env.TZ = "Europe/Paris";

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";
import { appleDate, belongsTo, callHistory, canRead, chatMessages, chatsNamed, chatsWith, codeLimit, extractCode, handleKey, lastRowid, maskCodes, messagesAfter, neverListed, open, receivedSince, recentChats, refusedCategory, searchMessages, sentSince, siteOf, typedText } from "../src/main/macMessages.ts";

const dir = mkdtempSync(join(tmpdir(), "orion-messages-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const APPLE = 978_307_200_000;
const at = (iso: string) => new Date(iso).getTime();
/** Une date de Messages : des nanosecondes depuis 2001. */
const ns = (iso: string) => BigInt(at(iso) - APPLE) * 1_000_000n;

/** Un `attributedBody` comme ceux de macOS 13 et plus : le texte suit « NSString » et sa longueur. */
function archived(text: string): Uint8Array {
  const bytes = Buffer.from(text, "utf8");
  const length = bytes.length < 0x80 ? Buffer.from([bytes.length]) : Buffer.from([0x81, bytes.length & 0xff, bytes.length >> 8]);
  return Buffer.concat([Buffer.from("\x04\x0bstreamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x12NSAttributedString\x00\x84\x84\x08NSObject\x00\x85\x92\x84\x84\x84\x08NSString", "latin1"), Buffer.from([0x01, 0x94, 0x84, 0x01, 0x2b]), length, bytes, Buffer.from([0x86, 0x84])]);
}

let messagesPath: string;
let callsPath: string;

before(() => {
  messagesPath = join(dir, "chat.db");
  const db = new DatabaseSync(messagesPath);
  db.exec(`
    CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT, service TEXT);
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT, chat_identifier TEXT, display_name TEXT, service_name TEXT);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT, text TEXT, attributedBody BLOB, handle_id INTEGER, date INTEGER, is_from_me INTEGER,
      is_read INTEGER, cache_has_attachments INTEGER, item_type INTEGER DEFAULT 0, associated_message_type INTEGER DEFAULT 0, error INTEGER DEFAULT 0);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER);
    CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
    INSERT INTO handle VALUES (1, '+33612345678', 'iMessage'), (2, 'paul@exemple.fr', 'iMessage'), (3, '+33698765432', 'SMS');
    INSERT INTO chat VALUES (1, 'iMessage;-;+33612345678', '+33612345678', '', 'iMessage'), (2, 'iMessage;+;chat42', 'chat42', 'Week-end à Lisbonne', 'iMessage'), (3, 'SMS;-;+33698765432', '+33698765432', '', 'SMS');
    INSERT INTO chat_handle_join VALUES (1, 1), (2, 1), (2, 2), (3, 3);
  `);
  const add = db.prepare("INSERT INTO message (ROWID, text, attributedBody, handle_id, date, is_from_me, is_read, cache_has_attachments, associated_message_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const join_ = db.prepare("INSERT INTO chat_message_join VALUES (?, ?, 0)");
  const message = (id: number, chat: number, iso: string, from: number, body: { text?: string; archived?: string }, opts: { me?: boolean; read?: boolean; att?: boolean; tapback?: boolean } = {}) => {
    add.run(id, body.text ?? null, body.archived ? archived(body.archived) : null, from, ns(iso), opts.me ? 1 : 0, opts.read === false ? 0 : 1, opts.att ? 1 : 0, opts.tapback ? 2000 : 0);
    join_.run(chat, id);
  };
  message(1, 1, "2026-11-03T18:00:00+01:00", 1, { text: "Tu viens demain ?" });
  message(2, 1, "2026-11-03T18:05:00+01:00", 0, { archived: "Oui, vers 20 h 🙂" }, { me: true });
  message(3, 1, "2026-11-04T09:12:00+01:00", 1, { archived: `Le code de la porte est 4521. ${"Long. ".repeat(30)}` }, { read: false });
  message(4, 1, "2026-11-04T09:13:00+01:00", 1, { text: "Aimé « Oui, vers 20 h »" }, { tapback: true, read: false });
  message(5, 2, "2026-11-02T21:00:00+01:00", 2, { text: "Les billets sont pris ✈️￼" }, { att: true });
  message(6, 3, "2026-11-01T10:00:00+01:00", 3, { text: "Votre colis arrive demain" });
  db.close();

  callsPath = join(dir, "CallHistory.storedata");
  const calls = new DatabaseSync(callsPath);
  calls.exec(`CREATE TABLE ZCALLRECORD (Z_PK INTEGER PRIMARY KEY, ZDATE TIMESTAMP, ZDURATION FLOAT, ZORIGINATED INTEGER, ZANSWERED INTEGER, ZADDRESS VARCHAR, ZNAME VARCHAR, ZCALLTYPE INTEGER, ZSERVICE_PROVIDER VARCHAR)`);
  const call = calls.prepare("INSERT INTO ZCALLRECORD (ZDATE, ZDURATION, ZORIGINATED, ZANSWERED, ZADDRESS, ZNAME, ZCALLTYPE, ZSERVICE_PROVIDER) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const seconds = (iso: string) => (at(iso) - APPLE) / 1000;
  call.run(seconds("2026-11-04T08:30:00+01:00"), 0, 0, 0, "+33612345678", null, 1, "com.apple.Telephony");
  call.run(seconds("2026-11-03T19:00:00+01:00"), 312.4, 1, 1, "+33698765432", "Plombier", 1, "com.apple.Telephony");
  call.run(seconds("2026-11-02T12:00:00+01:00"), 65, 0, 1, "paul@exemple.fr", null, 16, "com.apple.FaceTime");
  call.run(seconds("2026-10-20T12:00:00+01:00"), 10, 0, 1, "+33600000000", null, 1, "com.apple.Telephony");
  calls.close();
});

describe("le texte et les dates de Messages", () => {
  it("le texte archivé de macOS 13 et plus, court ou long", () => {
    assert.equal(typedText(archived("Bonjour")), "Bonjour");
    const long = "é".repeat(200);
    assert.equal(typedText(archived(long)), long);
    assert.equal(typedText(null), null);
    assert.equal(typedText(Buffer.from("rien à voir")), null);
  });

  it("nanosecondes ou secondes depuis 2001, et les clés des identifiants", () => {
    assert.equal(appleDate(ns("2026-11-04T09:12:00+01:00")), at("2026-11-04T09:12:00+01:00"));
    assert.equal(appleDate((at("2016-05-01T10:00:00Z") - APPLE) / 1000), at("2016-05-01T10:00:00Z"));
    assert.equal(handleKey("+33 6 12 34 56 78"), handleKey("06 12 34 56 78"));
    assert.equal(handleKey("Paul@Exemple.fr"), "paul@exemple.fr");
  });

  it("une base que macOS refuse, ou qui manque", () => {
    assert.equal(canRead(messagesPath), true);
    assert.equal(canRead(join(dir, "absente.db")), false);
  });
});

describe("les routines « Quand un message arrive » (ticket 49)", () => {
  it("les messages reçus après le curseur : jamais les siens ni les réactions, les codes masqués", () => {
    const db = open(messagesPath);
    try {
      assert.equal(lastRowid(db), 6);
      const after = messagesAfter(db, 1);
      assert.deepEqual(
        after.map((m) => [m.rowid, m.sender]),
        [
          [3, "+33612345678"],
          [5, "paul@exemple.fr"],
          [6, "+33698765432"],
        ],
      );
      assert.match(after[0].text, /^Le code de la porte est \[code hidden\]\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\. Long\./);
      assert.equal(after[0].at, at("2026-11-04T09:12:00+01:00"));
      assert.deepEqual(messagesAfter(db, 6), []);
    } finally {
      db.close();
    }
  });
});

describe("les conversations", () => {
  it("les dernières, avec leur dernier vrai message (pas une réaction) et ce qui n'est pas lu", () => {
    const db = open(messagesPath);
    const chats = recentChats(db, { limit: 10 });
    assert.deepEqual(
      chats.map((c) => [c.chat.guid, c.unread, c.last.text.slice(0, 26), c.chat.group]),
      [
        ["iMessage;-;+33612345678", 1, "Le code de la porte est [c", false],
        ["iMessage;+;chat42", 0, "Les billets sont pris ✈️", true],
        ["SMS;-;+33698765432", 0, "Votre colis arrive demain", false],
      ],
    );
    assert.ok(chats[0].last.text.startsWith("Le code de la porte est [code hidden]. Long."), "le code de la porte ne sort pas");
    assert.equal(chats[1].last.attachment, true);
    assert.deepEqual(chats[1].chat.members, ["+33612345678", "paul@exemple.fr"]);
    assert.deepEqual(recentChats(db, { unread: true, limit: 10 }).map((c) => c.chat.id), [1]);
    db.close();
  });

  it("avec une personne : ses tête-à-tête, par son numéro écrit autrement ; un groupe par son nom ou son identifiant", () => {
    const db = open(messagesPath);
    assert.deepEqual(chatsWith(db, ["06 12 34 56 78"]).map((c) => c.id), [1]);
    assert.deepEqual(chatsWith(db, ["paul@exemple.fr"]).map((c) => c.id), [2], "seulement le groupe, faute de tête-à-tête");
    assert.deepEqual(chatsWith(db, [], "iMessage;+;chat42").map((c) => c.title), ["Week-end à Lisbonne"]);
    assert.deepEqual(chatsNamed(db, "lisbonne").map((c) => c.id), [2]);
    const messages = chatMessages(db, [1], 10);
    assert.deepEqual(
      messages.map((m) => [m.fromMe, m.text.slice(0, 17)]),
      [
        [false, "Tu viens demain ?"],
        [true, "Oui, vers 20 h 🙂"],
        [false, "Le code de la por"],
      ],
    );
    assert.equal(messages[0].sender, "+33612345678");
    db.close();
  });

  it("chercher dans le texte, archivé ou non, sans majuscules", () => {
    const db = open(messagesPath);
    assert.deepEqual(searchMessages(db, "code", 10).map((m) => m.chat), [1]);
    assert.deepEqual(searchMessages(db, "billets", 10).map((m) => m.chat), [2]);
    assert.deepEqual(searchMessages(db, "COLIS", 10).map((m) => m.chat), [3]);
    assert.deepEqual(searchMessages(db, "100%", 10), []);
    db.close();
  });

  it("retrouver le message qu'on vient d'envoyer, par la conversation ou par le numéro", () => {
    const db = open(messagesPath);
    const since = at("2026-11-03T18:04:00+01:00");
    assert.deepEqual(sentSince(db, "iMessage;-;+33612345678", "Oui, vers 20 h 🙂", since), { error: false });
    assert.deepEqual(sentSince(db, "06 12 34 56 78", "Oui, vers 20 h 🙂", since), { error: false });
    assert.equal(sentSince(db, "iMessage;-;+33612345678", "Autre chose", since), null);
    db.close();
  });
});

describe("les codes reçus ne sortent pas", () => {
  it("un code de connexion, de paiement ou de porte est masqué ; le reste du message reste lisible", () => {
    const cases: [string, string][] = [
      ["Votre code Doctolib : 482913. Ne le communiquez à personne.", "Votre code Doctolib : [code hidden]. Ne le communiquez à personne."],
      ["G-482913 is your Google verification code.", "G-[code hidden] is your Google verification code."],
      ["Code de sécurité : 482 913", "Code de sécurité : [code hidden]"],
      ["Votre mot de passe temporaire : K7XQ2M", "Votre mot de passe temporaire : [code hidden]"],
      ["Code de validation de votre paiement de 49,90 € : 7741", "Code de validation de votre paiement de 49,90 € : [code hidden]"],
      ["Ton RDV du 04/11/2026 à 20:30, code 1234.", "Ton RDV du 04/11/2026 à 20:30, code [code hidden]."],
      [
        "Le digicode c'est 4521, appelle-moi au 06 12 34 56 78 ou au 0612345678 si ça bloque",
        "Le digicode c'est [code hidden], appelle-moi au 06 12 34 56 78 ou au 0612345678 si ça bloque",
      ],
    ];
    for (const [text, masked] of cases) assert.equal(maskCodes(text), masked);
  });

  it("un message qui ne parle pas de code reste tel quel", () => {
    for (const text of ["Ton colis 482913 arrive demain", "Rendez-vous au 1250 avenue du Prado à 20h30", "Regarde ce tableau Pinterest 123456", ""]) assert.equal(maskCodes(text), text);
  });

  it("une recherche ne rend pas un message trouvé seulement dans son code", () => {
    const db = open(messagesPath);
    assert.deepEqual(searchMessages(db, "4521", 10), []);
    assert.deepEqual(searchMessages(db, "45", 10), []);
    assert.deepEqual(
      searchMessages(db, "porte", 10).map((m) => m.text.slice(0, 37)),
      ["Le code de la porte est [code hidden]"],
    );
    assert.ok(chatMessages(db, [1], 10).every((m) => !m.text.includes("4521")));
    db.close();
  });
});

describe("les codes de connexion", () => {
  const lumen = siteOf("https://www.lumen-demo.fr/connexion")!;

  it("le site : son domaine et les noms qui le désignent", () => {
    assert.deepEqual(lumen, { domain: "lumen-demo.fr", host: "lumen-demo.fr", names: ["lumendemo", "lumen"] });
    assert.equal(siteOf("compte.ameli.fr")!.domain, "ameli.fr");
    assert.equal(siteOf("impots.gouv.fr")!.domain, "impots.gouv.fr");
    assert.equal(siteOf("lumen.paul.workers.dev")!.domain, "paul.workers.dev");
    assert.deepEqual(siteOf("lumen.paul.workers.dev")!.names, ["lumen", "paul"]);
    assert.equal(siteOf("pas un site"), null);
  });

  it("le code d'un message : la ligne « @site #code », sinon un code annoncé ; jamais deux codes, ni un message sans code", () => {
    assert.deepEqual(extractCode("Votre code Lumen : 482913\n\n@lumen-demo.fr #482913"), { code: "482913", bound: "lumen-demo.fr" });
    assert.deepEqual(extractCode("Votre code de connexion Lumen : 482 913. Il expire dans 10 min."), { code: "482913" });
    assert.deepEqual(extractCode("G-482913 is your Google verification code."), { code: "482913" });
    assert.deepEqual(extractCode("Code de vérification : K7XQ2M"), { code: "K7XQ2M" });
    assert.equal(extractCode("Code 4821 ou code 7733 ?"), null);
    assert.equal(extractCode("Ton colis 482913 arrive demain"), null);
    assert.equal(extractCode("RDV à 14h30 au 06 12 34 56 78"), null);
  });

  it("le message vient-il du site : la ligne « @site », l'expéditeur, ou le nom du site dans le texte", () => {
    const sms = (sender: string, text: string) => ({ sender, text });
    assert.equal(belongsTo(sms("38200", "x"), { code: "1", bound: "lumen-demo.fr" }, lumen), true);
    assert.equal(belongsTo(sms("38200", "x"), { code: "1", bound: "lumen-demo.com" }, lumen), false, "un autre domaine");
    assert.equal(belongsTo(sms("LUMEN", "Votre code : 482913"), { code: "482913" }, lumen), true);
    assert.equal(belongsTo(sms("38200", "Lumen : votre code est 482913"), { code: "482913" }, lumen), true);
    assert.equal(belongsTo(sms("38200", "Votre code Doctolib : 482913"), { code: "482913" }, lumen), false);
    assert.equal(belongsTo(sms("+33612345678", "Le code de la porte est 4521"), { code: "4521" }, lumen), false);
  });

  it("ce qui ne se lit jamais seul : banque, paiement, récupération, grandes plateformes, opérateur, identité", () => {
    assert.equal(refusedCategory(lumen), null);
    assert.equal(refusedCategory(lumen, { sender: "LUMEN", text: "Votre code de connexion : 482913" }), null);
    assert.equal(refusedCategory(siteOf("mabanque.bnpparibas")!), "bank");
    assert.equal(refusedCategory(siteOf("boursobank.com")!), "bank");
    assert.equal(refusedCategory(lumen, { sender: "PAYPAL", text: "Code 482913" }), "bank");
    assert.equal(refusedCategory(lumen, { sender: "LUMEN", text: "Code 482913 pour valider votre paiement de 49,90 €" }), "payment");
    assert.equal(refusedCategory(lumen, { sender: "LUMEN", text: "Mot de passe oublié ? Votre code : 482913" }), "recovery");
    assert.equal(refusedCategory(siteOf("appleid.apple.com")!), "platform");
    assert.equal(refusedCategory(siteOf("accounts.google.com")!), "platform");
    assert.equal(refusedCategory(lumen, { sender: "SFR", text: "Votre code RIO est 01P123456789X" }), "telecom");
    assert.equal(refusedCategory(lumen, { sender: "38200", text: "France Identité : code 482913" }), "identity");
  });

  it("« Ne jamais lire les codes de… » : le site, ses sous-domaines, l'expéditeur par son nom ou son adresse", () => {
    const never = ["lumen-demo.fr"];
    assert.equal(neverListed(never, lumen), true);
    assert.equal(neverListed(never, siteOf("compte.lumen-demo.fr")!), true);
    assert.equal(neverListed(["compte.lumen-demo.fr"], lumen), true, "une entrée vaut pour tout le site");
    assert.equal(neverListed(never, siteOf("doctolib.fr")!), false);
    assert.equal(neverListed(never, siteOf("doctolib.fr")!, "LUMEN"), true, "un SMS signé du nom du site");
    assert.equal(neverListed(never, siteOf("doctolib.fr")!, "Lumen <no-reply@mail.lumen-demo.fr>"), true, "un mail de son domaine");
    assert.equal(neverListed(never, siteOf("doctolib.fr")!, "+33612345678"), false);
    assert.equal(neverListed([], lumen, "LUMEN"), false);
    assert.equal(neverListed(["pas un site"], lumen), false);
  });

  it("les limites : 10 codes par heure sur ce Mac, 3 par site ; une heure plus tard, ça repart", () => {
    const now = Date.parse("2026-11-08T10:00:00+01:00");
    const typed = (domain: string, minutesAgo: number) => ({ at: now - minutesAgo * 60_000, domain });
    assert.equal(codeLimit([], "lumen-demo.fr", now), null);
    assert.equal(codeLimit([typed("lumen-demo.fr", 5), typed("lumen-demo.fr", 10)], "lumen-demo.fr", now), null);
    assert.equal(codeLimit([typed("lumen-demo.fr", 5), typed("lumen-demo.fr", 10), typed("lumen-demo.fr", 50)], "lumen-demo.fr", now), "site");
    assert.equal(codeLimit([typed("lumen-demo.fr", 5), typed("lumen-demo.fr", 10), typed("lumen-demo.fr", 50)], "ameli.fr", now), null);
    assert.equal(codeLimit([typed("lumen-demo.fr", 5), typed("lumen-demo.fr", 10), typed("lumen-demo.fr", 61)], "lumen-demo.fr", now), null);
    const ten = Array.from({ length: 10 }, (_, i) => typed(`site${i}.fr`, i));
    assert.equal(codeLimit(ten, "ameli.fr", now), "hour");
  });

  it("les messages reçus depuis un moment, texte entier, le plus récent d'abord ; jamais les miens", () => {
    const db = open(messagesPath);
    const got = receivedSince(db, at("2026-11-03T00:00:00+01:00"));
    assert.deepEqual(got.map((m) => [m.id, m.sender]), [[3, "+33612345678"], [1, "+33612345678"]]);
    assert.ok(got[0].text.startsWith("Le code de la porte est 4521."), "le texte entier, pour y chercher un code");
    db.close();
  });
});

describe("les appels", () => {
  it("entre deux dates : qui, quand, combien de temps, manqués, et par quoi", () => {
    const db = open(callsPath);
    const calls = callHistory(db, { from: at("2026-10-28T00:00:00+01:00"), to: at("2026-11-05T00:00:00+01:00"), limit: 50 });
    assert.deepEqual(calls, [
      { at: at("2026-11-04T08:30:00+01:00"), duration: 0, outgoing: false, answered: false, number: "+33612345678", kind: "phone" },
      { at: at("2026-11-03T19:00:00+01:00"), duration: 312, outgoing: true, answered: true, number: "+33698765432", name: "Plombier", kind: "phone" },
      { at: at("2026-11-02T12:00:00+01:00"), duration: 65, outgoing: false, answered: true, number: "paul@exemple.fr", kind: "FaceTime audio" },
    ]);
    db.close();
  });
});
