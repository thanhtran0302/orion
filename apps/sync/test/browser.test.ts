/**
 * Le navigateur du Mac (browser.ts) : le service s'inscrit auprès de Hermes comme contrôleur du navigateur pour une
 * réponse (/v1/browser-control/register, puis le WebSocket), et relaie chaque commande à l'app Mac
 * (/orion/v1/browser/channel, /orion/v1/browser/result). Un faux Mac lit le flux et répond comme l'app.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { bench, KEY, until, type Bench } from "./bench.ts";

let b: Bench;
// Le service s'inscrit lui-même auprès de Hermes : il lui faut sa clé (HERMES_API_KEY), comme sur un serveur à comptes.
before(async () => (b = await bench({ HERMES_API_KEY: KEY, BROWSER_REFRESH_MS: "200", BROWSER_POLL_MS: "300", BROWSER_COMMAND_MS: "3000", BROWSER_REGISTER_MS: "1500" })));
after(() => b.close());

type Event = { type: string; id?: string; session?: string; action?: string; arguments?: Record<string, unknown>; agent?: string };

/** Un faux Mac : il s'abonne au flux, et `answer` décide de chaque commande reçue (null : il ne répond pas). */
async function fakeMac(device: string, answer: (command: Event) => Record<string, unknown> | null = () => null) {
  const abort = new AbortController();
  const received: Event[] = [];
  const res = await fetch(`${b.url}/browser/channel?device=${device}&name=Mac%20de%20test&browser=Dia`, { headers: { Authorization: `Bearer ${KEY}` }, signal: abort.signal });
  assert.equal(res.status, 200);
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      for (const m of decoder.decode(chunk).matchAll(/data: (\{.*\})/g)) {
        const event = JSON.parse(m[1]) as Event;
        received.push(event);
        if (event.type !== "command") continue;
        const reply = answer(event);
        if (reply) await b.call("/browser/result", { id: event.id, device, ...reply });
      }
    }
  })().catch(() => {});
  return { received, close: () => abort.abort() };
}

async function agent(id: string, data: Record<string, unknown>): Promise<void> {
  const { status } = await b.call("/changes", { device: "test", changes: [{ kind: "agent", id, data: { id, ...data }, at: Date.now() }] });
  assert.equal(status, 200);
}

/** Un run qui dure 4 s (« patience » pour le faux Hermes) : sa session existe chez Hermes. */
async function run(session: string): Promise<string> {
  const { status, data } = await b.request<{ run_id: string }>("POST", "/v1/runs", { input: "patience", session_id: session });
  assert.equal(status, 202);
  return data.run_id;
}

const bind = (sessionId: string, runId: string, agentId = "orion", agentName = "Orion") =>
  b.call("/browser/bind", { sessionId, conversationId: `conv-${sessionId}`, agentId, agentName, runId });

describe("le navigateur du Mac", () => {
  it("ne s'annonce que si Hermes le permet", async () => {
    assert.ok(!(await b.call("/health", undefined, null)).data.features.includes("browser"));
    assert.equal((await fetch(`${b.url}/browser/channel?device=mac`, { headers: { Authorization: `Bearer ${KEY}` } })).status, 404);
    b.hermes.browser.enabled = true;
    await until(async () => (await b.call("/health", undefined, null)).data.features.includes("browser"));
    assert.equal((await b.call("/browser")).data.available, true);
  });

  it("refuse de lier une réponse sans Mac à l'écoute", async () => {
    await agent("orion", { name: "Orion", master: true });
    const { data } = await bind("s-sans-mac", await run("s-sans-mac"));
    assert.deepEqual(data, { bound: false, reason: "mac_offline" });
  });

  it("refuse un agent qui n'a pas le droit dans sa fiche", async () => {
    const mac = await fakeMac("mac-droit");
    try {
      await agent("lea", { name: "Léa" });
      assert.deepEqual((await bind("s-lea", await run("s-lea"), "lea", "Léa")).data, { bound: false, reason: "not_allowed" });
      assert.deepEqual((await bind("s-inconnu", await run("s-inconnu"), "inconnu", "X")).data, { bound: false, reason: "not_allowed" });
      await agent("orion", { name: "Orion", master: true, browser: "server" });
      assert.deepEqual((await bind("s-refus", await run("s-refus"))).data, { bound: false, reason: "not_allowed" });
      assert.equal(b.hermes.browser.registrations.length, 0);
    } finally {
      mac.close();
      await agent("orion", { name: "Orion", master: true });
    }
  });

  it("lie une réponse d'Orion et relaie ses commandes au Mac", async () => {
    const mac = await fakeMac("mac-1", (command) =>
      command.action === "browser_navigate"
        ? { ok: true, result: { success: true, url: command.arguments?.url, title: "Messages", snapshot: '- link "Mes messages" [ref=e1]' } }
        : command.action === "browser_type"
          ? { ok: false, code: "secret_field" }
          : null,
    );
    try {
      const { data } = await bind("s-1", await run("s-1"));
      assert.deepEqual(data, { bound: true, browser: "Dia" });
      const registration = b.hermes.browser.registrations.at(-1)!;
      assert.equal(registration.session_id, "s-1");
      assert.equal(registration.protocol_version, 1);
      assert.ok((registration.capabilities as string[]).includes("browser_navigate"));
      assert.ok(!(registration.capabilities as string[]).includes("browser_evaluate"));
      await until(() => mac.received.some((e) => e.type === "bind" && e.session === "s-1" && e.agent === "Orion"));

      const navigated = await b.hermes.browser.command("s-1", "browser_navigate", { url: "https://www.leboncoin.fr/messages" });
      assert.equal(navigated.ok, true);
      assert.deepEqual(navigated.result, { success: true, url: "https://www.leboncoin.fr/messages", title: "Messages", snapshot: '- link "Mes messages" [ref=e1]' });
      const sent = mac.received.find((e) => e.type === "command");
      assert.deepEqual(sent?.arguments, { url: "https://www.leboncoin.fr/messages" });

      // Une erreur du Mac part comme celle d'un outil de Hermes, avec une consigne pour l'agent.
      const typed = await b.hermes.browser.command("s-1", "browser_type", { ref: "@e3", text: "1234" });
      const failed = typed.result as { success: boolean; code: string; error: string };
      assert.equal(typed.ok, true);
      assert.equal(failed.success, false);
      assert.equal(failed.code, "secret_field");
      assert.match(failed.error, /This field expects a password, a code or a card: it's up to the user to type it\. Tell them to do it in Dia, on their Mac, then end your reply\./);

      // Une action hors de la liste ne va pas jusqu'au Mac.
      const evaluated = await b.hermes.browser.command("s-1", "browser_evaluate", { expression: "document.cookie" });
      assert.equal((evaluated.result as { code: string }).code, "unsupported");
      assert.ok(!mac.received.some((e) => e.action === "browser_evaluate"));

      const state = (await b.call("/browser")).data;
      assert.deepEqual(state.connected, { device: "mac-1", name: "Mac de test", browser: "Dia" });
      assert.equal(state.sessions[0].sessionId, "s-1");
      assert.equal(state.journal.find((e: { action: string }) => e.action === "browser_navigate").site, "www.leboncoin.fr");
      assert.equal(state.journal[0].ok, false);
    } finally {
      mac.close();
    }
  });

  it("échoue fermé quand le Mac part au milieu d'une commande", async () => {
    const mac = await fakeMac("mac-2");
    const { data } = await bind("s-2", await run("s-2"));
    assert.equal(data.bound, true);
    const pending = b.hermes.browser.command("s-2", "browser_click", { ref: "@e2" });
    await until(() => mac.received.some((e) => e.type === "command"));
    mac.close();
    const result = (await pending).result as { success: boolean; code: string; error: string };
    assert.equal(result.success, false);
    assert.equal(result.code, "mac_offline");
    assert.match(result.error, /The user's Mac browser isn't responding anymore \(Mac asleep or Orion closed\)\. Don't use another browser for this task\. Tell them in one sentence to open Orion on their Mac, then stop\./);
  });

  it("défait la liaison à la fin du run", async () => {
    const mac = await fakeMac("mac-3");
    try {
      const runId = await run("s-3");
      assert.equal((await bind("s-3", runId)).data.bound, true);
      const controller = () => b.hermes.browser.controllers.find((c) => c.session === "s-3");
      await until(() => controller()?.detached === true, 10_000);
      await until(async () => !(await b.call("/browser")).data.sessions.some((s: { sessionId: string }) => s.sessionId === "s-3"));
      await until(() => mac.received.some((e) => e.type === "unbind" && e.session === "s-3"));
    } finally {
      mac.close();
    }
  });

  it("défait une liaison à la demande", async () => {
    const mac = await fakeMac("mac-4");
    try {
      assert.equal((await bind("s-4", await run("s-4"))).data.bound, true);
      assert.deepEqual((await b.call("/browser/unbind", { sessionId: "s-4" })).data, { unbound: true });
      await until(() => b.hermes.browser.controllers.find((c) => c.session === "s-4")?.detached === true);
      assert.deepEqual((await b.call("/browser/unbind", { sessionId: "s-4" })).data, { unbound: false });
    } finally {
      mac.close();
    }
  });
});
