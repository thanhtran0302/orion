/**
 * Répondre à un mail du brief du matin (src/main/briefText.ts) : « Préparer une réponse » demande un brouillon dans
 * Gmail ; « Répondre avec ce brouillon » (ticket #10) donne à Orion le texte relu par l'utilisateur, avec le fil exact en
 * note. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BriefMail } from "../src/shared/types.ts";
import { REPLY_CHARS, replyRequest, replyText } from "../src/main/briefText.ts";

const mail: BriefMail = {
  id: "gm:moi@exemple.fr:18c2",
  account: "moi@exemple.fr",
  messageId: "18c2",
  threadId: "18c0",
  from: "Martin Dupont",
  address: "martin@exemple.fr",
  subject: "Rendez-vous de jeudi",
  why: "Une question ou une demande qui attend une réponse.",
  at: 0,
  draft: "Salut Martin,\n\nOui, jeudi 14 h me va.\n\nThanh",
};

describe("répondre à un mail du brief", () => {
  it("« Préparer une réponse » : un brouillon dans Gmail, jamais un envoi, le fil en note", () => {
    const { text, note } = replyRequest(mail);
    assert.equal(text, "Prépare une réponse au mail de Martin Dupont « Rendez-vous de jeudi ». Écris-la en brouillon dans Gmail, dans le même fil, sans l'envoyer.");
    assert.match(note, /ne l'envoie pas/);
    assert.match(note, /^- fil \(thread_id\) : 18c0$/m);
    assert.match(note, /^- message \(message_id\) : 18c2$/m);
  });

  it("« Répondre avec ce brouillon » : le texte relu par l'utilisateur, à l'expéditeur seulement, dans le même fil", () => {
    const edited = "Salut Martin,\n\nOui pour jeudi, mais plutôt 15 h.\n\nThanh";
    const { text, note } = replyRequest(mail, edited);
    assert.equal(text, `Réponds au mail de Martin Dupont « Rendez-vous de jeudi » avec ce texte :\n\n${edited}`);
    assert.match(note, /dans ce fil, à son expéditeur seulement, sans copie, avec le texte de l'utilisateur tel quel/);
    assert.match(note, /^- boîte Gmail : moi@exemple\.fr$/m);
    assert.match(note, /^- expéditeur : martin@exemple\.fr$/m);
    assert.match(note, /^- fil \(thread_id\) : 18c0$/m);
    assert.doesNotMatch(note, /ne l'envoie pas/);
    // Sans brouillon (vide), c'est « Préparer une réponse ».
    assert.match(replyRequest(mail, null).text, /^Prépare une réponse/);
  });

  it("le texte laissé par l'utilisateur : sans espaces en trop ; vide, rien ; trop long, coupé", () => {
    assert.equal(replyText("  Oui.  \r\n\r\n\r\n\r\nThanh \n"), "Oui.\n\nThanh");
    assert.equal(replyText("   \n "), null);
    assert.equal(replyText(42), null);
    assert.equal(replyText("x".repeat(REPLY_CHARS + 10))?.length, REPLY_CHARS);
  });
});
