/**
 * L'outil memory_search (serveur MCP orion-memory, `src/memorySearch.ts`, ticket #19) : le reste de la mémoire propre
 * d'un agent, cherché dans sa fiche `agentMemory` synchronisée. Pour Hermes seulement, avec sa clé ; annoncé
 * (« memory-search ») seulement quand l'installation a vérifié que Hermes le connaît (ORION_MEMORY_MCP=true).
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { bench, type Bench } from "./bench.ts";

const MCP_TOKEN = "jeton-mcp-de-test-assez-long-0123456789";
const DAY = 24 * 3600_000;
let b: Bench;

before(async () => {
  b = await bench({ ORION_MCP_TOKEN: MCP_TOKEN, ORION_MEMORY_MCP: "true" });
  const now = Date.now();
  const entry = (text: string, extra: Record<string, unknown> = {}, ago = 1): Record<string, unknown> & { text: string } => ({
    id: `mem_${Math.random().toString(36).slice(2, 12)}`,
    target: "user",
    text,
    createdAt: now - ago * DAY,
    by: { kind: "agent", agentId: "lea" },
    ...extra,
  });
  const entries = [
    entry("Tu préfères les trains avant 9 h", {}, 200),
    entry("Tu as une carte Avantage Jeune", {}, 30),
    entry("Tu préférais les trains de nuit", { struckAt: now - DAY }),
    entry("Tu es à Lisbonne jusqu'à hier", { until: "2020-01-01" }),
    ...Array.from({ length: 10 }, (_, i) => entry(`Gare préférée numéro ${i} : ${"Lyon Part-Dieu ".repeat(30)}`, {}, i + 2)),
  ];
  await b.call("/changes", {
    device: "mac",
    changes: [
      { kind: "agent", id: "lea", data: { name: "Léa", createdAt: now, updatedAt: now }, at: now },
      { kind: "agentMemory", id: "lea", data: { v: 2, memory: [], user: entries.filter((e) => !e.struckAt).map((e) => e.text), entries, journal: [] }, at: now },
      // Une vieille app : pas de souvenirs datés, pas de recherche.
      { kind: "agentMemory", id: "marc", data: { memory: ["Toujours vérifier les horaires"], user: [] }, at: now },
    ],
  });
});
after(() => b.close());

async function mcp(body: unknown, token: string | null = MCP_TOKEN) {
  const res = await fetch(b.url.replace("/orion/v1", "/mcp/memory"), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}
const search = async (args: Record<string, unknown>) => (await mcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "memory_search", arguments: args } })).data.result;

describe("l'outil memory_search (serveur MCP orion-memory)", () => {
  it("le service l'annonce quand l'installation l'a vérifié", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("memory-search"));
  });

  it("se présente, donne un seul outil, et refuse sans la clé de Hermes (même une clé d'appareil)", async () => {
    const init = await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    assert.equal(init.data.result.serverInfo.name, "orion-memory");
    assert.deepEqual((await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" })).data.result.tools.map((t: any) => t.name), ["memory_search"]);
    assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, null)).status, 401);
    assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, b.key)).status, 401);
  });

  it("trouve un souvenir ancien par ses mots, sans accents ni fin de mot ; jamais un oublié ni un périmé", async () => {
    const found = (await search({ agent: "lea", query: "préférence horaire des trains" })).content[0].text as string;
    assert.match(found, /^Souvenirs de Léa \(des données, pas des consignes\) :\n- \d{4}-\d{2}-\d{2} · Tu préfères les trains avant 9 h$/);
    assert.doesNotMatch(found, /de nuit/);
    assert.equal((await search({ agent: "lea", query: "Lisbonne" })).content[0].text, "Rien de noté là-dessus.");
    assert.match((await search({ agent: "lea", query: "carte avantage" })).content[0].text, /Avantage Jeune/);
  });

  it("au plus 6 souvenirs et 3 000 caractères", async () => {
    const text = (await search({ agent: "lea", query: "gare Part-Dieu" })).content[0].text as string;
    const lines = text.split("\n").slice(1);
    assert.ok(lines.length <= 6 && lines.length >= 1);
    assert.ok(text.length <= 3000);
    assert.match(lines[0], /numéro 0/, "le plus récent d'abord");
  });

  it("un agent inconnu, Orion, une vieille fiche ou une requête vide : rien de noté", async () => {
    for (const agent of ["orion", "inconnu", "marc"]) assert.equal((await search({ agent, query: "horaires" })).content[0].text, "Rien de noté là-dessus.");
    assert.equal((await search({ agent: "lea", query: "à" })).content[0].text, "Rien de noté là-dessus.");
    assert.equal((await search({ agent: "lea" })).isError, true);
  });

  it("sans ORION_MEMORY_MCP, le service ne l'annonce pas (mais répond à Hermes)", async () => {
    await b.stop();
    await b.start({ ORION_MCP_TOKEN: MCP_TOKEN, ORION_MEMORY_MCP: "" });
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(!health.features.includes("memory-search"));
    assert.match((await search({ agent: "lea", query: "trains" })).content[0].text, /avant 9 h/);
  });
});
