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
    assert.match(line, /^Existing agents: Gabrielle \(Assistant couple\); Ravi \(no role\)\./);
    assert.match(line, /it takes precedence over your memory and old conversations/);
    assert.match(line, /Don't suggest it anymore, alone or in a group/);
    assert.match(line, /remove only what's about them with your memory tool/);
  });

  it("sans autre agent : ceux dont sa mémoire parle ont été supprimés", () => {
    const line = rosterLine([]);
    assert.match(line, /doesn't have any agent other than you yet/);
    assert.match(line, /was deleted: don't suggest it anymore/);
  });

  it("aucun tiret long ni moyen", () => {
    for (const line of [rosterLine([]), rosterLine([{ name: "Ada", role: "Recherche" }]), CURRENT_ONLY]) assert.doesNotMatch(line, /[—–]|--/);
  });
});
