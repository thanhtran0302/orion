/**
 * Les applications connectées (apps.ts) : les routes /orion/v1/apps/… et /mcp/apps, relayées vers une fausse
 * passerelle d'orionspace.ai (/api/connect/…), avec la clé de ce serveur.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { bench, type Bench } from "./bench.ts";

const SERVER_KEY = `ors_${"a".repeat(43)}`;
const MCP_TOKEN = "jeton-mcp-de-test-assez-long-0123456789";

type Seen = { method: string; path: string; authorization: string | undefined; headers: IncomingMessage["headers"]; body: string };

/** Une fausse passerelle : elle note ce qu'elle reçoit, et répond ce qu'on lui dit. */
type Gateway = {
  url: string;
  seen: Seen[];
  /** La réponse aux routes /api/connect/… autres que /mcp, si on veut autre chose que l'écho. */
  next: { status: number; body: unknown; headers?: Record<string, string> } | null;
  close: () => Promise<void>;
};

async function startGateway(): Promise<Gateway> {
  const gateway: Gateway = { url: "", seen: [], next: null, close: async () => {} };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const path = req.url ?? "/";
    gateway.seen.push({ method: req.method ?? "", path, authorization: req.headers.authorization, headers: req.headers, body });
    if (req.headers.authorization !== `Bearer ${SERVER_KEY}`) {
      return void res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { code: "invalid_key", message: "Ce serveur n'est pas reconnu." } }));
    }
    if (path === "/api/connect/mcp") {
      // Comme Composio : la réponse arrive en flux, en deux morceaux.
      res.writeHead(200, { "Content-Type": "text/event-stream", "Mcp-Session-Id": "session-mcp-1", "Set-Cookie": "ne=passe-pas" });
      res.write(`event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"partie":1}}\n\n`);
      setTimeout(() => res.end(`event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"partie":2}}\n\n`), 50);
      return;
    }
    if (gateway.next) {
      const { status, body: answer, headers } = gateway.next;
      gateway.next = null;
      return void res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(answer));
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ echo: { method: req.method, path, body: body ? JSON.parse(body) : null } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  gateway.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  gateway.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return gateway;
}

let b: Bench;
let gateway: Gateway;

before(async () => {
  gateway = await startGateway();
  b = await bench({ ACCOUNT_ISSUER: gateway.url, ACCOUNT_SERVER_KEY: SERVER_KEY, ORION_MCP_TOKEN: MCP_TOKEN });
});
after(async () => {
  await b.close();
  await gateway.close();
});
beforeEach(() => {
  gateway.seen.length = 0;
  gateway.next = null;
});

const mcp = (method: string, body?: unknown, token: string | null = MCP_TOKEN, headers: Record<string, string> = {}) =>
  fetch(b.root + "/mcp/apps", {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("les applications, pour l'app", () => {
  it("le service annonce « apps »", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("apps"));
  });

  it("relaie le catalogue et les comptes avec la clé du serveur, jamais celle de l'appareil", async () => {
    const catalog = await b.call("/apps/catalog");
    assert.equal(catalog.status, 200);
    assert.deepEqual(catalog.data, { echo: { method: "GET", path: "/api/connect/catalog", body: null } });
    assert.equal((await b.call("/apps/accounts")).data.echo.path, "/api/connect/accounts");
    assert.deepEqual(
      gateway.seen.map((s) => s.authorization),
      [`Bearer ${SERVER_KEY}`, `Bearer ${SERVER_KEY}`],
    );
  });

  it("demande la clé d'un appareil", async () => {
    assert.equal((await b.call("/apps/catalog", undefined, null)).status, 401);
    assert.equal(gateway.seen.length, 0);
  });

  it("relaie un lien, un nouveau nom et une déconnexion", async () => {
    const link = await b.call("/apps/link", { toolkit: "gmail", alias: "Perso" });
    assert.deepEqual(link.data.echo, { method: "POST", path: "/api/connect/link", body: { toolkit: "gmail", alias: "Perso" } });
    const renamed = await b.request("PATCH", "/orion/v1/apps/accounts/ca_abc-123", { alias: "Travail" });
    assert.deepEqual(renamed.data.echo, { method: "PATCH", path: "/api/connect/accounts/ca_abc-123", body: { alias: "Travail" } });
    const removed = await b.request("DELETE", "/orion/v1/apps/accounts/ca_abc-123");
    assert.deepEqual(removed.data.echo, { method: "DELETE", path: "/api/connect/accounts/ca_abc-123", body: null });
  });

  it("refuse une route ou un identifiant inconnus sans rien demander à orionspace.ai", async () => {
    assert.equal((await b.request("DELETE", "/orion/v1/apps/accounts/..%2Fcatalog")).status, 404);
    assert.equal((await b.request("GET", "/orion/v1/apps/autre")).status, 404);
    assert.equal((await b.request("POST", "/orion/v1/apps/catalog", {})).status, 404);
    assert.equal(gateway.seen.length, 0);
  });

  it("laisse passer les erreurs d'orionspace.ai, avec leur code et Retry-After", async () => {
    gateway.next = { status: 409, body: { error: { code: "alias_taken", message: "Tu as déjà un compte Gmail nommé « Perso »." } } };
    const taken = await b.call("/apps/link", { toolkit: "gmail", alias: "Perso" });
    assert.deepEqual(taken, { status: 409, data: { error: { code: "alias_taken", message: "Tu as déjà un compte Gmail nommé « Perso »." } } });
    gateway.next = { status: 429, body: { error: { code: "rate_limited", message: "Trop de connexions." } }, headers: { "Retry-After": "120" } };
    const limited = await b.request("POST", "/orion/v1/apps/link", { toolkit: "gmail" });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "120");
  });

  it("une clé de serveur refusée n'est pas montrée comme un refus de l'appareil", async () => {
    gateway.next = { status: 401, body: { error: { code: "invalid_key", message: "Ce serveur n'est pas reconnu." } } };
    const res = await b.call("/apps/accounts");
    assert.deepEqual(res, { status: 503, data: { error: { code: "unavailable", message: "Ce serveur n'est plus relié aux applications. Préviens la personne qui l'a installé." } } });
  });
});

describe("les outils, pour Hermes", () => {
  it("demande ORION_MCP_TOKEN", async () => {
    assert.equal((await mcp("POST", { jsonrpc: "2.0", id: 1, method: "initialize" }, null)).status, 401);
    assert.equal((await mcp("POST", { jsonrpc: "2.0", id: 1, method: "initialize" }, "mauvais-jeton")).status, 401);
    assert.equal(gateway.seen.length, 0);
  });

  it("relaie en flux, avec la clé du serveur et l'identifiant de session MCP, sans rien d'autre", async () => {
    const res = await mcp("POST", { jsonrpc: "2.0", id: 1, method: "tools/list" }, MCP_TOKEN, { "Mcp-Session-Id": "session-mcp-1", Cookie: "secret=1" });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/event-stream");
    assert.equal(res.headers.get("mcp-session-id"), "session-mcp-1");
    assert.equal(res.headers.get("set-cookie"), null);
    const text = await res.text();
    assert.match(text, /"partie":1/);
    assert.match(text, /"partie":2/);
    const [seen] = gateway.seen;
    assert.equal(seen.path, "/api/connect/mcp");
    assert.equal(seen.authorization, `Bearer ${SERVER_KEY}`);
    assert.equal(seen.headers["mcp-session-id"], "session-mcp-1");
    assert.equal(seen.headers.cookie, undefined);
    assert.deepEqual(JSON.parse(seen.body), { jsonrpc: "2.0", id: 1, method: "tools/list" });
  });

  it("orionspace.ai injoignable : 503", async () => {
    await b.stop();
    await b.start({ ACCOUNT_ISSUER: "http://127.0.0.1:9" });
    try {
      assert.equal((await mcp("POST", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 503);
      assert.deepEqual(await b.call("/apps/catalog"), { status: 503, data: { error: { code: "unavailable", message: "Les applications ne répondent pas pour le moment. Réessaie dans un instant." } } });
    } finally {
      await b.stop();
      await b.start();
    }
  });
});

describe("un serveur qui n'est pas relié aux applications", () => {
  it("n'annonce pas « apps » et répond 503", async () => {
    await b.stop();
    await b.start({ ACCOUNT_SERVER_KEY: "" });
    try {
      const { data } = await b.call("/health", undefined, null);
      assert.ok(!data.features.includes("apps"));
      assert.deepEqual(await b.call("/apps/catalog"), { status: 503, data: { error: { code: "unavailable", message: "Ce serveur n'est pas encore relié aux applications." } } });
      assert.equal((await mcp("POST", { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 503);
    } finally {
      await b.stop();
      await b.start();
    }
  });
});
