/**
 * Ce que l'app lit dans la session Hermes d'un agent sur ses sous-tâches en arrière-plan (src/main/delegationText.ts) :
 * leur lancement (résultat de delegate_task), puis leur retour, aux formats qu'écrit Hermes 0.22. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { completionIn, launchedIn, merge } from "../src/main/delegationText.ts";
import type { Delegation } from "../src/shared/types.ts";

const T0 = 1_792_786_894; // secondes, comme Hermes

const dispatch = {
  role: "tool",
  tool_name: "delegate_task",
  timestamp: T0,
  content: JSON.stringify({ status: "dispatched", mode: "background", count: 2, delegation_id: "deleg_f842f9e3", goals: ["Recherche BTP. Objectif : prix.", "Recherche santé"] }),
};

const batch = (status: string, extra = "") => ({
  role: "user",
  timestamp: T0 + 93,
  display_kind: "async_delegation_complete",
  content: [
    "[ASYNC DELEGATION BATCH COMPLETE — deleg_f842f9e3]",
    "A background fan-out unit you dispatched earlier — 2 subagent(s) — has finished; its consolidated results are below.",
    "",
    "Dispatched: 2026-10-23 20:21:34 (1m32s ago)",
    "Role: leaf   Model: glm-5.3   Total duration: 92.62s",
    "",
    `--- ✓ TASK 1/2: Recherche BTP. Objectif : prix (oct. 2026).  (status=completed, api_calls=6, 74.35s) ---`,
    "## FAITS",
    "",
    `--- ✗ TASK 2/2: Recherche santé  (status=${status}, api_calls=8, 91.77s) ---`,
    extra,
  ].join("\n"),
});

describe("le lancement", () => {
  it("lit les sous-tâches lancées en arrière-plan depuis le début de la réponse", () => {
    const found = launchedIn([{ role: "user", content: "Va chercher", timestamp: T0 - 5 }, dispatch], (T0 - 10) * 1000);
    assert.deepEqual(found, [
      {
        id: "deleg_f842f9e3",
        startedAt: T0 * 1000,
        tasks: [
          { goal: "Recherche BTP. Objectif : prix.", status: "running" },
          { goal: "Recherche santé", status: "running" },
        ],
      },
    ]);
  });

  it("ignore celles d'avant, et delegate_task lancé sans arrière-plan", () => {
    assert.deepEqual(launchedIn([dispatch], (T0 + 1) * 1000), []);
    const sync = { ...dispatch, content: JSON.stringify({ results: [{ status: "completed", summary: "ok" }] }) };
    assert.deepEqual(launchedIn([sync], 0), []);
  });
});

describe("le retour", () => {
  it("rien tant que Hermes n'a rien rangé dans la session", () => {
    assert.equal(completionIn([dispatch], "deleg_f842f9e3", ["a", "b"]), undefined);
  });

  it("un lot terminé : chaque tâche, son état et sa durée", () => {
    const back = completionIn([dispatch, batch("failed")], "deleg_f842f9e3", ["Recherche BTP.", "Recherche santé"])!;
    assert.equal(back.final, true);
    assert.equal(back.at, (T0 + 93) * 1000);
    assert.deepEqual(Object.fromEntries(back.tasks), { 0: { status: "done", durationS: 74.35 }, 1: { status: "error", durationS: 91.77 } });
  });

  it("des tâches arrêtées", () => {
    const back = completionIn([batch("interrupted")], "deleg_f842f9e3", ["a", "b"])!;
    assert.equal(back.tasks.get(1)?.status, "stopped");
  });

  it("une tâche en échec pendant que les autres tournent : pas encore fini", () => {
    const early = { role: "user", timestamp: T0 + 20, content: "[ASYNC DELEGATION TASK FAILED — deleg_f842f9e3, task 2/2]\nOne subagent failed.\nStatus: failed   Duration: 12s" };
    const back = completionIn([early], "deleg_f842f9e3", ["a", "b"])!;
    assert.equal(back.final, false);
    assert.deepEqual(back.tasks.get(1), { status: "error" });
  });

  it("une tâche seule, retrouvée par son but", () => {
    const single = {
      role: "user",
      timestamp: T0 + 40,
      content: "[ASYNC DELEGATION COMPLETE — deleg_x]\nA background subagent you dispatched earlier has finished.\nOriginal goal: Recherche santé\nStatus: completed   API calls: 3   Duration: 40.5s\n--- RESULT ---\nOK",
    };
    const back = completionIn([single], "deleg_x", ["Recherche BTP", "Recherche santé"])!;
    assert.equal(back.final, false, "l'autre tâche n'est pas revenue");
    assert.deepEqual(back.tasks.get(1), { status: "done", durationS: 40.5 });
  });

  it("un lot en échec complet (sans tâches) : toutes sans succès", () => {
    const failed = { role: "user", timestamp: T0 + 5, content: "[ASYNC DELEGATION BATCH COMPLETE — deleg_y]\nRole: leaf\n--- ERROR ---\nThe batch did not complete successfully: boom" };
    const back = completionIn([failed], "deleg_y", ["a", "b"])!;
    assert.equal(back.final, true);
    assert.deepEqual([...back.tasks.values()].map((t) => t.status), ["error", "error"]);
  });

  it("le retour d'autres sous-tâches ne compte pas", () => {
    assert.equal(completionIn([batch("completed")], "deleg_autre", ["a", "b"]), undefined);
  });

  it("reporte le retour sur les tâches", () => {
    const d: Delegation = { id: "deleg_f842f9e3", sessionId: "s", state: "running", startedAt: 0, tasks: [{ goal: "a", status: "running" }, { goal: "b", status: "running" }] };
    const back = completionIn([batch("completed")], d.id, ["a", "b"])!;
    assert.equal(merge(d, back), true);
    assert.deepEqual(d.tasks, [
      { goal: "a", status: "done", durationS: 74.35 },
      { goal: "b", status: "done", durationS: 91.77 },
    ]);
    assert.equal(merge(d, back), false, "rien de neuf");
  });
});
