/**
 * Les missions (`src/shared/missions.ts`) : les blocs ```orion-mission``` que l'app lit dans une réponse, leurs lignes
 * dans « En cours », et le fil qui attend ta réponse.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatMessage, Conversation, Mission } from "../src/shared/types.ts";
import { groupMissionsDue, missionBlock, missionBlocks, missionRows, waitingMission } from "../src/shared/missions.ts";

const fence = (body: unknown) => "```orion-mission\n" + (typeof body === "string" ? body : JSON.stringify(body)) + "\n```";

describe("les blocs de mission", () => {
  it("lus dans l'ordre, avec « fini quand » et la raison", () => {
    const text = `Je demande à Marc.\n\n${fence({ to: "Marc", mission: "Compare les devis.", done_when: "un tableau", why: "le budget" })}\n\n${fence({ to: "@Nina", mission: "Trouve un camion." })}`;
    assert.deepEqual(missionBlocks(text), [
      { to: "Marc", mission: "Compare les devis.", doneWhen: "un tableau", why: "le budget" },
      { to: "@Nina", mission: "Trouve un camion." },
    ]);
  });

  it("un bloc en cours d'écriture, ou sans destinataire ni mission, ne compte pas", () => {
    assert.deepEqual(missionBlocks("```orion-mission\n{\"to\": \"Marc\""), []);
    assert.equal(missionBlock('{"to": "Marc"}'), null);
    assert.equal(missionBlock('{"mission": "Compare."}'), null);
    assert.equal(missionBlock("pas du JSON"), null);
  });

  it("une mission trop longue est coupée", () => {
    assert.equal(missionBlock(JSON.stringify({ to: "Marc", mission: "x".repeat(5000) }))!.mission.length, 4000);
  });
});

const NOW = 1_800_000_000_000;

function conversation(id: string, messages: ChatMessage[], extra: Partial<Conversation> = {}): Conversation {
  return { id, kind: "direct", title: `Conversation ${id}`, agentIds: ["lea"], sessionId: `orion-${id}`, createdAt: NOW, updatedAt: NOW, messages, ...extra };
}

function mission(id: string, state: Mission["state"], extra: Partial<Mission> = {}): Mission {
  return { id: `r1:${id}`, from: "lea", to: "marc", brief: `Mission ${id}`, threadId: `fil-${id}`, state, startedAt: NOW - 60_000, ...extra };
}

const thread = (id: string, messages: ChatMessage[]) =>
  conversation(`fil-${id}`, messages, { agentIds: ["marc"], mission: { id: `r1:${id}`, from: "lea", parentConversationId: "depart", parentMessageId: "r1" } });

describe("les missions dans « En cours »", () => {
  const running: ChatMessage = { id: "w", role: "assistant", agentId: "marc", text: "", createdAt: NOW, status: "running", interim: "Je compare les assurances…" };
  const asking: ChatMessage = { id: "w2", role: "assistant", agentId: "marc", text: "", createdAt: NOW, status: "running", approvals: [{ id: "a", detail: "rm", state: "pending" }] };
  const reply: ChatMessage = {
    id: "r1",
    role: "assistant",
    agentId: "lea",
    text: "Je demande à Marc.",
    createdAt: NOW - 60_000,
    status: "done",
    missions: [
      mission("a", "running"),
      mission("b", "needs_input", { question: "Quel budget ?", askedAt: NOW }),
      mission("c", "running"),
      mission("d", "done", { endedAt: NOW - 3600_000 }),
      mission("e", "done", { endedAt: NOW - 30 * 3600_000 }),
      mission("f", "refused", { refusal: "Non." }),
    ],
  };
  const all = [conversation("depart", [reply]), thread("a", [running]), thread("b", []), thread("c", [asking]), thread("d", [])];
  const { rows, threads } = missionRows(all, NOW - 24 * 3600_000);

  it("une ligne par mission en cours ou finie depuis moins d'un jour, qui ouvre son fil", () => {
    assert.deepEqual(
      rows.map((r) => [r.conversationId, r.kind, r.agentId, r.messageId]),
      [
        ["fil-a", "mission", "marc", "r1"],
        ["fil-b", "mission", "marc", "r1"],
        ["fil-c", "mission", "marc", "r1"],
        ["fil-d", "mission", "marc", "r1"],
      ],
    );
  });

  it("ce que fait son fil : ce que l'agent annonce, ta réponse ou ton feu vert attendus", () => {
    assert.equal(rows[0].doing, "Je compare les assurances…");
    assert.equal(rows[0].waiting, undefined);
    assert.equal(rows[1].waiting, "answer");
    assert.equal(rows[2].waiting, "approval");
    assert.equal(rows[3].waiting, undefined);
  });

  it("le travail des fils en cours n'est pas compté une deuxième fois", () => {
    assert.deepEqual([...threads].sort(), ["fil-a", "fil-b", "fil-c"]);
  });

  it("une réponse de groupe : ses missions partent d'ici si elles sont récentes et pas encore confiées", () => {
    const group = { kind: "group" as const, agentIds: ["lea", "nina"] };
    const block = "Je demande à Marc.\n\n```orion-mission\n" + JSON.stringify({ to: "Marc", mission: "Compare." }) + "\n```";
    const finished: ChatMessage = { id: "g1", role: "assistant", agentId: "lea", text: block, createdAt: NOW - 60_000, durationMs: 30_000, status: "done", onServer: true };
    assert.equal(groupMissionsDue(group, finished, NOW), true);
    assert.equal(groupMissionsDue(group, { ...finished, missions: [mission("a", "running")] }, NOW), false, "déjà confiées");
    assert.equal(groupMissionsDue(group, { ...finished, createdAt: NOW - 2 * 3600_000 }, NOW), false, "un vieil historique");
    assert.equal(groupMissionsDue(group, { ...finished, agentId: "marc" }, NOW), false, "un invité");
    assert.equal(groupMissionsDue(group, { ...finished, status: "running" }, NOW), false);
    assert.equal(groupMissionsDue(group, { ...finished, text: "Rien à confier." }, NOW), false);
    assert.equal(groupMissionsDue({ kind: "direct", agentIds: ["lea"] }, finished, NOW), false, "une conversation directe passe par l'appareil qui a mené la réponse");
  });

  it("le fil qui attend ta réponse : ce que tu y écris lui répond", () => {
    const find = (id: string) => all.find((c) => c.id === id);
    assert.equal(waitingMission(thread("b", []), find)?.mission.question, "Quel budget ?");
    assert.equal(waitingMission(thread("a", []), find), undefined);
    assert.equal(waitingMission(conversation("x", []), find), undefined);
  });
});
