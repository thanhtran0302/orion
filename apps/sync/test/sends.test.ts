/**
 * Les envois en ton nom (`src/sends.ts`) : reconnaître ce qui envoie, en montrer l'aperçu exact, puis, par le relais
 * MCP (`/mcp/apps`, comme Hermes) : une lecture passe tout de suite ; un envoi attend le feu vert, part une seule fois
 * tel quel, ou pas du tout ; sans réponse à temps, rien ne part, et « Envoyer quand même » le fait plus tard.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { heldCall, previewOf, SENDING } from "../src/sends.ts";
import { bench, KEY, until, type Bench } from "./bench.ts";

const SERVER_KEY = "ors_cle_du_serveur_de_test_0123456789";
const MCP_TOKEN = "jeton-mcp-de-test-0123456789";

const call = (tools: unknown[], id = 7) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "COMPOSIO_MULTI_EXECUTE_TOOL", arguments: { tools, thought: "…" } } });
const sendMail = { tool_slug: "GMAIL_SEND_EMAIL", account: "moi@exemple.fr", arguments: { recipient_email: "rh@hexa.com", cc: ["paul@exemple.fr"], subject: "Candidature CTO", body: "Bonjour,\n\nVoici ma candidature.", attachment: { name: "CV.pdf", s3key: "x" } } };
const readMail = { tool_slug: "GMAIL_FETCH_EMAILS", account: "moi@exemple.fr", arguments: { query: "from:hexa.com" } };

describe("ce qui envoie, et son aperçu", () => {
  it("les outils qui envoient, publient ou répondent ; pas ceux qui lisent ou préparent un brouillon", () => {
    for (const slug of ["GMAIL_SEND_EMAIL", "GMAIL_REPLY_TO_THREAD", "GMAIL_FORWARD_MESSAGE", "GMAIL_SEND_DRAFT", "SLACK_CHAT_POST_MESSAGE", "SLACK_SEND_MESSAGE", "LINKEDIN_CREATE_LINKED_IN_POST", "OUTLOOK_SEND_EMAIL"]) assert.ok(SENDING.test(slug), slug);
    for (const slug of ["GMAIL_FETCH_EMAILS", "GMAIL_CREATE_EMAIL_DRAFT", "LINKEDIN_GET_POSTS", "SLACK_LIST_MESSAGES", "GOOGLECALENDAR_FIND_EVENT"]) assert.ok(!SENDING.test(slug), slug);
  });

  it("retient un appel groupé qui contient un envoi ; laisse passer les lectures et le reste", () => {
    assert.ok(heldCall(call([readMail, sendMail])));
    assert.equal(heldCall(call([readMail])), null);
    assert.equal(heldCall(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })), null);
    assert.equal(heldCall("pas du JSON"), null);
  });

  it("l'aperçu : le compte, les destinataires, le sujet, le texte et la pièce jointe, tels que l'outil les recevra", () => {
    assert.deepEqual(previewOf(sendMail), {
      app: "gmail",
      action: "mail",
      account: "moi@exemple.fr",
      to: ["rh@hexa.com"],
      cc: ["paul@exemple.fr"],
      subject: "Candidature CTO",
      body: "Bonjour,\n\nVoici ma candidature.",
      attachments: ["CV.pdf"],
    });
    // L'adresse « De » que l'outil mettra passe avant le nom du compte.
    assert.equal(previewOf({ ...sendMail, account: "gmail_moi-pro", arguments: { ...sendMail.arguments, from_email: "moi@pro.fr" } }).account, "moi@pro.fr");
    const slack = previewOf({ tool_slug: "SLACK_CHAT_POST_MESSAGE", arguments: { channel: "#equipe", markdown_text: "C'est fusionné." } });
    assert.equal(slack.action, "message");
    assert.deepEqual(slack.to, ["#equipe"]);
    assert.equal(slack.body, "C'est fusionné.");
  });
});

// ---------------------------------------------------------------- Le service

const forwarded: string[] = [];
const searches: string[] = [];
let compte: ReturnType<typeof createServer>;
let issuer = "";

async function json(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

before(async () => {
  compte = createServer(async (req, res) => {
    const reply = (data: unknown) => void res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "s1" }).end(JSON.stringify(data));
    if (req.headers.authorization !== `Bearer ${SERVER_KEY}`) return void res.writeHead(401).end();
    if (req.url !== "/api/connect/mcp") return void res.writeHead(204).end();
    const body = await json(req);
    if (body.method === "initialize") return reply({ jsonrpc: "2.0", id: body.id, result: { serverInfo: { name: "faux" } } });
    if (body.method === "notifications/initialized") return void res.writeHead(202).end();
    // Les comptes, tels que Composio les nomme pour l'agent (sa recherche d'outils).
    if (body.params.name === "COMPOSIO_SEARCH_TOOLS") {
      searches.push(body.params.arguments.queries[0].use_case);
      const accounts = [
        { id: "gmail_moi-perso", alias: "moi@exemple.fr", user_info: { email: "moi@exemple.fr" }, status: "ACTIVE", is_default: true },
        { id: "gmail_moi-pro", alias: "Pro", user_info: { email: "moi@pro.fr" }, status: "ACTIVE", is_default: false },
      ];
      const data = { toolkit_connection_statuses: [{ toolkit: "gmail", has_active_connection: true, accounts, account_selection: "required" }] };
      return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data }) }] } });
    }
    const slugs = body.params.arguments.tools.map((t: { tool_slug: string }) => t.tool_slug);
    forwarded.push(slugs.join("+"));
    return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { results: slugs.map(() => ({ response: { successful: true } })), error_count: 0 } }) }] } });
  });
  await new Promise<void>((resolve) => compte.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(compte.address() as AddressInfo).port}`;
});
after(() => compte.close());

describe("les envois, par le relais du service", () => {
  let b: Bench;
  before(async () => (b = await bench({ HERMES_API_KEY: KEY, ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY, ORION_MCP_TOKEN: MCP_TOKEN, SENDS_HOLD_MS: "1500" })));
  after(() => b.close());

  /** Ce que fait Hermes : un appel d'outil par le relais MCP. */
  const mcp = (body: string) =>
    fetch(`${b.root}/mcp/apps`, { method: "POST", headers: { Authorization: `Bearer ${MCP_TOKEN}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body }).then(async (r) => ({
      status: r.status,
      text: await r.text(),
    }));
  const sends = async () => {
    const { data } = await b.call<{ changes: { kind: string; id: string; data: any }[] }>("/changes?since=0");
    const last = new Map<string, any>();
    for (const c of data.changes.filter((c) => c.kind === "send")) last.set(c.id, c.data);
    return [...last].map(([id, d]) => ({ id, ...d }));
  };
  const pending = async () => (await sends()).filter((s) => s.state === "pending");

  it("le service l'annonce ; une lecture passe tout de suite", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("sends"));
    const r = await mcp(call([readMail]));
    assert.equal(r.status, 200);
    assert.deepEqual(forwarded, ["GMAIL_FETCH_EMAILS"]);
    assert.equal((await sends()).length, 0);
  });

  it("« Envoyer » : l'appel part tel quel, une seule fois, et l'agent reçoit la vraie réponse", async () => {
    const answer = mcp(call([sendMail], 11));
    await until(async () => (await pending()).length === 1, 5000);
    const [held] = await pending();
    assert.deepEqual(held.previews[0].to, ["rh@hexa.com"]);
    assert.equal(held.previews[0].subject, "Candidature CTO");
    assert.equal(forwarded.length, 1, "rien n'est parti avant le feu vert");
    assert.equal((await b.call(`/sends/${held.id}`, { decision: "send" })).status, 200);
    const r = await answer;
    assert.match(r.text, /"id":11/);
    assert.match(r.text, /successful/);
    assert.deepEqual(forwarded.slice(1), ["GMAIL_SEND_EMAIL"]);
    await until(async () => (await sends()).find((s) => s.id === held.id)?.state === "sent", 5000);
    assert.equal((await b.call(`/sends/${held.id}`, { decision: "send" })).status, 409, "pas deux fois");
    assert.equal(forwarded.length, 2);
  });

  it("« Ne pas envoyer » : rien ne part, et l'agent sait que l'utilisateur a refusé", async () => {
    const before = forwarded.length;
    const answer = mcp(call([sendMail], 12));
    await until(async () => (await pending()).length === 1, 5000);
    const [held] = await pending();
    await b.call(`/sends/${held.id}`, { decision: "cancel" });
    const r = await answer;
    assert.match(r.text, /Rien n'est parti : l'utilisateur a refusé cet envoi/);
    assert.equal(forwarded.length, before);
    await until(async () => (await sends()).find((s) => s.id === held.id)?.state === "cancelled", 5000);
  });

  it("sans réponse à temps : rien ne part ; « Envoyer quand même » le fait ensuite, une seule fois", async () => {
    const before = forwarded.length;
    const r = await mcp(call([sendMail], 13));
    assert.match(r.text, /pas donné son feu vert à temps/);
    assert.equal(forwarded.length, before);
    const late = (await sends()).find((s) => s.state === "late")!;
    assert.ok(late);
    const sent = await b.call<{ send: any }>(`/sends/${late.id}`, { decision: "send" });
    assert.equal(sent.status, 200);
    assert.equal(sent.data.send.state, "sent");
    assert.deepEqual(forwarded.slice(before), ["GMAIL_SEND_EMAIL"]);
    assert.equal((await b.call(`/sends/${late.id}`, { decision: "send" })).status, 409);
  });

  it("le compte d'envoi en clair : l'adresse plutôt que le nom que Composio lui donne ; sans compte, celui par défaut", async () => {
    assert.deepEqual(searches, [], "une adresse n'a pas besoin de recherche");
    const { account: _, ...withoutAccount } = sendMail;
    const answer = mcp(call([{ ...sendMail, account: "gmail_moi-pro" }, withoutAccount], 14));
    await until(async () => (await pending()).length === 1, 5000);
    const [held] = await pending();
    assert.deepEqual(
      held.previews.map((p: { account?: string }) => p.account),
      ["moi@pro.fr", "moi@exemple.fr"],
    );
    assert.deepEqual(searches, ["GMAIL_SEND_EMAIL"], "une seule recherche pour l'application");
    await b.call(`/sends/${held.id}`, { decision: "cancel" });
    await answer;
  });
});
