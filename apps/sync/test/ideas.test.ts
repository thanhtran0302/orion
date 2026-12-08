/**
 * Le rêve de nuit (`src/ideas.ts`) : ce que la tâche reçoit, et les idées gardées seulement quand elles tiennent
 * (des preuves sur deux jours, un horaire valable, rien en double). Le parcours avec le service (la nuit, « Oui »,
 * « Non merci ») est dans routines.test.ts, qui a le faux tableau de bord de Hermes.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkIdeas, dreamPrompt } from "../src/ideas.ts";

const DAY = 86_400_000;
const monday = Date.parse("2026-10-26T08:05:00+01:00");
const line = (ref: string, at: number, text: string, conversationId = "c1") => ({ ref, id: `id-${ref}`, conversationId, at, agentId: "orion", agentName: "Orion", text });
const lines = [
  line("m1", monday, "Fais-moi le point sur mes factures"),
  line("m2", monday + 60_000, "Et celles d'EDF ?"),
  line("m3", monday + 7 * DAY, "Le point sur mes factures stp", "c2"),
];
const idea = (extra: Record<string, unknown> = {}) => ({ nom: "Point des factures", consigne: "Fais le point sur les factures à payer.", horaire: "0 8 * * 1", reperes: ["m1", "m3"], raison: "Tu me demandes chaque lundi le point sur tes factures.", ...extra });
const check = (ideas: unknown[], routines: { name: string; expr?: string; conversationId?: string }[] = [], declined: string[] = []) =>
  checkIdeas(JSON.stringify({ idees: ideas }), lines, routines, declined, "Europe/Paris", monday + 8 * DAY);

describe("le rêve de nuit", () => {
  it("la tâche reçoit les demandes avec leur repère, les routines et les idées refusées, au tutoiement choisi", () => {
    const tu = dreamPrompt(lines, ["Point du lundi"], ["Météo"], "Europe/Paris", true);
    assert.match(tu, /^\[m1\] Mon, 10\/26, 08:05\sAM · Orion: Fais-moi le point sur mes factures$/m);
    assert.match(tu, /Their current routines \(don't suggest them again\): Point du lundi\./);
    assert.match(tu, /Ideas they declined \(don't suggest them anymore\): Météo\./);
    assert.match(tu, /addressing them as “you”/);
    assert.match(dreamPrompt(lines, [], [], "Europe/Paris", false), /addressing them as “you”/);
  });

  it("une idée appuyée sur deux jours est gardée, dans la conversation la plus récente", () => {
    const [kept] = check([idea()]);
    assert.equal(kept.name, "Point des factures");
    assert.deepEqual(kept.schedule, { kind: "cron", expr: "0 8 * * 1" });
    assert.equal(kept.conversationId, "c2");
    assert.equal(kept.agentId, "orion");
    assert.deepEqual(kept.seen, { messages: 2, days: 2 });
  });

  it("écartée sans preuve : un seul message, un seul jour, ou des repères inventés", () => {
    assert.equal(check([idea({ reperes: ["m1"] })]).length, 0);
    assert.equal(check([idea({ reperes: ["m1", "m2"] })]).length, 0, "le même jour");
    assert.equal(check([idea({ reperes: ["m1", "m42"] })]).length, 0);
  });

  it("écartée quand elle double une routine ou une idée refusée, ou que l'horaire ne tient pas", () => {
    assert.equal(check([idea()], [{ name: "Point des Factures" }]).length, 0, "même nom, aux accents et majuscules près");
    assert.equal(check([idea()], [{ name: "Autre", expr: "0 8 * * 1", conversationId: "c2" }]).length, 0, "même horaire, même conversation");
    assert.equal(check([idea()], [], ["point des factures"]).length, 0);
    assert.equal(check([idea({ horaire: "tous les lundis" })]).length, 0);
  });

  it("au plus 3 idées, sans doublon entre elles ; une réponse illisible n'en donne aucune", () => {
    const many = ["A", "B", "C", "D"].map((n) => idea({ nom: `Idée ${n}`, horaire: `0 ${8 + n.charCodeAt(0) - 65} * * 1` }));
    assert.equal(check(many).length, 3);
    assert.equal(check([idea(), idea({ horaire: "0 9 * * 1" })]).length, 1);
    assert.deepEqual(checkIdeas("Je ne sais pas.", lines, [], [], "Europe/Paris", monday), []);
  });
});
