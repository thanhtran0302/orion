/** La vraie semaine de Google Agenda dans la vue Agenda (`src/shared/agendaWeek.ts`, ticket 30). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { agendaWeekOf, clashOf, realOnly, weekRange, type WeekEvent } from "../src/shared/agendaWeek.ts";

const ev = (start: string, end: string | undefined, title: string, extra: Partial<WeekEvent> = {}): WeekEvent => ({ start, ...(end ? { end } : {}), title, allDay: false, account: "Perso", ...extra });

describe("la vue Agenda : la vraie semaine", () => {
  it("relue : des heures comme l'agent les écrit, rien d'autre", () => {
    const week = agendaWeekOf({
      events: [
        { start: "2026-11-10T09:00", end: "2026-11-10T09:30", title: "Dentiste", where: "12 rue des Lilas", account: "Perso", allDay: false, notes: "code 1234" },
        { start: "2026-11-12", title: "Congés", account: "Perso" },
        { start: "demain", title: "illisible" },
        { start: "2026-11-11T14:00", end: "plus tard", title: "" },
      ],
      calendars: 2,
      trouble: ["Travail", 3],
    });
    assert.deepEqual(week, {
      events: [
        { start: "2026-11-10T09:00", end: "2026-11-10T09:30", title: "Dentiste", where: "12 rue des Lilas", allDay: false, account: "Perso" },
        { start: "2026-11-12", title: "Congés", allDay: true, account: "Perso" },
        { start: "2026-11-11T14:00", title: "Sans titre", allDay: false, account: "" },
      ],
      calendars: 2,
      trouble: ["Travail"],
    });
    assert.deepEqual(agendaWeekOf(null), { events: [], calendars: 0, trouble: [] });
  });

  it("les jours lus : du premier au dernier, 14 au plus", () => {
    assert.deepEqual(weekRange(["2026-11-12", "2026-11-10", "2026-11-11"]), { from: "2026-11-10", to: "2026-11-12" });
    assert.equal(weekRange([]), null);
    const many = Array.from({ length: 20 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
    assert.deepEqual(weekRange(many), { from: "2026-11-01", to: "2026-11-14" });
  });

  it("un rendez-vous déjà dans le bloc de l'agent n'apparaît pas deux fois", () => {
    const real = [ev("2026-11-10T09:00", "2026-11-10T09:30", "Dentiste"), ev("2026-11-10T14:00", "2026-11-10T15:00", "Point équipe"), ev("2026-11-11T08:00", "2026-11-11T09:00", "Sport")];
    const agent = [
      { start: "2026-11-10T09:00", title: "dentiste" },
      { start: "2026-11-10T14:00", end: "2026-11-10T15:00", title: "Réunion hebdo" },
    ];
    assert.deepEqual(realOnly(agent, real).map((e) => e.title), ["Sport"]);
  });

  it("un créneau proposé qui tombe sur un rendez-vous déjà pris ; une journée entière ne gêne pas", () => {
    const real = [ev("2026-11-10T09:00", "2026-11-10T10:00", "Dentiste"), ev("2026-11-10", undefined, "Congés", { allDay: true }), ev("2026-11-11T14:00", undefined, "Appel")];
    assert.equal(clashOf({ start: "2026-11-10T09:30", end: "2026-11-10T10:30" }, real)?.title, "Dentiste");
    assert.equal(clashOf({ start: "2026-11-10T10:00", end: "2026-11-10T11:00" }, real), undefined, "juste après");
    assert.equal(clashOf({ start: "2026-11-10T08:30" }, real)?.title, "Dentiste", "sans fin : une heure");
    assert.equal(clashOf({ start: "2026-11-11T14:30", end: "2026-11-11T15:00" }, real)?.title, "Appel");
    assert.equal(clashOf({ start: "2026-11-12T09:30" }, real), undefined, "un autre jour");
    assert.equal(clashOf({ start: "2026-11-10", allDay: true }, real), undefined);
  });
});
