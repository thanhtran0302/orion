import { test } from "node:test";
import assert from "node:assert/strict";
import { brainNightLine, brainNotesLive, brainNotesOf, brainNotesUndone, fold, mailLink, matches, pendingOf } from "../src/shared/brain.ts";
import type { BrainEntry, BrainPage } from "../src/shared/types.ts";

const entry = (id: string, extra: Partial<BrainEntry>): BrainEntry => ({
  id,
  kind: "fact",
  text: "",
  source: { kind: "conversation", label: "dans une conversation avec Orion" },
  by: { kind: "agent", name: "Orion" },
  createdAt: 1,
  ...extra,
});

const claire: BrainPage = {
  id: "brp_0123456789",
  type: "person",
  title: "Claire Martin",
  aliases: ["claire@pixel.fr"],
  summary: "Dirige l'agence Pixel.",
  entries: [
    entry("bre_0000000001", { kind: "promise", text: "Le devis pour la cuisine", date: "2026-11-07" }),
    entry("bre_0000000002", { kind: "owed", text: "Le contrat signé", date: "2026-11-03" }),
    entry("bre_0000000003", { kind: "promise", text: "Rappeler pour le planning" }),
    entry("bre_0000000004", { kind: "promise", text: "Déjà tenu", date: "2026-11-01", done: 5 }),
    entry("bre_0000000005", { kind: "fact", text: "Aime le jazz manouche", struckAt: 6, struckBy: "user" }),
    entry("bre_0000000006", { kind: "fact", text: "Cherche une graphiste à Écully" }),
  ],
  createdAt: 1,
  updatedAt: 2,
};

test("la recherche de la page Cerveau : tous les mots, sans accents ni majuscules, jamais dans une ligne oubliée", () => {
  assert.equal(fold("Élodie ÉCULLY"), "elodie ecully");
  assert.ok(matches(claire, "claire"));
  assert.ok(matches(claire, "PIXEL agence"));
  assert.ok(matches(claire, "ecully"));
  assert.ok(matches(claire, "claire@pixel"));
  assert.ok(matches(claire, "  "), "rien cherché : tout");
  assert.ok(!matches(claire, "jazz"), "une ligne oubliée ne se cherche plus");
  assert.ok(!matches(claire, "claire dubois"));
});

test("En attente : les promesses ni tenues ni barrées, la plus proche d'abord, sans échéance à la fin", () => {
  assert.deepEqual(
    pendingOf(claire).map((e) => e.text),
    ["Le contrat signé", "Le devis pour la cuisine", "Rappeler pour le planning"],
  );
});

test("sous une réponse : ce qu'elle a noté, page par page, sans les lignes corrigées ensuite", () => {
  const by = (messageId: string) => ({ kind: "agent" as const, name: "Orion", messageId });
  const pixel: BrainPage = {
    ...claire,
    id: "brp_pixel00000",
    type: "company",
    title: "Agence Pixel",
    entries: [entry("bre_p1", { text: "Installée à Lyon", by: by("m-1"), createdAt: 30 })],
  };
  const page: BrainPage = {
    ...claire,
    entries: [
      entry("bre_a", { text: "Dirige l'agence Pixel", by: by("m-1"), createdAt: 10 }),
      entry("bre_b", { kind: "promise", text: "Le devis", by: by("m-1"), createdAt: 20 }),
      entry("bre_c", { text: "Cherche un graphiste pour l'été", by: by("m-1"), createdAt: 25, struckAt: 40, replacedBy: "bre_d" }),
      entry("bre_d", { text: "Cherche un graphiste pour septembre", by: by("m-2"), createdAt: 40, replaces: "bre_c" }),
      entry("bre_e", { text: "Oubliée à la main", by: by("m-1"), createdAt: 26, struckAt: 50, struckBy: "user" }),
    ],
  };
  const groups = brainNotesOf([pixel, page], "m-1");
  assert.deepEqual(
    groups.map((g) => [g.title, g.entries.map((e) => e.id)]),
    [
      ["Claire Martin", ["bre_a", "bre_b", "bre_e"]],
      ["Agence Pixel", ["bre_p1"]],
    ],
  );
  assert.deepEqual(brainNotesLive(groups[0]).map((e) => e.id), ["bre_a", "bre_b"]);
  assert.deepEqual(brainNotesUndone(groups[0]).map((e) => e.id), ["bre_e"]);
  assert.deepEqual(brainNotesOf([pixel, page], "m-3"), [], "rien noté : pas de ligne");
});

test("le brief du matin : « Cerveau : 3 pages mises à jour cette nuit », seulement les pages qui existent encore, avec leur nom d'aujourd'hui", () => {
  const night = { pages: [{ id: "brp_0123456789", title: "Claire" }, { id: "brp_gone", title: "Supprimée" }] };
  assert.deepEqual(brainNightLine(night, [claire]), { text: "Cerveau : 1 page mise à jour cette nuit", names: "Claire Martin", ids: ["brp_0123456789"] });
  assert.deepEqual(brainNightLine(night, []), { text: "Cerveau : 2 pages mises à jour cette nuit", names: "Claire, Supprimée", ids: ["brp_0123456789", "brp_gone"] }, "la liste pas encore lue : les noms du brief");
  const many = { pages: ["A", "B", "C", "D", "E"].map((t, i) => ({ id: `brp_${i}`, title: t })) };
  assert.equal(brainNightLine(many, [])?.names, "A, B, C et 2 autres");
  assert.equal(brainNightLine(undefined, [claire]), null);
  assert.equal(brainNightLine({ pages: [{ id: "brp_gone", title: "Supprimée" }] }, [claire]), null, "toutes supprimées : plus de ligne");
});

test("le lien d'un mail lu la nuit : vers Gmail seulement", () => {
  assert.equal(mailLink("https://mail.google.com/mail/?authuser=moi%40exemple.fr#all/t1"), "https://mail.google.com/mail/?authuser=moi%40exemple.fr#all/t1");
  assert.equal(mailLink("m1"), undefined);
  assert.equal(mailLink("https://pirate.example/mail.google.com/"), undefined);
  assert.equal(mailLink(undefined), undefined);
});
