/**
 * Le carnet d'erreurs (`src/lessons.ts`) : ce que la tâche de nuit reçoit, les leçons gardées seulement quand elles
 * tiennent, et « Retenir » / « Oublier » depuis les apps, avec le carnet plein. La nuit avec le service (« Oui » à une
 * leçon proposée) est dans routines.test.ts, avec le rêve des idées ; skill_read et les leçons d'un savoir-faire, dans
 * skills.test.ts.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { checkLessons, keyOf, lessonsPrompt, MAX_KEPT, shortReply } from "../src/lessons.ts";
import { bench, type Bench } from "./bench.ts";

const now = Date.parse("2026-11-05T09:00:00+01:00");
const exchange = (ref: string, agentId = "orion", text = "Non, je facture en HT !") => ({
  ref,
  conversationId: `c-${ref}`,
  agentId,
  agentName: agentId === "orion" ? "Orion" : "Léa",
  reply: "Le devis fait 1 200 € TTC.",
  text,
  at: now,
});
const exchanges = [exchange("e1"), exchange("e2", "lea", "Merci, parfait")];
const lesson = (extra: Record<string, unknown> = {}) => ({ repere: "e1", erreur: "J'ai donné le prix TTC.", pourquoi: "Tu factures en HT.", lecon: "Pour un devis, je donne d'abord le HT.", ...extra });
const check = (list: unknown[], taken: { agentId: string; key: string }[] = []) => checkLessons(JSON.stringify({ lecons: list }), exchanges, taken, now);

describe("le carnet d'erreurs, la nuit", () => {
  it("la tâche reçoit chaque échange (la réponse, puis l'utilisateur), les leçons déjà là et refusées, au tutoiement choisi", () => {
    const tu = lessonsPrompt(exchanges, ["Je vérifie la date."], ["Je réponds en anglais."], true);
    assert.match(tu, /^\[e1\] Orion\nReply: Le devis fait 1 200 € TTC\.\nUser: Non, je facture en HT !$/m);
    assert.match(tu, /Lessons already in the notebooks \(don't suggest them again\): Je vérifie la date\./);
    assert.match(tu, /Declined lessons \(don't suggest them anymore\): Je réponds en anglais\./);
    assert.match(tu, /addressing them as “you”/);
    assert.match(lessonsPrompt(exchanges, [], [], false), /addressing them as “you”/);
  });

  it("une réponse d'agent relue courte : ses blocs remplacés, le début et la fin quand elle est longue", () => {
    assert.equal(shortReply('Voici.\n\n```orion-cards\n{"x": 1}\n```\nFin.'), "Voici. [block] Fin.");
    const long = shortReply(`${"a".repeat(500)} milieu ${"z".repeat(300)}`);
    assert.ok(long.length < 600);
    assert.match(long, /^a+ … z+$/);
  });

  it("une leçon appuyée sur un vrai échange est proposée à l'agent de cet échange", () => {
    const [kept] = check([lesson()]);
    assert.equal(kept.agentId, "orion");
    assert.equal(kept.conversationId, "c-e1");
    assert.equal(kept.state, "proposed");
    assert.equal(kept.source, "night");
    assert.equal(kept.rule, "Pour un devis, je donne d'abord le HT.");
    assert.equal(kept.skill, null);
  });

  it("écartée : un repère inventé, un champ vide, la même leçon déjà gardée ou refusée, deux leçons pour un échange", () => {
    assert.equal(check([lesson({ repere: "e42" })]).length, 0);
    assert.equal(check([lesson({ lecon: " " })]).length, 0);
    assert.equal(check([lesson()], [{ agentId: "orion", key: keyOf("pour un DEVIS, je donne d’abord le HT") }]).length, 0, "aux accents, majuscules et ponctuation près");
    assert.equal(check([lesson()], [{ agentId: "lea", key: keyOf("Pour un devis, je donne d'abord le HT.") }]).length, 1, "le carnet d'un autre agent");
    assert.equal(check([lesson(), lesson({ lecon: "Autre chose." })]).length, 1);
  });

  it("au plus 3 leçons ; une réponse illisible n'en donne aucune", () => {
    const many = ["e1", "e2", "e1", "e2"].map((repere, i) => lesson({ repere, lecon: `Leçon ${i}` }));
    assert.equal(check(many).length, 2, "une par échange");
    assert.deepEqual(checkLessons("Rien à signaler.", exchanges, [], now), []);
  });
});

describe("le carnet d'erreurs, depuis les apps", () => {
  let b: Bench;
  before(async () => {
    b = await bench();
  });
  after(async () => {
    await b.close();
  });

  const lessons = async () => {
    const { data } = await b.call<{ changes: { kind: string; id: string; data: any }[] }>("/changes?since=0");
    const last = new Map<string, any>();
    for (const c of data.changes.filter((c) => c.kind === "lesson")) last.set(c.id, c.data);
    return [...last].filter(([, d]) => d).map(([id, d]) => ({ id, ...d }));
  };
  const input = { agentId: "orion", mistake: "J'ai donné le prix TTC.", why: "Tu factures en HT.", rule: "Pour un devis, je donne d'abord le HT.", conversationId: "c1" };

  it("le service l'annonce", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("lessons"));
  });

  it("« Retenir » écrit la leçon dans le carnet ; la même, retenue deux fois, ne s'écrit qu'une fois", async () => {
    const r = await b.call<{ lesson: any }>("/lessons", { ...input, skill: "inconnu" });
    assert.equal(r.status, 201);
    assert.equal(r.data.lesson.state, "kept");
    assert.equal(r.data.lesson.source, "conversation");
    assert.equal(r.data.lesson.skill, null, "un savoir-faire qui n'est pas dans la bibliothèque");
    const again = await b.call<{ lesson: any }>("/lessons", { ...input, rule: "pour un devis, je donne d’abord le HT" });
    assert.equal(again.data.lesson.id, r.data.lesson.id);
    assert.equal((await lessons()).length, 1);
    assert.equal((await b.call("/lessons", { ...input, rule: "" })).status, 400);
    assert.equal((await b.call("/lessons", { ...input, agentId: "" })).status, 400);
  });

  it("« Oublier » la retire, pour tous les appareils", async () => {
    const [kept] = await lessons();
    assert.equal((await b.request("DELETE", `/orion/v1/lessons/${kept.id}`)).status, 204);
    assert.equal((await lessons()).length, 0);
    assert.equal((await b.request("DELETE", `/orion/v1/lessons/${kept.id}`)).status, 404);
    assert.equal((await b.call(`/lessons/${kept.id}/keep`, {})).status, 404);
  });

  it(`le carnet d'un agent tient ${MAX_KEPT} leçons ; celui d'un autre agent n'est pas touché`, async () => {
    for (let i = 0; i < MAX_KEPT; i++) assert.equal((await b.call("/lessons", { ...input, agentId: "lea", rule: `Leçon numéro ${i}` })).status, 201);
    const full = await b.call<{ error: { message: string } }>("/lessons", { ...input, agentId: "lea", rule: "Une de trop" });
    assert.equal(full.status, 409);
    assert.match(full.data.error.message, /Its notebook is full \(20 lessons\): forget a lesson first, in its profile, Memory tab\./);
    assert.equal((await b.call("/lessons", input)).status, 201);
  });
});
