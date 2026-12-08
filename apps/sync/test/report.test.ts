/**
 * Le rapport du serveur (report.ts) : envoyé à une fausse orionspace.ai (/api/servers/report), avec la clé de ce
 * serveur, sans rien du contenu des conversations.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { bench, type Bench } from "./bench.ts";

const SERVER_KEY = `ors_${"r".repeat(43)}`;
const SECRET = "Le code de la porte est 4521";

type Report = Record<string, any>;

let b: Bench;
let dir: string;
const reports: { authorization: string | undefined; body: Report; raw: string }[] = [];
let close: () => Promise<void>;

before(async () => {
  const gateway = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    if (req.method === "POST" && req.url === "/api/servers/report") reports.push({ authorization: req.headers.authorization, body: JSON.parse(raw), raw });
    res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  close = () => new Promise<void>((resolve) => gateway.close(() => resolve()));
  dir = await mkdtemp(join(tmpdir(), "orion-rapport-"));
  const backup = join(dir, "last.json");
  await writeFile(backup, JSON.stringify({ at: 1793491200000, bytes: 31457280 }));
  b = await bench({
    ACCOUNT_ISSUER: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`,
    ACCOUNT_SERVER_KEY: SERVER_KEY,
    REPORT_DELAY_MS: "200",
    REPORT_INTERVAL_MS: "300",
    BACKUP_STATUS_FILE: backup,
  });
});
after(async () => {
  await b.close();
  await close();
  await rm(dir, { recursive: true, force: true });
});

async function reportWhere(test: (r: Report) => boolean): Promise<Report> {
  for (let i = 0; i < 50; i++) {
    const found = reports.find((r) => test(r.body));
    if (found) return found.body;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`aucun rapport attendu parmi ${reports.length}`);
}

describe("le rapport du serveur", () => {
  it("part vers orionspace.ai avec la clé du serveur : la machine, la base, les compteurs, sans le contenu", async () => {
    const now = Date.now();
    const pushed = await b.call("/changes", {
      device: "mac",
      changes: [
        { kind: "agent", id: "a1", data: { name: "Orion" }, at: now },
        { kind: "conversation", id: "c1", data: { title: "Porte" }, at: now },
        { kind: "message", id: "m1", parent: "c1", data: { role: "user", text: SECRET, createdAt: now }, at: now },
        { kind: "message", id: "m2", parent: "c1", data: { role: "assistant", text: "Noté.", createdAt: now }, at: now },
      ],
    });
    assert.equal(pushed.status, 200);

    const report = await reportWhere((r) => r.records?.messages === 2);
    const sent = reports.find((r) => r.body === report)!;
    assert.equal(sent.authorization, `Bearer ${SERVER_KEY}`);
    assert.ok(!sent.raw.includes(SECRET), "le texte d'un message ne part jamais");
    assert.ok(!sent.raw.includes("Porte"), "ni le titre d'une conversation");

    assert.equal(report.version, (await b.call<{ version: string }>("/health", undefined, null)).data.version);
    assert.ok(report.features.includes("apps"));
    assert.deepEqual(report.records, { agents: 1, conversations: 1, messages: 2, memories: 0 });
    assert.deepEqual(report.activity, [{ day: new Date(now).toISOString().slice(0, 10), messages: 2 }]);
    assert.ok(report.database.bytes > 0);
    assert.ok(report.host.cpus > 0);
    assert.ok(report.host.memory.total > 0 && report.host.memory.available > 0);
    assert.ok(report.host.disk.total > report.host.disk.free);
    assert.equal(report.host.load.length, 3);
    assert.equal(typeof report.host.os, "string");
    assert.deepEqual(report.hermes, { ok: true, latencyMs: report.hermes.latencyMs, version: "faux" });
    assert.deepEqual(report.backup, { at: 1793491200000, bytes: 31457280 });
    assert.ok(Array.isArray(report.devices));
  });
});
