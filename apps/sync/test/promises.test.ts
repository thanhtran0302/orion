/**
 * Les promesses restées sans attente (`src/promises.ts`) : ce que la tâche de nuit lit, et ce que le service garde de
 * sa réponse (une vraie réponse d'agent, une date ou un expéditeur valides, au plus 3, rien en double). « Le suivre »
 * et « Non merci », par le service, sont dans waits.test.ts (il y a la fausse boîte Gmail).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkPromises, promisesPrompt } from "../src/promises.ts";

const now = Date.parse("2026-11-05T03:30:00+01:00");
const reply = (ref: string, extra: Record<string, unknown> = {}) => ({
  ref,
  conversationId: `c-${ref}`,
  messageId: `m-${ref}`,
  agentId: "marceau",
  agentName: "Marceau",
  asked: "Tu peux relancer Mistral ?",
  reply: "Je les relance lundi si rien n'arrive d'ici là.",
  at: now - 6 * 3600_000,
  ...extra,
});

describe("les promesses de la nuit", () => {
  it("la tâche lit la date du jour, les réponses, et ce qui est déjà suivi ou refusé", () => {
    const prompt = promisesPrompt([reply("r1")], ["la réponse de Spiko"], ["relancer Hexa"], "Europe/Paris", now);
    assert.match(prompt, /^Today is Thursday, November 5, 2026 \(2026-11-05\)\./);
    assert.match(prompt, /\[r1\] Marceau, Wednesday, November 4, 2026/);
    assert.match(prompt, /User: Tu peux relancer Mistral \?/);
    assert.match(prompt, /Already followed \(don't suggest it\): la réponse de Spiko\./);
    assert.match(prompt, /declined to follow \(don't suggest it anymore\): relancer Hexa\./);
    assert.ok(!promisesPrompt([reply("r1")], [], [], "Europe/Paris", now).includes("Already followed"));
  });

  it("gardées : une vraie réponse, avec une date à venir ou un expéditeur ; une seule par réponse, au plus 3", () => {
    const replies = [reply("r1"), reply("r2"), reply("r3"), reply("r4"), reply("r5", { agentId: undefined, agentName: "Orion" })];
    const output = JSON.stringify({
      promesses: [
        { repere: "r1", quoi: "relancer Mistral", de: "", quand: "2026-11-09", ensuite: "Relance Mistral par mail." },
        { repere: "[r1]", quoi: "encore Mistral", de: "", quand: "2026-11-10", ensuite: "…" },
        { repere: "r2", quoi: "la réponse de Basikon", de: "@basikon.com", quand: "", ensuite: "Prépare la suite." },
        { repere: "r3", quoi: "sans date", de: "", quand: "", ensuite: "…" },
        { repere: "r4", quoi: "une date passée", de: "", quand: "2026-11-01", ensuite: "…" },
        { repere: "r9", quoi: "une réponse inventée", de: "", quand: "2026-11-09", ensuite: "…" },
      ],
    });
    const kept = checkPromises(`Voilà : ${output}`, replies, "Europe/Paris", now);
    assert.deepEqual(
      kept.map((p) => [p.messageId, p.data.what, p.data.from, p.data.until, p.state]),
      [
        ["m-r1", "relancer Mistral", undefined, "2026-11-09", "proposed"],
        ["m-r2", "la réponse de Basikon", "basikon.com", undefined, "proposed"],
      ],
    );
    assert.equal(kept[0].data.agentId, "marceau");
    assert.equal(kept[0].data.agentName, "Marceau");
  });

  it("une réponse illisible ou vide ne propose rien", () => {
    assert.deepEqual(checkPromises("rien à signaler", [reply("r1")], "Europe/Paris", now), []);
    assert.deepEqual(checkPromises({ promesses: [] }, [reply("r1")], "Europe/Paris", now), []);
    assert.deepEqual(checkPromises('{"promesses": [', [reply("r1")], "Europe/Paris", now), []);
  });
});
