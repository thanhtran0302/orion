/**
 * Les vues dans la conversation (ticket 27) : les fiches `view` et `viewItem` que les appareils écrivent, et les vues
 * des applications connectées que le service fabrique au passage dans le relais (appviews.ts, ticket 34).
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { bench, everything, type Bench } from "./bench.ts";

const SERVER_KEY = `ors_${"b".repeat(43)}`;
const MCP_TOKEN = "jeton-mcp-de-test-assez-long-0123456789";

/** Une fausse passerelle : à un appel de l'outil de Composio, elle répond une liste de tickets GitHub, en flux. */
async function startGateway(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const slug = body?.params?.arguments?.tools?.[0]?.tool_slug;
    const data =
      slug === "GITHUB_LIST_REPOSITORY_ISSUES"
        ? {
            issues: [
              { number: 12, title: "La landing ne charge pas sur Safari", state: "open", html_url: "https://github.com/o/r/issues/12", user: { login: "sarah" }, updated_at: "2026-11-03T09:14:00Z", access_token: "secret" },
              { number: 9, title: "Traduire la FAQ", state: "closed", html_url: "javascript:alert(1)", user: { login: "tom" } },
            ],
          }
        : { nothing: true };
    const text = JSON.stringify({ data: { results: [{ tool_slug: slug, response: { successful: true, data } }] }, successful: true });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text }] } })}\n\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

let b: Bench;
let gateway: Awaited<ReturnType<typeof startGateway>>;
before(async () => {
  gateway = await startGateway();
  b = await bench({ ACCOUNT_ISSUER: gateway.url, ACCOUNT_SERVER_KEY: SERVER_KEY, ORION_MCP_TOKEN: MCP_TOKEN });
});
after(async () => {
  await b.close();
  await gateway.close();
});

const call = (slug: string) =>
  fetch(b.root + "/mcp/apps", {
    method: "POST",
    headers: { Authorization: `Bearer ${MCP_TOKEN}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "COMPOSIO_MULTI_EXECUTE_TOOL", arguments: { tools: [{ tool_slug: slug, arguments: { repo: "o/r" } }] } } }),
  });

describe("les vues", () => {
  it("le service annonce « views », et les appareils écrivent vues et éléments", async () => {
    const health = await b.call<{ features: string[] }>("/health");
    assert.ok(health.data.features.includes("views"));
    const res = await b.call<{ applied: boolean[] }>("/changes", {
      device: "mac",
      changes: [
        { kind: "conversation", id: "c1", data: { kind: "direct", agentIds: ["orion"], sessionId: "s1", title: "Courses" }, at: 1000 },
        { kind: "view", id: "v_abc", parent: "c1", data: { type: "list", key: "courses", title: "Courses", spec: {} }, at: 1000 },
        { kind: "viewItem", id: "i_1", parent: "v_abc", data: { viewId: "v_abc", text: "Pain", done: false, by: "orion", at: 1000 }, at: 1000 },
      ],
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.applied, [true, true, true]);
    // Une coche plus ancienne ne remplace pas une plus récente.
    await b.call("/changes", { device: "iphone", changes: [{ kind: "viewItem", id: "i_1", parent: "v_abc", data: { viewId: "v_abc", text: "Pain", done: true, by: "user", at: 3000 }, at: 3000 }] });
    const stale = await b.call<{ applied: boolean[] }>("/changes", { device: "mac", changes: [{ kind: "viewItem", id: "i_1", parent: "v_abc", data: { viewId: "v_abc", text: "Pain", done: false, by: "orion", at: 2000 }, at: 2000 }] });
    assert.deepEqual(stale.data.applied, [false]);
  });

  it("supprimer une conversation supprime ses vues et leurs éléments", async () => {
    await b.call("/changes", { device: "mac", changes: [{ kind: "conversation", id: "c1", data: null, at: 9000 }] });
    const all = await everything(b);
    const latest = new Map(all.map((c) => [`${c.kind}:${c.id}`, c]));
    assert.equal(latest.get("view:v_abc")?.data, null);
    assert.equal(latest.get("viewItem:i_1")?.data, null);
  });

  it("une lecture d'application devient une vue, et l'agent reçoit le bloc à écrire", async () => {
    const res = await call("GITHUB_LIST_REPOSITORY_ISSUES");
    assert.equal(res.status, 200);
    const text = await res.text();
    const rpc = JSON.parse(text.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
    const content = rpc.result.content as { text: string }[];
    assert.equal(content.length, 2, "le résultat d'origine, puis la ligne pour l'agent");
    assert.ok(JSON.parse(content[0].text).data.results[0].response.data.issues, "le résultat reste tel quel");
    const id = /"id": "(v_[a-z0-9]+)"/.exec(content[1].text)?.[1];
    assert.ok(id, "un bloc orion-show avec l'identifiant de la vue");
    const view = (await everything(b)).find((c) => c.kind === "view" && c.id === id);
    assert.ok(view);
    assert.equal(view.parent, null, "pas encore rattachée à une conversation");
    assert.equal(view.data.spec.form, "tickets");
    assert.equal(view.data.spec.app, "GitHub");
    assert.deepEqual(
      view.data.spec.items.map((i: { title: string; state?: string; url?: string; meta?: string[] }) => [i.title, i.state, i.url ?? null, i.meta?.[0]]),
      [
        ["La landing ne charge pas sur Safari", "open", "https://github.com/o/r/issues/12", "#12"],
        ["Traduire la FAQ", "closed", null, "#9"],
      ],
    );
    assert.doesNotMatch(JSON.stringify(view.data), /secret/, "aucun jeton n'est gardé");
  });

  it("un résultat sans liste passe tel quel, sans vue", async () => {
    const text = await (await call("GITHUB_GET_THE_AUTHENTICATED_USER")).text();
    const rpc = JSON.parse(text.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
    assert.equal(rpc.result.content.length, 1);
  });
});
