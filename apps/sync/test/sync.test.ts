/** La synchro : ce que les appareils envoient et reçoivent (`/changes`, `/events`), la clé, les conflits, les suppressions. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { bench, everything, until, type Bench } from "./bench.ts";

let b: Bench;
before(async () => (b = await bench()));
after(() => b.close());

const id = () => randomUUID();
const push = (changes: unknown[], device = "mac") => b.call<{ applied: boolean[]; rev: number }>("/changes", { device, changes });
const find = async (kind: string, key: string) => (await everything(b)).filter((c) => c.kind === kind && c.id === key).at(-1);

describe("la clé", () => {
  it("/health répond sans clé et annonce les groupes", async () => {
    const res = await b.call("/health", undefined, null);
    assert.equal(res.status, 200);
    assert.equal(res.data.service, "orion-sync");
    assert.ok(res.data.features.includes("groups"));
    assert.ok(!res.data.features.includes("screen"), "pas d'écran sans hermes serve");
    assert.ok(!res.data.features.includes("push"), "pas de notifications sans clé APNs");
    assert.ok(res.data.features.includes("watch"));
  });

  it("refuse une requête sans clé, ou avec une clé que Hermes refuse", async () => {
    assert.equal((await b.call("/changes?since=0", undefined, null)).status, 401);
    assert.equal((await b.call("/changes?since=0", undefined, "mauvaise-cle")).status, 401);
  });

  it("répond 404 sous /orion/ hors de /orion/v1, et à une route de Hermes dont les apps ne se servent pas, après la clé", async () => {
    assert.equal((await b.request("GET", "/orion/autre")).status, 404);
    assert.equal((await b.request("GET", "/mcp/autre")).status, 404);
    assert.equal((await b.request("GET", "/autre", undefined, null)).data.error.code, "missing_key");
    assert.deepEqual(await b.request("GET", "/autre").then((r) => [r.status, r.data]), [404, { error: { code: "not_found", message: "Introuvable." } }]);
  });
});

describe("envoyer et recevoir", () => {
  it("garde ce qu'un appareil envoie, avec des révisions croissantes", async () => {
    const conversation = id();
    const start = (await b.call<{ latest: number }>("/changes?since=0")).data.latest;
    const res = await push([
      { kind: "agent", id: id(), data: { name: "Léa", createdAt: 1 }, at: 10 },
      { kind: "conversation", id: conversation, data: { kind: "direct", agentIds: [], sessionId: "s" }, at: 10 },
      { kind: "message", id: id(), parent: conversation, data: { role: "user", text: "Bonjour", createdAt: 1 }, at: 10 },
    ]);
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.applied, [true, true, true]);
    const since = await b.call<{ changes: { rev: number; device: string; kind: string }[]; latest: number }>(`/changes?since=${start}`);
    const mine = since.data.changes.filter((c) => c.rev > start);
    assert.deepEqual(
      mine.map((c) => c.kind),
      ["agent", "conversation", "message"],
    );
    assert.ok(mine.every((c, i) => i === 0 || c.rev > mine[i - 1].rev));
    assert.ok(mine.every((c) => c.device === "mac"));
    assert.equal(since.data.latest, res.data.rev);
  });

  it("la modification la plus récente gagne (à égalité, la dernière reçue)", async () => {
    const key = id();
    await push([{ kind: "agent", id: key, data: { name: "v2", createdAt: 1 }, at: 200 }]);
    const older = await push([{ kind: "agent", id: key, data: { name: "v1", createdAt: 1 }, at: 100 }], "iphone");
    assert.deepEqual(older.data.applied, [false]);
    assert.equal((await find("agent", key))?.data.name, "v2");
    const same = await push([{ kind: "agent", id: key, data: { name: "v2 bis", createdAt: 1 }, at: 200 }], "iphone");
    assert.deepEqual(same.data.applied, [true]);
    const stored = await find("agent", key);
    assert.equal(stored?.data.name, "v2 bis");
    assert.equal(stored?.device, "iphone");
  });

  it("une conversation supprimée emporte ses messages", async () => {
    const conversation = id();
    const [m1, m2] = [id(), id()];
    await push([
      { kind: "conversation", id: conversation, data: { kind: "direct", agentIds: [], sessionId: "s" }, at: 10 },
      { kind: "message", id: m1, parent: conversation, data: { role: "user", text: "a", createdAt: 1 }, at: 10 },
      { kind: "message", id: m2, parent: conversation, data: { role: "user", text: "b", createdAt: 2 }, at: 10 },
    ]);
    await push([{ kind: "conversation", id: conversation, data: null, at: 20 }]);
    assert.equal((await find("conversation", conversation))?.data, null);
    assert.equal((await find("message", m1))?.data, null);
    assert.equal((await find("message", m2))?.data, null);
  });

  it("retire le caractère nul, que Postgres refuse", async () => {
    const key = id();
    const res = await push([{ kind: "agent", id: key, data: { name: "Lé\u0000a", createdAt: 1 }, at: 10 }]);
    assert.equal(res.status, 200);
    assert.equal((await find("agent", key))?.data.name, "Léa");
  });

  it("une moitié d'emoji seule (un texte coupé au milieu) devient « � », que Postgres accepte", async () => {
    const key = id();
    const res = await push([{ kind: "agent", id: key, data: { name: "Léa 😀".slice(0, 5), createdAt: 1 }, at: 10 }]);
    assert.equal(res.status, 200);
    assert.equal((await find("agent", key))?.data.name, "Léa \ufffd");
  });

  it("refuse un envoi mal formé", async () => {
    const bad = [
      { device: "", changes: [] },
      { device: "mac", changes: "non" },
      { device: "mac", changes: [{ kind: "inconnu", id: "x", data: {}, at: 1 }] },
      { device: "mac", changes: [{ kind: "agent", id: "x", data: [], at: 1 }] },
      { device: "mac", changes: [{ kind: "agent", id: "x", data: {} }] },
      { device: "mac", changes: [{ kind: "agent", id: "", data: {}, at: 1 }] },
    ];
    for (const body of bad) assert.equal((await b.call("/changes", body)).status, 400, JSON.stringify(body));
    const res = await fetch(`${b.url}/changes`, { method: "POST", headers: { Authorization: "Bearer cle-de-test" }, body: "{pas du json" });
    assert.equal(res.status, 400);
  });

  it("rend les changements par pages de 500", async () => {
    const start = (await b.call<{ latest: number }>("/changes?since=0")).data.latest;
    const changes = Array.from({ length: 620 }, (_, i) => ({ kind: "agentMemory", id: id(), data: { memory: [`${i}`], user: [] }, at: 10 }));
    await push(changes.slice(0, 400));
    await push(changes.slice(400));
    const first = await b.call<{ changes: { rev: number }[]; more: boolean }>(`/changes?since=${start}`);
    assert.equal(first.data.changes.length, 500);
    assert.equal(first.data.more, true);
    const second = await b.call<{ changes: unknown[]; more: boolean }>(`/changes?since=${first.data.changes.at(-1)!.rev}`);
    assert.equal(second.data.changes.length, 120);
    assert.equal(second.data.more, false);
  });
});

describe("le flux des changements", () => {
  it("annonce la révision courante, puis chaque nouvelle", async () => {
    const abort = new AbortController();
    const res = await fetch(`${b.url}/events`, { headers: { Authorization: "Bearer cle-de-test" }, signal: abort.signal });
    assert.equal(res.headers.get("content-type"), "text/event-stream");
    const revs: number[] = [];
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        for (const m of decoder.decode(chunk).matchAll(/data: (\{.*\})/g)) revs.push((JSON.parse(m[1]) as { rev: number }).rev);
      }
    })().catch(() => {});
    await until(() => revs.length === 1);
    const { data } = await push([{ kind: "profile", id: "me", data: { name: "Thanh" }, at: Date.now() }]);
    await until(() => revs.includes(data.rev));
    abort.abort();
  });
});

describe("Hermes injoignable", () => {
  it("une clé jamais vue ne peut pas être vérifiée : 503", async () => {
    await b.hermes.close();
    assert.equal((await b.call("/changes?since=0", undefined, "cle-jamais-vue")).status, 503);
  });
});
