/**
 * Les réponses données par le service depuis l'écran verrouillé (src/shared/answers.ts, enregistrement `answer`) :
 * la carte se règle, une seule fois, avec l'appareil d'où vient la réponse. Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { answeredFrom, applyAnswer, isServiceAnswer } from "../src/shared/answers.ts";
import type { ChatMessage, ServiceAnswer } from "../src/shared/types.ts";

const reply = (extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: "m1",
  role: "assistant",
  text: "",
  createdAt: 1,
  status: "running",
  approvals: [{ id: "a1", requestId: "prm_1", generation: 2, detail: "rm -rf /tmp/x", state: "pending" }],
  questions: [{ id: "q1", requestId: "clr_1", generation: 2, question: "Quel jour ?", choices: ["Samedi (Recommended)", "Dimanche"], state: "pending" }],
  ...extra,
});
const answer = (extra: Partial<ServiceAnswer> = {}): ServiceAnswer => ({
  messageId: "m1",
  requestId: "prm_1",
  generation: 2,
  choice: "once",
  by: "device",
  device: "dev_1",
  deviceName: "iPhone de Julien",
  via: "lockscreen",
  at: 1,
  ...extra,
});

describe("une réponse donnée depuis l'écran verrouillé", () => {
  it("règle le feu vert, avec l'appareil, une seule fois", () => {
    const m = reply();
    assert.equal(applyAnswer(m, answer()), true);
    assert.deepEqual(m.approvals![0], { id: "a1", requestId: "prm_1", generation: 2, detail: "rm -rf /tmp/x", state: "answered", answer: "once", via: "lockscreen", deviceName: "iPhone de Julien" });
    assert.equal(applyAnswer(m, answer({ choice: "deny" })), false);
    assert.equal(m.approvals![0].answer, "once");
    assert.equal(answeredFrom(m.approvals![0]), " from the iPhone");
  });

  it("règle aussi un feu vert vu puis disparu (settled) ou en échec, mais pas une autre génération", () => {
    const settled = reply({ approvals: [{ id: "a1", requestId: "prm_1", generation: 2, detail: "x", state: "settled" }] });
    assert.equal(applyAnswer(settled, answer({ choice: "deny" })), true);
    assert.equal(settled.approvals![0].answer, "deny");
    const failed = reply({ approvals: [{ id: "a1", requestId: "prm_1", generation: 2, detail: "x", state: "failed", error: "Réseau" }] });
    assert.equal(applyAnswer(failed, answer()), true);
    assert.equal(failed.approvals![0].error, undefined);
    assert.equal(applyAnswer(reply(), answer({ generation: 3 })), false);
  });

  it("une question : le libellé sans « (Recommended) »", () => {
    const m = reply();
    assert.equal(applyAnswer(m, answer({ requestId: "clr_1", choice: "Samedi (Recommended)", deviceName: "iPad de Julien" })), true);
    assert.equal(m.questions![0].state, "answered");
    assert.equal(m.questions![0].answer, "Samedi");
    assert.equal(answeredFrom(m.questions![0]), " from the iPad");
  });

  it("rien pour une réponse menée par le service, un autre message, un choix inconnu", () => {
    assert.equal(applyAnswer(reply({ onServer: true }), answer()), false);
    assert.equal(applyAnswer(reply({ id: "m2" }), answer()), false);
    assert.equal(applyAnswer(reply(), answer({ choice: "toujours" })), false);
    assert.equal(answeredFrom({}), "");
  });

  it("la forme d'un enregistrement answer", () => {
    assert.equal(isServiceAnswer(answer()), true);
    assert.equal(isServiceAnswer({ messageId: "m1", requestId: "prm_1" }), false);
    assert.equal(isServiceAnswer(null), false);
    assert.equal(isServiceAnswer({ ...answer(), generation: "2" }), false);
  });
});
