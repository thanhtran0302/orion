/**
 * Le terminal du Mac (mac.ts) : le serveur MCP que Hermes appelle (/mcp/mac), et le relais vers l'app Mac
 * (/orion/v1/mac/channel, /orion/v1/mac/result). Un faux Mac lit le flux et répond comme l'app.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { bench, KEY, until, type Bench } from "./bench.ts";

const MCP_TOKEN = "jeton-mcp-de-test-assez-long-0123456789";

let b: Bench;
before(async () => (b = await bench({ ORION_MCP_TOKEN: MCP_TOKEN, MAC_WAIT_MS: "1500" })));
after(() => b.close());

const mcpUrl = () => b.url.replace("/orion/v1", "/mcp/mac");

async function mcp(body: unknown, token: string | null = MCP_TOKEN) {
  const res = await fetch(mcpUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, data: text ? JSON.parse(text) : null };
}

const call = (command: string, extra: Record<string, unknown> = {}) =>
  mcp({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "mac_terminal", arguments: { command, ...extra } } });

/** Un faux Mac : il s'abonne au flux, et `answer` décide de chaque commande reçue. */
async function fakeMac(device: string, answer: (run: { id: string; command: string; cwd?: string; reason?: string }) => Record<string, unknown> | null) {
  const abort = new AbortController();
  const received: any[] = [];
  const res = await fetch(`${b.url}/mac/channel?device=${device}&name=Mac%20de%20test`, { headers: { Authorization: `Bearer ${KEY}` }, signal: abort.signal });
  assert.equal(res.status, 200);
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      for (const m of decoder.decode(chunk).matchAll(/data: (\{.*\})/g)) {
        const run = JSON.parse(m[1]);
        received.push(run);
        const result = answer(run);
        if (result) await b.call("/mac/result", { id: run.id, device, ...result });
      }
    }
  })().catch(() => {});
  return { received, close: () => abort.abort() };
}

describe("le serveur MCP", () => {
  it("/health annonce le terminal du Mac", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("mac"));
  });

  it("refuse Hermes sans la bonne clé", async () => {
    assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, null)).status, 401);
    assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "autre-chose")).status, 401);
    // La clé de Hermes (celle des apps) n'ouvre pas le serveur MCP.
    assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, KEY)).status, 401);
  });

  it("parle le protocole : initialize, notification, tools/list, méthode inconnue", async () => {
    const init = await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "hermes" } } });
    assert.equal(init.status, 200);
    assert.equal(init.data.result.protocolVersion, "2025-06-18");
    assert.ok(init.data.result.capabilities.tools);
    assert.ok(init.headers.get("mcp-session-id"));
    assert.equal((await mcp({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
    const list = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    // Le terminal d'abord ; les données des appareils suivent (device.test.ts).
    assert.equal(list.data.result.tools[0].name, "mac_terminal");
    assert.deepEqual(list.data.result.tools[0].inputSchema.required, ["command"]);
    assert.equal((await mcp({ jsonrpc: "2.0", id: 3, method: "resources/list" })).data.error.code, -32601);
    const get = await fetch(mcpUrl(), { headers: { Authorization: `Bearer ${MCP_TOKEN}` } });
    assert.equal(get.status, 405);
  });

  it("sans Mac à l'écoute, le dit tout de suite", async () => {
    const { data } = await call("ls ~");
    assert.equal(data.result.isError, true);
    assert.match(data.result.content[0].text, /The Mac can't be reached: Orion isn't open on it, or “Agents can use this Mac” is off in its Settings\./);
  });

  it("une commande vide ou un outil inconnu", async () => {
    assert.match((await call("  ")).data.result.content[0].text, /It needs a command \(the “command” parameter\)\./);
    const unknown = await mcp({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "rm_everything", arguments: {} } });
    assert.equal(unknown.data.error.code, -32602);
  });
});

describe("le relais vers le Mac", () => {
  it("la commande arrive au Mac, et son résultat revient à l'agent", async () => {
    const mac = await fakeMac("mac-1", (run) => ({ status: "done", exitCode: 0, stdout: `bonjour depuis ${run.cwd}`, stderr: "" }));
    const { data } = await call("echo bonjour", { cwd: "~/Bureau", reason: "Pour te dire bonjour" });
    assert.deepEqual(
      mac.received.map(({ command, cwd, reason }) => ({ command, cwd, reason })),
      [{ command: "echo bonjour", cwd: "~/Bureau", reason: "Pour te dire bonjour" }],
    );
    assert.equal(data.result.isError, undefined);
    assert.match(data.result.content[0].text, /^Exit code: 0\n\nOutput:\nbonjour depuis ~\/Bureau/);
    mac.close();
  });

  it("une commande refusée, ou sans feu vert à temps", async () => {
    let next = "denied";
    const mac = await fakeMac("mac-2", () => ({ status: next }));
    const denied = await call("rm -rf ~/Bureau/essai");
    assert.equal(denied.data.result.isError, true);
    assert.match(denied.data.result.content[0].text, /The user declined this command on their Mac\. Don't run it again as is: ask them what they prefer\./);
    next = "timeout";
    const late = await call("touch ~/x");
    assert.match(late.data.result.content[0].text, /No go-ahead from the user on their Mac within 5 minutes: the command wasn't run\./);
    mac.close();
  });

  it("une sortie en erreur, coupée", async () => {
    const mac = await fakeMac("mac-3", () => ({ status: "done", exitCode: 2, stdout: "", stderr: "introuvable", truncated: true }));
    const { data } = await call("ls /nulle-part");
    assert.match(data.result.content[0].text, /Exit code: 2\n\nErrors:\nintrouvable\n\n\(output cut: too long\)/);
    mac.close();
  });

  it("un Mac qui ne répond pas : l'agent est prévenu", async () => {
    const mac = await fakeMac("mac-4", () => null);
    const { data } = await call("sleep 999");
    assert.match(data.result.content[0].text, /The Mac didn't answer in time\./);
    mac.close();
  });

  it("le dernier Mac connecté reçoit les commandes ; un résultat d'un autre Mac est refusé", async () => {
    const first = await fakeMac("mac-5", () => null);
    const second = await fakeMac("mac-6", (run) => ({ status: "done", exitCode: 0, stdout: run.command }));
    const { data } = await call("pwd");
    assert.equal(first.received.length, 0);
    assert.match(data.result.content[0].text, /Exit code: 0\n\nOutput:\npwd/);
    const stray = await b.call("/mac/result", { id: "inconnu", device: "mac-6", status: "done" });
    assert.equal(stray.status, 409);
    first.close();
    second.close();
  });

  it("un Mac qui se déconnecte en pleine commande", async () => {
    const mac = await fakeMac("mac-7", () => null);
    const pendingCall = call("long");
    await until(() => mac.received.length === 1);
    mac.close();
    const { data } = await pendingCall;
    assert.match(data.result.content[0].text, /The Mac disconnected before answering \(Orion closed, or the Mac asleep\)\./);
  });

  it("refuse un abonnement ou un résultat mal formé", async () => {
    assert.equal((await b.call("/mac/channel")).status, 400);
    assert.equal((await b.call("/mac/result", { id: "x", device: "mac-1", status: "peut-être" })).status, 400);
    assert.equal((await fetch(`${b.url}/mac/channel?device=x`)).status, 401);
  });
});
