/**
 * Les agents qu'Orion connaît (src/main/rosterText.ts) : la liste de l'app passe avant sa mémoire, qui garde les agents
 * supprimés. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CURRENT_ONLY, rosterLine } from "../src/main/rosterText.ts";

describe("les agents de l'utilisateur", () => {
  it("la liste à jour, qui passe avant sa mémoire", () => {
    const line = rosterLine([{ name: "Gabrielle", role: "Assistant couple" }, { name: "Ravi", role: "" }]);
    assert.match(line, /^Agents existants : Gabrielle \(Assistant couple\) ; Ravi \(sans rôle\)\./);
    assert.match(line, /elle passe avant ta mémoire et les anciennes conversations/);
    assert.match(line, /Ne le propose plus, ni seul ni dans un groupe/);
    assert.match(line, /retire seulement ce qui parle de lui avec ton outil memory/);
  });

  it("sans autre agent : ceux dont sa mémoire parle ont été supprimés", () => {
    const line = rosterLine([]);
    assert.match(line, /pas encore d'autre agent que toi/);
    assert.match(line, /a été supprimé : ne le propose plus/);
  });

  it("aucun tiret long ni moyen", () => {
    for (const line of [rosterLine([]), rosterLine([{ name: "Ada", role: "Recherche" }]), CURRENT_ONLY]) assert.doesNotMatch(line, /[—–]|--/);
  });
});
