/**
 * La réponse que « Réessayer » peut relancer (src/shared/retry.ts) : la dernière, en échec ou interrompue, quand plus
 * rien ne tourne. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { retryable } from "../src/shared/retry.ts";
import type { ChatMessage } from "../src/shared/types.ts";

let n = 0;
const user = (): ChatMessage => ({ id: `u${++n}`, role: "user", text: "Bonjour", createdAt: n });
const reply = (status: ChatMessage["status"], extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: `r${++n}`, role: "assistant", text: "", createdAt: n, status, ...extra });

describe("Réessayer", () => {
  it("la dernière réponse, en erreur ou arrêtée", () => {
    const failed = reply("error");
    assert.equal(retryable([user(), failed]), failed);
    const stopped = reply("stopped");
    assert.equal(retryable([user(), reply("done"), user(), stopped]), stopped);
  });

  it("pas une réponse aboutie, ni une réponse déjà suivie d'un message", () => {
    assert.equal(retryable([user(), reply("done")]), undefined);
    assert.equal(retryable([user(), reply("error"), user()]), undefined);
    assert.equal(retryable([]), undefined);
  });

  it("une réponse masquée (PASS) ne compte pas", () => {
    const failed = reply("error");
    assert.equal(retryable([user(), failed, reply("passed")]), failed);
  });

  it("un rappel arrivé après ne compte pas", () => {
    const failed = reply("error");
    assert.equal(retryable([user(), failed, reply("done", { reminder: { jobId: "a1", name: "Matin" } })]), failed);
  });

  it("rien tant qu'une réponse ou ses sous-tâches tournent", () => {
    assert.equal(retryable([user(), reply("error"), reply("running")]), undefined);
    const tasks = { id: "deleg_1", sessionId: "s", tasks: [], state: "running" as const, startedAt: 0 };
    assert.equal(retryable([user(), reply("stopped", { delegations: [tasks] })]), undefined);
    const over = reply("stopped", { delegations: [{ ...tasks, state: "done" }] });
    assert.equal(retryable([user(), over]), over);
  });
});
