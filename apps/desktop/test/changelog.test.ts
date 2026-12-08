import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { compareVersions, newSince, parseChangelog, toShow } from "../src/shared/changelog.ts";

const sample = [
  "# Quoi de neuf dans Orion",
  "",
  "Texte d'introduction, ignoré.",
  "",
  "## 0.2.10 · 8 novembre 2026",
  "",
  "Deux nouveautés.",
  "",
  "- **Une** : la première.",
  "- **Deux** : la seconde.",
  "",
  "## 0.2.9 · 7 novembre 2026",
  "",
  "- **Avant** : une seule.",
  "",
  "## 0.2.8",
  "",
  "- **Sans date**.",
].join("\n");

describe("Le journal des nouveautés (CHANGELOG.md)", () => {
  it("lit chaque version, sa date et ses notes, sans l'introduction", () => {
    const releases = parseChangelog(sample);
    assert.deepEqual(
      releases.map((r) => [r.version, r.date]),
      [["0.2.10", "8 novembre 2026"], ["0.2.9", "7 novembre 2026"], ["0.2.8", ""]],
    );
    assert.equal(releases[0].notes, "Deux nouveautés.\n\n- **Une** : la première.\n- **Deux** : la seconde.");
    assert.equal(releases[2].notes, "- **Sans date**.");
  });

  it("compare les versions chiffre par chiffre, pas comme du texte", () => {
    assert.ok(compareVersions("0.2.10", "0.2.9") > 0);
    assert.ok(compareVersions("0.2.9", "0.3.0") < 0);
    assert.equal(compareVersions("0.2.9", "0.2.9"), 0);
  });

  it("montre ce qui est arrivé depuis la dernière version vue, rien si elle est à jour", () => {
    const releases = parseChangelog(sample);
    assert.deepEqual(newSince(releases, "0.2.8").map((r) => r.version), ["0.2.10", "0.2.9"]);
    assert.deepEqual(toShow(releases, "0.2.9", true).map((r) => r.version), ["0.2.10"]);
    assert.deepEqual(toShow(releases, "0.2.10", true), []);
  });

  it("la première fois, seulement la dernière version, et pas sur une première installation", () => {
    const releases = parseChangelog(sample);
    assert.deepEqual(toShow(releases, null, true).map((r) => r.version), ["0.2.10"]);
    assert.deepEqual(toShow(releases, null, false), []);
  });

  it("le vrai journal commence par la version de package.json : chaque version publiée a ses nouveautés", () => {
    const text = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    const releases = parseChangelog(text);
    assert.equal(releases[0]?.version, version, "Ajoute la section « ## <version> · <date> » en tête de CHANGELOG.md");
    assert.ok(releases[0].date, "La section de la dernière version a sa date");
    for (let i = 1; i < releases.length; i++) assert.ok(compareVersions(releases[i - 1].version, releases[i].version) > 0, `Ordre : ${releases[i - 1].version} avant ${releases[i].version}`);
  });
});
