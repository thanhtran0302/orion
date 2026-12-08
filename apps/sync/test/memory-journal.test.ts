/**
 * L'historique de la mémoire de Hermes (`src/memoryJournal.ts`, ticket #19) : la différence de fin de run, ce qu'on
 * défait quand la tâche est arrêtée, le garde-fou, ce que l'utilisateur a retiré, « Annuler ». La mémoire est lue par un
 * faux tableau de bord (comme memory.test.ts) et écrite par l'outil memory du faux Hermes, qui change ses fichiers.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { bench, everything, KEY, until, type Bench } from "./bench.ts";
import { identity, looksSecret, planRun, type Lists } from "../src/memoryJournal.ts";

const SERVE_TOKEN = "jeton-du-tableau-de-bord";
const HOME = "/home/agent/.hermes";
const USER = `${HOME}/memories/USER.md`;
const MEMORY = `${HOME}/memories/MEMORY.md`;
const files = new Map<string, string>();
let serve: Server;
let b: Bench;

const entries = (path: string) => (files.get(path) ?? "").split("\n§\n").filter(Boolean);
const setEntries = (path: string, list: string[]) => files.set(path, list.join("\n§\n"));

before(async () => {
  serve = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.headers.authorization !== `Bearer ${SERVE_TOKEN}`) return void res.writeHead(401).end();
    if (url.pathname === "/api/profiles") {
      return void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ profiles: [{ name: "default", path: HOME, is_default: true }] }));
    }
    if (url.pathname !== "/api/fs/download") return void res.writeHead(404).end();
    const content = files.get(url.searchParams.get("path") ?? "");
    if (content === undefined) return void res.writeHead(404).end('{"detail":"Not found"}');
    res.writeHead(200, { "Content-Type": "text/markdown" }).end(content);
  });
  await new Promise<void>((resolve) => serve.listen(0, "127.0.0.1", resolve));
  b = await bench({
    HERMES_SERVE_URL: `http://127.0.0.1:${(serve.address() as AddressInfo).port}`,
    HERMES_SERVE_TOKEN: SERVE_TOKEN,
    WATCH_POLL_MS: "200",
    WATCH_GRACE_MS: "100",
    // Le service écrit la mémoire par une tâche de l'agent : il lui faut la clé de Hermes, comme sur un serveur à comptes.
    HERMES_API_KEY: KEY,
  });
  // L'outil memory du faux Hermes : il change les fichiers du faux tableau de bord.
  b.hermes.memoryTool = (call) => {
    const path = call.target === "user" ? USER : MEMORY;
    const list = entries(path);
    if (call.action === "add" && call.content) {
      setEntries(path, [...list, call.content]);
      return true;
    }
    const i = list.findIndex((t) => t.includes(call.old_text ?? "\u0000"));
    if (i < 0) return false;
    setEntries(path, list.filter((_, k) => k !== i));
    return true;
  };
});
after(async () => {
  await b.close();
  await new Promise((resolve) => serve.close(resolve));
});
beforeEach(() => {
  files.clear();
  setEntries(USER, ["Tu habites à Lyon"]);
  setEntries(MEMORY, ["Toujours comparer avec le car"]);
});

/** Ce que fait une app : lancer le run de l'agent sur Hermes (4 s), puis demander au service de le suivre. */
async function watchedRun(agentId = "lea") {
  const conversationId = randomUUID();
  const messageId = randomUUID();
  const res = await fetch(`${b.hermes.url}/v1/runs`, {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ input: "L'utilisateur : patience, trouve-moi un train\n\nÀ toi, Léa :", session_id: `orion-${conversationId}` }),
  });
  const { run_id: runId } = (await res.json()) as { run_id: string };
  const reply = { role: "assistant", agentId, text: "", createdAt: Date.now(), status: "running", runId, tools: [] };
  await b.call("/changes", {
    device: "mac",
    changes: [
      { kind: "conversation", id: conversationId, data: { kind: "direct", agentIds: [agentId], sessionId: `orion-${conversationId}`, title: "Billets Lyon" }, at: Date.now() },
      { kind: "message", id: messageId, parent: conversationId, data: reply, at: Date.now() },
    ],
  });
  assert.equal((await b.call("/runs/watch", { conversationId, messageId, runId, agentName: "Léa", agentId })).status, 202);
  // La photo du départ est prise : l'agent peut écrire.
  await new Promise((r) => setTimeout(r, 400));
  return { conversationId, messageId, runId };
}

async function noteOf(messageId: string): Promise<any> {
  let found: any;
  await until(async () => !!(found = (await everything(b)).filter((c) => c.kind === "memoryNote" && c.id === messageId).at(-1)), 15_000);
  return found;
}

const view = async () => (await b.call<{ memory: string; user: string; entries: any[]; journal: any[] }>("/memory?journal=1")).data;

describe("ce qu'un run a changé (planRun)", () => {
  const lists = (user: string[], memory: string[] = []): Lists => ({ user, memory });

  it("un ajout, un retrait, une mise à jour (même place dans le fichier)", () => {
    const plan = planRun(lists(["A vit à Lyon", "B aime le jazz", "C a un vélo"]), lists(["A vit à Nantes", "C a un vélo", "D a un chat"]), "completed", false, new Set());
    assert.deepEqual(
      plan.rows.map((r) => [r.action, r.text, r.before]),
      [
        ["added", "D a un chat", undefined],
        ["updated", "A vit à Nantes", "A vit à Lyon"],
        ["struck", "B aime le jazz", undefined],
      ],
    );
    assert.deepEqual(plan.ops, []);
    assert.deepEqual(
      plan.notes.map((n) => n.action),
      ["added", "updated", "struck"],
    );
  });

  it("garde-fou : 10 oublis sur 12, seuls 2 restent oubliés, les autres sont remis", () => {
    const before = Array.from({ length: 12 }, (_, i) => `Souvenir ${i}`);
    const plan = planRun(lists(before), lists(before.slice(10)), "completed", false, new Set());
    assert.equal(plan.rows.filter((r) => r.action === "struck").length, 2);
    assert.equal(plan.ops.filter((o) => o.action === "add").length, 8);
    assert.equal(plan.notes.filter((n) => n.action === "refused" && n.reason === "many").length, 8);
  });

  it("arrêté : ses ajouts sont défaits, ses retraits restent ; avec un autre run en même temps, tout reste", () => {
    const before = lists(["A vit à Lyon", "B aime le jazz"]);
    const after = lists(["B aime le jazz", "C a un vélo"]);
    const stopped = planRun(before, after, "stopped", false, new Set());
    assert.deepEqual(stopped.ops, [{ action: "remove", target: "user", text: "C a un vélo" }]);
    assert.deepEqual(
      stopped.rows.map((r) => r.action),
      ["reverted", "struck"],
    );
    assert.deepEqual(stopped.notes, [{ action: "stopped", text: "" }]);
    const both = planRun(before, after, "failed", true, new Set());
    assert.deepEqual(both.ops, []);
    assert.deepEqual(both.notes, [{ action: "stopped", text: "", reason: "kept" }]);
  });

  it("ce que l'utilisateur a retiré, ou un secret, est retiré aussitôt", () => {
    const denied = new Set([`user:${identity("Tu es végétarien.")}`]);
    const plan = planRun(lists([]), lists(["tu es vegetarien", "Mot de passe de la box : Kx8pa55word", "Tu aimes le jazz"]), "completed", false, denied);
    assert.deepEqual(
      plan.ops.map((o) => o.text),
      ["tu es vegetarien", "Mot de passe de la box : Kx8pa55word"],
    );
    assert.deepEqual(
      plan.notes.map((n) => [n.action, n.reason]),
      [
        ["denied", undefined],
        ["refused", "secret"],
        ["added", undefined],
      ],
    );
    assert.ok(looksSecret("Ta carte : 4111 1111 1111 1111"));
    assert.ok(!looksSecret("Tu as 2 enfants, nés en 2019 et 2021"));
  });
});

describe("l'historique de la mémoire de Hermes", () => {
  it("le service l'annonce", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("memory-journal"));
  });

  it("une réponse allée au bout : la ligne « Retenu », l'historique, et « Ajouté par Léa » dans la fiche d'Orion", async () => {
    const { messageId, conversationId } = await watchedRun();
    setEntries(USER, [...entries(USER), "Tu préfères les trains avant 9 h"]);
    const note = await noteOf(messageId);
    assert.equal(note.parent, conversationId);
    assert.deepEqual(
      note.data.items.map((i: any) => [i.action, i.text]),
      [["added", "Tu préfères les trains avant 9 h"]],
    );
    const memory = await view();
    const entry = memory.entries.find((e) => e.text === "Tu préfères les trains avant 9 h");
    assert.equal(entry.by.kind, "agent");
    assert.equal(entry.by.agentId, "lea");
    assert.equal(memory.entries.find((e) => e.text === "Tu habites à Lyon").by.legacy, true);
    const row = memory.journal.at(-1);
    assert.equal(row.id, note.data.items[0].journalId);
    assert.equal(row.action, "added");
    assert.equal(row.by.conversationId, conversationId);
    assert.equal((await b.call("/memory/journal?limit=5")).data.rows[0].id, row.id);
  });

  it("une réponse arrêtée : ce qu'elle a ajouté est retiré, et la ligne le dit", async () => {
    const { messageId, runId } = await watchedRun();
    setEntries(USER, [...entries(USER), "Tu pars à Lisbonne en mai"]);
    await fetch(`${b.hermes.url}/v1/runs/${runId}/stop`, { method: "POST", headers: { Authorization: `Bearer ${KEY}` } });
    const note = await noteOf(messageId);
    assert.deepEqual(note.data.items, [{ action: "stopped", text: "" }]);
    assert.deepEqual(entries(USER), ["Tu habites à Lyon"]);
    assert.equal((await view()).journal.at(-1).action, "reverted");
  });

  it("« Retirer » un souvenir : un agent ne le remet pas, et la consigne le saura", async () => {
    setEntries(USER, ["Tu habites à Lyon", "Tu es végétarien"]);
    const removed = await b.call("/memory/remove", { target: "user", text: "Tu es végétarien", deny: true });
    assert.equal(removed.status, 200);
    assert.deepEqual(entries(USER), ["Tu habites à Lyon"]);
    assert.deepEqual(
      (await b.call("/memory/denied")).data.items.map((i: any) => i.text),
      ["Tu es végétarien"],
    );
    const { messageId } = await watchedRun();
    setEntries(USER, [...entries(USER), "Tu es végétarien."]);
    const note = await noteOf(messageId);
    assert.deepEqual(
      note.data.items.map((i: any) => i.action),
      ["denied"],
    );
    await until(() => !entries(USER).includes("Tu es végétarien."));
    // L'ajouter soi-même le permet de nouveau.
    assert.equal((await b.call("/memory/add", { target: "user", text: "Tu es végétarien" })).status, 200);
    assert.deepEqual((await b.call("/memory/denied")).data.items, []);
    assert.equal((await view()).journal.at(-1).by.kind, "user");
  });

  it("« Annuler » une ligne : l'inverse, noté à son tour ; deux fois, c'est refusé", async () => {
    const { messageId } = await watchedRun();
    setEntries(MEMORY, [...entries(MEMORY), "Réserver côté fenêtre"]);
    const note = await noteOf(messageId);
    const id = note.data.items[0].journalId;
    const undone = await b.call(`/memory/journal/${id}/undo`, {});
    assert.equal(undone.status, 200);
    assert.deepEqual(entries(MEMORY), ["Toujours comparer avec le car"]);
    const rows = undone.data.journal;
    assert.equal(rows.find((r: any) => r.id === id).undoneAt > 0, true);
    assert.equal(rows.at(-1).undoOf, id);
    assert.equal(rows.at(-1).action, "struck");
    assert.equal((await b.call(`/memory/journal/${id}/undo`, {})).status, 409);
    // Annuler l'annulation : le souvenir revient.
    assert.equal((await b.call(`/memory/journal/${rows.at(-1).id}/undo`, {})).status, 200);
    assert.deepEqual(entries(MEMORY), ["Toujours comparer avec le car", "Réserver côté fenêtre"]);
  });

  it("une clé d'appareil est demandée", async () => {
    assert.equal((await b.call("/memory/journal", undefined, null)).status, 401);
  });
});
