/**
 * Des dates à l'heure de l'appareil (src/main/localDates.ts) : le nom du journal exporté, et depuis quand un message
 * peut lancer une routine « Quand un message arrive ». À l'heure de Paris. Lancer avec `pnpm test`.
 */
process.env.TZ = "Europe/Paris";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { journalFileName, localDay, messageWindowStart } from "../src/main/localDates.ts";

const at = (iso: string) => new Date(iso).getTime();
const H = 3_600_000;

describe("le nom du journal exporté", () => {
  it("les jours choisis, à l'heure de l'appareil, pas ceux de l'UTC", () => {
    // Comme la fenêtre « Exporter » : minuit du premier jour, minuit qui suit le dernier.
    const from = new Date(2026, 9, 13).getTime();
    const to = new Date(2026, 10, 12).getTime() + 24 * H;
    assert.equal(journalFileName(from, to), "Journal d'Orion 2026-10-13 au 2026-11-12.csv");
    // Minuit à Paris est encore la veille en UTC.
    assert.equal(localDay(at("2026-10-13T00:00:00+02:00")), "2026-10-13");
    // Un dernier jour au changement d'heure (25 heures) reste ce jour-là.
    assert.equal(journalFileName(from, new Date(2026, 9, 25).getTime() + 24 * H), "Journal d'Orion 2026-10-13 au 2026-10-25.csv");
  });
});

describe("depuis quand un message lance une routine", () => {
  const now = at("2026-11-12T14:00:00+01:00");
  const CATCH_UP = 12 * H;

  it("rattrapé 12 heures, jamais d'avant la création de la routine (à une minute près)", () => {
    assert.equal(messageWindowStart(null, now, CATCH_UP), now - CATCH_UP);
    assert.equal(messageWindowStart(at("2026-10-01T09:00:00+02:00"), now, CATCH_UP), now - CATCH_UP);
    // Créée à 10 h sur l'iPhone, le Mac fermé : le message de 3 h ne la lance pas, celui de 11 h oui.
    const created = at("2026-11-12T10:00:00+01:00");
    const start = messageWindowStart(created, now, CATCH_UP);
    assert.equal(start, created - 60_000);
    assert.ok(at("2026-11-12T03:00:00+01:00") < start);
    assert.ok(at("2026-11-12T11:00:00+01:00") >= start);
  });
});
