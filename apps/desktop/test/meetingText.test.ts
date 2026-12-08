/**
 * Le rappel d'un rendez-vous sur le Mac (src/main/meetingText.ts) : il prévient quand le rappel apparaît dans la fiche
 * du brief, une seule fois, et seulement à temps. Lancer avec `pnpm test`.
 */
process.env.TZ = "Europe/Paris";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Brief, BriefMeeting } from "../src/shared/types.ts";
import { meetingAlert, newlyReminded } from "../src/main/meetingText.ts";

const at = (time: string) => new Date(`2026-11-07T${time}:00+01:00`).getTime();
const MIN = 60_000;

const meeting = (over: Partial<BriefMeeting> = {}): BriefMeeting => ({ id: "ev:moi:abc", start: at("10:00"), end: at("10:30"), allDay: false, title: "Appel avec Martin Dupont", ...over });
const brief = (meetings: BriefMeeting[]): Brief => ({
  day: "2026-11-07",
  zone: "Europe/Paris",
  updatedAt: 0,
  checkedAt: null,
  worth: true,
  summary: "",
  needsYou: [],
  meetings,
  mail: [],
  routines: [],
  sources: { gmail: 1, calendar: 1 },
});

describe("le rappel qui arrive avec la fiche", () => {
  it("seulement celui qui vient d'apparaître : une fiche relue ou une app relancée ne prévient pas deux fois", () => {
    const reminded = meeting({ remindedAt: at("09:50") });
    assert.deepEqual(newlyReminded(undefined, brief([reminded])), [reminded], "la première fiche du jour");
    assert.deepEqual(newlyReminded(brief([meeting()]), brief([reminded, meeting({ id: "ev:moi:x" })])), [reminded]);
    assert.deepEqual(newlyReminded(brief([reminded]), brief([{ ...reminded, prep: ["Avec Léa et Paul."] }])), [], "déjà vu");
    const moved = meeting({ start: at("11:00"), end: at("11:30"), remindedAt: at("10:50") });
    assert.deepEqual(newlyReminded(brief([reminded]), brief([moved])), [moved], "déplacé : un nouveau rappel");
  });

  it("le texte : les minutes qui restent, l'heure, le lieu ou la visio", () => {
    assert.deepEqual(meetingAlert(meeting({ remindedAt: at("09:50"), join: "https://meet.google.com/abc", people: "Martin Dupont" }), at("09:50")), {
      title: "Dans 10\u00a0min : Appel avec Martin Dupont",
      body: "10\u00a0h – 10\u00a0h\u00a030 · en visio",
    });
    assert.equal(meetingAlert(meeting({ remindedAt: at("09:50"), where: "12 rue des Lilas" }), at("09:56"))?.title, "Dans 4\u00a0min : Appel avec Martin Dupont");
    assert.equal(meetingAlert(meeting({ remindedAt: at("09:50"), where: "12 rue des Lilas" }), at("09:56"))?.body, "10\u00a0h – 10\u00a0h\u00a030 · 12 rue des Lilas");
  });

  it("trop tard, rien : le rendez-vous a commencé, ou le rappel date (un Mac sorti de veille)", () => {
    assert.equal(meetingAlert(meeting({ remindedAt: at("09:50") }), at("10:00")), null);
    assert.equal(meetingAlert(meeting({ start: at("10:30"), end: at("11:00"), remindedAt: at("09:50") }), at("09:50") + 11 * MIN), null);
    assert.equal(meetingAlert(meeting(), at("09:55")), null, "pas de rappel parti");
    assert.equal(meetingAlert(meeting({ allDay: true, remindedAt: at("09:50") }), at("09:55")), null);
  });
});
