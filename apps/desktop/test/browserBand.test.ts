/**
 * La bande « Léa utilise Dia » et l'icône de la barre des menus (src/shared/browserBand.ts, ticket #14) : quand elles
 * se montrent, ce qu'elles disent, et quand elles disparaissent d'elles-mêmes. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BAND_MS, bandView, TRAY_MS, type BandInput, type BrowserActivity } from "../src/shared/browserBand.ts";

const NOW = 1_800_000_000_000;
const lea = (ago: number, more: Partial<BrowserActivity> = {}): BrowserActivity => ({ agent: "Léa", conversationId: "c_1", at: NOW - ago, site: "leboncoin.fr", running: true, ...more });
const input = (more: Partial<BandInput> = {}): BandInput => ({ enabled: true, browser: "Dia", userControl: false, waitingAllow: false, ...more });

describe("la bande pendant que l'agent navigue", () => {
  it("se montre dès une commande, avec l'agent, le navigateur et le site", () => {
    const view = bandView(input({ last: lea(2_000) }), NOW);
    assert.equal(view.band, true);
    assert.equal(view.tray, true);
    assert.equal(view.title, "Léa utilise Dia");
    assert.equal(view.site, "leboncoin.fr");
    assert.equal(view.status, "Léa utilise Dia · leboncoin.fr");
    assert.equal(view.held, false);
    assert.equal(view.canTake, true);
    assert.equal(view.canStop, true);
    assert.equal(view.conversationId, "c_1");
    // Elle s'en ira 15 s après la commande.
    assert.equal(view.next, NOW - 2_000 + BAND_MS);
  });

  it("s'en va 15 s après la dernière commande ; l'icône reste", () => {
    const view = bandView(input({ last: lea(BAND_MS + 1) }), NOW);
    assert.equal(view.band, false);
    assert.equal(view.tray, true);
    // La réponse court encore : on peut toujours prendre la main ou l'arrêter, depuis l'icône.
    assert.equal(view.status, "Léa utilise Dia · leboncoin.fr");
    assert.equal(view.canTake, true);
    assert.equal(view.canStop, true);
    assert.equal(view.next, NOW - (BAND_MS + 1) + TRAY_MS);
  });

  it("s'en va dès que la réponse est finie, même juste après une commande", () => {
    const view = bandView(input({ last: lea(1_000, { running: false }) }), NOW);
    assert.equal(view.band, false);
    assert.equal(view.tray, true);
    assert.equal(view.title, "Léa a utilisé Dia");
    assert.equal(view.status, "Léa a utilisé Dia · à l'instant");
    assert.equal(view.canTake, false);
    assert.equal(view.canStop, false);
    // Ouvrir la conversation reste possible.
    assert.equal(view.conversationId, "c_1");
  });

  it("montre le site sans « www. »", () => {
    assert.equal(bandView(input({ last: lea(500, { site: "www.sncf-connect.com" }) }), NOW).site, "sncf-connect.com");
  });

  it("dit « Autorise Orion dans Dia » quand le navigateur attend son clic", () => {
    const view = bandView(input({ waitingAllow: true, last: lea(500) }), NOW);
    assert.equal(view.band, true);
    assert.equal(view.title, "Autorise Orion dans Dia");
  });

  it("parle de « ton navigateur » quand il n'a pas de nom", () => {
    const view = bandView(input({ browser: undefined, last: lea(500, { site: undefined }) }), NOW);
    assert.equal(view.title, "Léa utilise ton navigateur");
    assert.equal(view.site, undefined);
    assert.equal(view.status, "Léa utilise ton navigateur");
  });
});

describe("l'icône de la barre des menus", () => {
  it("reste 10 minutes après la dernière action, avec depuis quand", () => {
    const view = bandView(input({ last: lea(3 * 60_000 + 5_000, { running: false }) }), NOW);
    assert.equal(view.band, false);
    assert.equal(view.tray, true);
    assert.equal(view.status, "Léa a utilisé Dia · il y a 3 min");
    assert.equal(view.next, NOW - (3 * 60_000 + 5_000) + TRAY_MS);
  });

  it("disparaît après 10 minutes, et plus rien n'est à surveiller", () => {
    const view = bandView(input({ last: lea(TRAY_MS, { running: false }) }), NOW);
    assert.equal(view.band, false);
    assert.equal(view.tray, false);
    assert.equal(view.next, undefined);
  });

  it("ne se montre pas sans agent qui ait navigué", () => {
    const view = bandView(input(), NOW);
    assert.equal(view.band, false);
    assert.equal(view.tray, false);
    assert.equal(view.next, undefined);
  });
});

describe("quand l'utilisateur a la main", () => {
  it("la bande reste, « Tu as la main », jusqu'à ce qu'il la rende", () => {
    const view = bandView(input({ userControl: true, last: lea(5 * 60_000) }), NOW);
    assert.equal(view.band, true);
    assert.equal(view.tray, true);
    assert.equal(view.title, "Tu as la main");
    assert.equal(view.site, undefined);
    assert.equal(view.status, "Tu as la main dans Dia");
    assert.equal(view.held, true);
    assert.equal(view.canTake, false);
    // La réponse court encore : on peut l'arrêter.
    assert.equal(view.canStop, true);
    // Rien ne la fait partir d'elle-même.
    assert.equal(view.next, undefined);
  });

  it("même si la réponse est finie, ou qu'aucun agent n'a navigué", () => {
    const ended = bandView(input({ userControl: true, last: lea(20 * 60_000, { running: false }) }), NOW);
    assert.equal(ended.band, true);
    assert.equal(ended.canStop, false);
    const none = bandView(input({ userControl: true }), NOW);
    assert.equal(none.band, true);
    assert.equal(none.title, "Tu as la main");
    assert.equal(none.conversationId, undefined);
  });
});

describe("l'interrupteur coupé", () => {
  it("rien du tout, quoi qu'il se soit passé", () => {
    for (const more of [{ last: lea(1_000) }, { userControl: true, last: lea(1_000) }, { last: lea(60_000, { running: false }) }]) {
      const view = bandView(input({ enabled: false, ...more }), NOW);
      assert.equal(view.band, false);
      assert.equal(view.tray, false);
      assert.equal(view.canStop, false);
      assert.equal(view.canTake, false);
      assert.equal(view.next, undefined);
    }
  });
});
