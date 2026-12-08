/**
 * La bibliothèque d'un agent ou d'un groupe (ticket 48) : le service garde ses épingles (fiches `libraryPin`, `parent`
 * = l'agent ou le groupe), et elles partent avec leur agent ou leur groupe.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { bench, everything, type Bench } from "./bench.ts";

let b: Bench;
before(async () => (b = await bench()));
after(() => b.close());

const push = (changes: unknown[], device = "mac") => b.call<{ applied: boolean[] }>("/changes", { device, changes });
const pin = (id: string, parent: string, at: number, data: Record<string, unknown> | null = { owner: { agentId: parent }, key: "k1", kind: "file", title: "Attestation CAF.pdf", pinnedAt: at }) => ({ kind: "libraryPin", id, parent, data, at });
const latest = async () => new Map((await everything(b)).map((c) => [`${c.kind}:${c.id}`, c]));

describe("les épingles de la bibliothèque", () => {
  it("le service annonce « library » et garde les épingles ; la plus récente l'emporte", async () => {
    const health = await b.call<{ features: string[] }>("/health");
    assert.ok(health.data.features.includes("library"));
    const res = await push([{ kind: "agent", id: "lea", data: { name: "Léa", createdAt: 1 }, at: 1000 }, pin("lp_a", "lea", 1000)]);
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.applied, [true, true]);
    // Désépinglée sur l'iPhone, plus tard : un ancien « épinglé » du Mac ne la remet pas.
    assert.deepEqual((await push([pin("lp_a", "lea", 3000, null)], "iphone")).data.applied, [true]);
    assert.deepEqual((await push([pin("lp_a", "lea", 2000)])).data.applied, [false]);
    assert.equal((await latest()).get("libraryPin:lp_a")?.data, null);
  });

  it("une épingle part avec son agent", async () => {
    await push([pin("lp_b", "lea", 4000), pin("lp_c", "marc", 4000)]);
    assert.equal((await latest()).get("libraryPin:lp_b")?.data?.title, "Attestation CAF.pdf");
    await push([{ kind: "agent", id: "lea", data: null, at: 5000 }]);
    const after = await latest();
    assert.equal(after.get("libraryPin:lp_b")?.data, null);
    assert.equal(after.get("libraryPin:lp_c")?.data?.title, "Attestation CAF.pdf", "pas celles d'un autre agent");
  });

  it("une épingle part avec son groupe", async () => {
    await push([
      { kind: "conversation", id: "g1", data: { kind: "group", agentIds: ["lea", "marc"], sessionId: "s", title: "Famille" }, at: 6000 },
      pin("lp_d", "g1", 6000, { owner: { groupId: "g1" }, key: "k2", kind: "link", title: "caf.fr", pinnedAt: 6000 }),
    ]);
    await push([{ kind: "conversation", id: "g1", data: null, at: 7000 }]);
    assert.equal((await latest()).get("libraryPin:lp_d")?.data, null);
  });
});
