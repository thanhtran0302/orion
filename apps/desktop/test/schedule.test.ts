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
    assert.equal(cron("0 8 * * *"), "Every day at 8 AM");
    assert.equal(cron("30 8 * * *"), "Every day at 8:30 AM");
    assert.equal(cron("0 8 * * 1"), "Every Monday at 8 AM");
    assert.equal(cron("0 9 * * 1-5"), "Monday to Friday at 9 AM");
    assert.equal(cron("0 10 * * 0,6"), "On weekends at 10 AM");
    assert.equal(cron("0 18 * * 1,3,5"), "On Monday, Wednesday and Friday at 6 PM");
    assert.equal(cron("0 8,14,16,20 * * *"), "Every day at 8 AM, 2 PM, 4 PM and 8 PM");
    assert.equal(cron("0 9 1 * *"), "On the 1st of every month at 9 AM");
    assert.equal(cron("0 */2 * * *"), "Every 2 hours");
    assert.equal(cron("*/15 * * * *"), "Every 15 min");
  });

  it("ce qui ne se dit pas simplement reste au réglage de l'agent, jamais en expression", () => {
    assert.equal(cron("0 8 1-7 * 1"), "As set by your agent");
    assert.equal(cron("0 8 * 1 *"), "As set by your agent");
    assert.equal(scheduleText(null, PARIS, NOW), "As set by your agent");
  });

  it("les intervalles et les rappels uniques", () => {
    assert.equal(scheduleText({ kind: "interval", minutes: 40 }, PARIS, NOW), "Every 40 min");
    assert.equal(scheduleText({ kind: "interval", minutes: 120 }, PARIS, NOW), "Every 2 hours");
    assert.equal(scheduleText({ kind: "once", at: "2026-10-30T09:00:00+01:00" }, PARIS, NOW), "Tomorrow at 9 AM");
  });

  it("quand : aujourd'hui, demain, un jour de la semaine, ou une date", () => {
    assert.equal(whenText(Date.parse("2026-10-29T18:30:00+01:00"), PARIS, NOW), "today at 6:30 PM");
    assert.equal(whenText(Date.parse("2026-11-02T08:00:00+01:00"), PARIS, NOW), "Monday at 8 AM");
    assert.equal(whenText(Date.parse("2026-11-12T08:00:00+01:00"), PARIS, NOW), "Thursday, Nov 12 at 8 AM");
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
    assert.equal(editableText({ mode: "days", days: [1], time: "08:00" }, PARIS, NOW), "Every Monday at 8 AM");
    assert.equal(editableText({ mode: "once", date: "2026-11-01", time: "09:30" }, PARIS, NOW), "On 11/01/2026 at 9:30 AM");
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
