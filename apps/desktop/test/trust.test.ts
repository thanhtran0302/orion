/**
 * Les niveaux de confiance dans l'app (src/shared/trust.ts, ticket 7) : le niveau qui vaut dans une conversation, les
 * boutons des cartes de lecture et de modification, la ligne « Autorisé seul », le journal, et la consigne de l'agent.
 * Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyAnswer } from "../src/shared/answers.ts";
import {
  accessButtons,
  accessDone,
  accessTitle,
  accessWhere,
  agentTrust,
  approvalLine,
  commandGrant,
  effectiveTrust,
  fieldText,
  fullConfirm,
  grantsToSend,
  isGrant,
  journalDays,
  journalDecision,
  journalLine,
  TRUST,
  trustNotes,
  trustValue,
} from "../src/shared/trust.ts";
import type { AccessRequest, ChatMessage, JournalEntry } from "../src/shared/types.ts";

describe("le niveau qui vaut", () => {
  it("la conversation, sinon la fiche, sinon « Lire sans demander » ; une valeur illisible : « Ask me »", () => {
    assert.equal(agentTrust(undefined), "read");
    assert.equal(agentTrust({ trust: "sends" }), "sends");
    assert.equal(effectiveTrust({ trust: "full" }, { trust: "ask" }), "full");
    assert.equal(effectiveTrust({}, { trust: "ask" }), "ask");
    assert.equal(effectiveTrust(undefined, undefined), "read");
    assert.equal(trustValue("tout faire"), "ask");
    assert.equal(effectiveTrust({ trust: "tout faire" as never }, { trust: "full" }), "ask");
  });

  it("les noms, les phrases, la confirmation de « Me laisser faire »", () => {
    assert.deepEqual(
      Object.values(TRUST).map((t) => t.short),
      ["Ask me", "Read alone", "Sends", "Free"],
    );
    assert.equal(TRUST.read.phrase, "I read your emails, calendar and documents without bothering you. I ask you before changing or sending anything.");
    const c = fullConfirm("Mariage");
    assert.equal(c.title, "Let Mariage do everything?");
    assert.match(c.text, /^It will be able to send emails and messages on your behalf without showing them to you\. Payments and your passwords will always need your approval\./);
    assert.equal(c.yes, "Yes, let it");
  });
});

const request = (extra: Partial<AccessRequest> = {}): AccessRequest => ({
  id: "r1",
  kind: "read",
  state: "pending",
  createdAt: 1,
  holdUntil: 2,
  agentName: "Orion",
  app: "gmail",
  appName: "Gmail",
  account: "Perso",
  summary: "lire tes e-mails",
  actions: [{ tool: "GMAIL_FETCH_EMAILS", kind: "read", label: "Lire tes e-mails", fields: [] }],
  choices: ["once", "conversation", "always", "deny"],
  ...extra,
});

describe("les cartes de lecture et de modification", () => {
  it("lecture : « Autoriser pour cette conversation » d'abord", () => {
    assert.equal(accessTitle(request()), "Orion wants to lire tes e-mails");
    assert.equal(accessWhere(request()), "Gmail “Perso”");
    assert.deepEqual(
      accessButtons(request()).map((b) => b.label),
      ["Allow for this conversation", "Once", "Always for Orion", "Decline"],
    );
  });

  it("modification : « Allow once » d'abord, « Toujours » nomme l'action ; sans agent connu, pas de « toujours »", () => {
    const write = request({ kind: "write", summary: "créer un événement", appName: "Google Agenda", actions: [{ tool: "GOOGLECALENDAR_CREATE_EVENT", kind: "write", label: "Créer un événement", fields: [] }] });
    assert.deepEqual(
      accessButtons(write).map((b) => b.label),
      ["Allow once", "Always allow “Créer un événement” for Orion", "For this whole conversation", "Decline"],
    );
    assert.deepEqual(
      accessButtons({ ...write, choices: ["once", "deny"] }).map((b) => b.choice),
      ["once", "deny"],
    );
  });

  it("une date lisible sur la carte ; le reste tel quel", () => {
    assert.equal(fieldText("2026-11-14T18:30"), "Saturday, November 14 at 18:30");
    assert.equal(fieldText("2026-11-14"), "Saturday, November 14");
    assert.equal(fieldText("Dîner chez Paul"), "Dîner chez Paul");
  });

  it("une carte réglée : sa ligne", () => {
    assert.equal(accessDone(request({ state: "allowed", decision: "always", deviceName: "iPhone de Sophie" })), "Allowed forever from iPhone de Sophie");
    assert.equal(accessDone(request({ state: "denied" })), "You declined");
    assert.equal(accessDone(request({ state: "expired" })), "No answer in time: nothing was done");
  });
});

describe("une demande réglée sans toi", () => {
  const reply = (): ChatMessage => ({ id: "m1", role: "assistant", text: "", createdAt: 1, status: "running", approvals: [{ id: "a1", requestId: "prm_1", generation: 1, detail: "rm -rf /tmp/x", state: "pending" }] });

  it("par le niveau : « Autorisé seul · Ask me seulement pour les envois »", () => {
    const m = reply();
    assert.ok(applyAnswer(m, { messageId: "m1", requestId: "prm_1", generation: 1, choice: "once", by: "trust", rule: "level:sends", label: "Ask me seulement pour les envois", at: 1 }));
    assert.equal(m.approvals![0].state, "answered");
    assert.equal(approvalLine(m.approvals![0]), "Allowed on its own · Ask me seulement pour les envois");
  });

  it("par une autorisation : « Autorisé seul · ton autorisation « … » » ; un appareil : la ligne habituelle", () => {
    const m = reply();
    applyAnswer(m, { messageId: "m1", requestId: "prm_1", generation: 1, choice: "once", by: "grant", rule: "grant:g_1", label: "Command on its computer", at: 1 });
    assert.equal(approvalLine(m.approvals![0]), "Allowed on its own · your permission “Command on its computer”");
    const n = reply();
    applyAnswer(n, { messageId: "m1", requestId: "prm_1", generation: 1, choice: "once", by: "device", deviceName: "iPhone", via: "lockscreen", at: 1 });
    assert.equal(approvalLine(n.approvals![0]), null);
  });

  it("« Toujours autoriser exactement cette commande » : une autorisation exacte, pour cet agent", () => {
    const g = commandGrant("lea", "rm -rf /tmp/x", 5, "dev_1");
    assert.deepEqual(g, { scope: "agent", agentId: "lea", type: "agent_command", command: "rm -rf /tmp/x", label: "Command on its computer", createdAt: 5, createdBy: "dev_1" });
    assert.ok(isGrant(g));
    assert.ok(!isGrant({ ...g, type: "app_send" }));
    assert.deepEqual(grantsToSend([1], ["sync"]), [], "seulement à un service qui annonce « trust »");
    assert.deepEqual(grantsToSend([1], ["trust"]), [1]);
  });
});

describe("le journal", () => {
  const entry = (extra: Partial<JournalEntry>): JournalEntry => ({ id: 1, at: Date.UTC(2026, 10, 6, 13, 2), area: "apps", action: "read", summary: "a lu tes e-mails (Gmail « Travail »)", decision: "auto", rule: "level:read", agentId: "lea", agentName: "Léa", ...extra });

  it("une ligne, et ce qui a décidé", () => {
    assert.equal(journalLine(entry({})), "Léa a lu tes e-mails (Gmail « Travail »)");
    assert.equal(journalDecision(entry({})), "on its own, Read without asking");
    assert.equal(journalDecision(entry({ decision: "approved", device: "iPhone de Sophie", rule: "card" })), "with your go-ahead from iPhone de Sophie");
    assert.equal(journalDecision(entry({ rule: "grant:g_1", detail: { ruleLabel: "Créer un brouillon dans Gmail « Perso »" } })), "on its own, your permission “Créer un brouillon dans Gmail « Perso »”");
    assert.equal(journalLine(entry({ area: "settings", action: "level", summary: "Tu as passé Mariage à « Lire sans demander »" })), "Tu as passé Mariage à « Lire sans demander »");
    // Un mail rangé par l'utilisateur lui-même depuis la vue Mail (ticket 29) : pas d'agent devant.
    const own = entry({ action: "write", summary: "Tu as archivé le mail de Jean « Devis » (Gmail « Perso »)", decision: "changed", agentId: undefined, agentName: undefined, device: "MacBook de Julie" });
    assert.equal(journalLine(own), "Tu as archivé le mail de Jean « Devis » (Gmail « Perso »)");
    assert.equal(journalDecision(own), "MacBook de Julie");
    assert.equal(journalLine(entry({ agentId: undefined, agentName: undefined })), "Your agent a lu tes e-mails (Gmail « Travail »)");
  });

  it("par jour : aujourd'hui, hier, puis la date", () => {
    const now = Date.UTC(2026, 10, 6, 15);
    const days = journalDays([entry({ id: 3, at: now - 3600_000 }), entry({ id: 2, at: now - 26 * 3600_000 }), entry({ id: 1, at: now - 5 * 24 * 3600_000 })], now);
    assert.deepEqual(
      days.map((d) => d.day.split(" ")[0]),
      ["Today", "Yesterday", new Date(now - 5 * 24 * 3600_000).toLocaleDateString("en-US", { weekday: "long" }) + ","],
    );
  });

  it("« Yesterday » aussi le lendemain d'un changement d'heure (un jour de 23 ou 25 h)", () => {
    const zone = process.env.TZ;
    process.env.TZ = "Europe/Paris";
    try {
      // Lundi 30 mars 2026 à 0 h 30 : le Sunday, n'a duré que 23 h.
      assert.deepEqual(journalDays([entry({ at: new Date(2026, 2, 29, 15).getTime() })], new Date(2026, 2, 30, 0, 30).getTime()).map((d) => d.day), ["Yesterday"]);
      // Dimanche 25 octobre 2026 à 23 h 30 : ce Sunday, a duré 25 h.
      assert.deepEqual(journalDays([entry({ at: new Date(2026, 9, 24, 15).getTime() })], new Date(2026, 9, 25, 23, 30).getTime()).map((d) => d.day), ["Yesterday"]);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe("la consigne de l'agent", () => {
  it("Orion demande à sa place ; « Me laisser faire » : il agit seul, sauf les paiements et les mots de passe", () => {
    assert.match(trustNotes("read"), /Call the tool directly: don't ask for their approval again in the conversation/);
    assert.equal(trustNotes("ask"), trustNotes("sends"));
    assert.match(trustNotes("full"), /^The user lets you act on your own in their apps, sending included\. Payments and their passwords always need their approval in Orion\.$/);
  });
});
