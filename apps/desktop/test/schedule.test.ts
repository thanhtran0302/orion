/**
 * Les horaires des routines en mots (src/shared/schedule.ts) : jamais d'expression cron à l'écran, et l'aller-retour
 * avec l'éditeur « Quand ». Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { editableText, fromEditable, runsBetween, scheduleText, toEditable, whenText } from "../src/shared/schedule.ts";

const PARIS = "Europe/Paris";
// Jeudi 29 octobre 2026, 10 h à Paris.
const NOW = Date.parse("2026-10-29T10:00:00+01:00");
const cron = (expr: string) => scheduleText({ kind: "cron", expr }, PARIS, NOW);

describe("un horaire en mots", () => {
  it("les horaires que les agents écrivent le plus", () => {
    assert.equal(cron("0 8 * * *"), "Chaque jour à 8 h");
    assert.equal(cron("30 8 * * *"), "Chaque jour à 8 h 30");
    assert.equal(cron("0 8 * * 1"), "Chaque lundi à 8 h");
    assert.equal(cron("0 9 * * 1-5"), "Du lundi au vendredi à 9 h");
    assert.equal(cron("0 10 * * 0,6"), "Le week-end à 10 h");
    assert.equal(cron("0 18 * * 1,3,5"), "Le lundi, mercredi et vendredi à 18 h");
    assert.equal(cron("0 8,14,16,20 * * *"), "Chaque jour à 8 h, 14 h, 16 h et 20 h");
    assert.equal(cron("0 9 1 * *"), "Le 1er de chaque mois à 9 h");
    assert.equal(cron("0 */2 * * *"), "Toutes les 2 heures");
    assert.equal(cron("*/15 * * * *"), "Toutes les 15 min");
  });

  it("ce qui ne se dit pas simplement reste au réglage de l'agent, jamais en expression", () => {
    assert.equal(cron("0 8 1-7 * 1"), "Selon le réglage de ton agent");
    assert.equal(cron("0 8 * 1 *"), "Selon le réglage de ton agent");
    assert.equal(scheduleText(null, PARIS, NOW), "Selon le réglage de ton agent");
  });

  it("les intervalles et les rappels uniques", () => {
    assert.equal(scheduleText({ kind: "interval", minutes: 40 }, PARIS, NOW), "Toutes les 40 min");
    assert.equal(scheduleText({ kind: "interval", minutes: 120 }, PARIS, NOW), "Toutes les 2 heures");
    assert.equal(scheduleText({ kind: "once", at: "2026-10-30T09:00:00+01:00" }, PARIS, NOW), "Demain à 9 h");
  });

  it("quand : aujourd'hui, demain, un jour de la semaine, ou une date", () => {
    assert.equal(whenText(Date.parse("2026-10-29T18:30:00+01:00"), PARIS, NOW), "aujourd'hui à 18 h 30");
    assert.equal(whenText(Date.parse("2026-11-02T08:00:00+01:00"), PARIS, NOW), "lundi à 8 h");
    assert.equal(whenText(Date.parse("2026-11-12T08:00:00+01:00"), PARIS, NOW), "jeudi 12 nov. à 8 h");
  });
});

describe("l'éditeur « Quand »", () => {
  it("aller-retour : chaque jour, certains jours, toutes les…, une fois", () => {
    assert.deepEqual(toEditable({ kind: "cron", expr: "30 8 * * *" }, PARIS), { mode: "daily", time: "08:30" });
    assert.deepEqual(toEditable({ kind: "cron", expr: "0 9 * * 1-5" }, PARIS), { mode: "days", days: [1, 2, 3, 4, 5], time: "09:00" });
    assert.deepEqual(toEditable({ kind: "interval", minutes: 120 }, PARIS), { mode: "interval", every: 2, unit: "hours" });
    assert.deepEqual(toEditable({ kind: "once", at: "2026-11-01T09:00:00+01:00" }, PARIS), { mode: "once", date: "2026-11-01", time: "09:00" });
    assert.deepEqual(fromEditable({ mode: "daily", time: "08:30" }), { kind: "cron", expr: "30 8 * * *" });
    assert.deepEqual(fromEditable({ mode: "days", days: [5, 1], time: "18:00" }), { kind: "cron", expr: "0 18 * * 1,5" });
    assert.deepEqual(fromEditable({ mode: "interval", every: 2, unit: "hours" }), { kind: "interval", minutes: 120 });
    assert.deepEqual(fromEditable({ mode: "once", date: "2026-11-01", time: "09:00" }), { kind: "once", at: "2026-11-01T09:00" });
  });

  it("ce qu'il ne sait pas montrer", () => {
    assert.equal(toEditable({ kind: "cron", expr: "0 8,14 * * *" }, PARIS), null);
    assert.equal(toEditable({ kind: "cron", expr: "0 9 1 * *" }, PARIS), null);
  });

  it("sa phrase, pendant qu'on le règle", () => {
    assert.equal(editableText({ mode: "days", days: [1], time: "08:00" }, PARIS, NOW), "Chaque lundi à 8 h");
    assert.equal(editableText({ mode: "once", date: "2026-11-01", time: "09:30" }, PARIS, NOW), "Le 01/11/2026 à 9 h 30");
  });
});

describe("le calendrier de la semaine", () => {
  it("les passages d'une semaine", () => {
    const monday = Date.parse("2026-11-02T00:00:00+01:00");
    const week = monday + 7 * 86_400_000;
    assert.equal(runsBetween({ kind: "cron", expr: "0 9 * * 1-5" }, PARIS, monday, week, null).length, 5);
    assert.equal(runsBetween({ kind: "interval", minutes: 360 }, PARIS, monday, week, monday + 3_600_000).length, 28);
    assert.equal(runsBetween({ kind: "once", at: "2026-11-04T09:00:00+01:00" }, PARIS, monday, week, null).length, 1);
  });
});
