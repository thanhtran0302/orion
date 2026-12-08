/**
 * « Connecter », côté serveur (ticket 4, phase 2). Les indices du relais (connectHints.ts) : un appel d'outil qui échoue
 * faute de compte connecté, ou parce que sa connexion a expiré, apprend à l'agent quelle carte écrire ; une réponse
 * normale, ou une autre erreur, passe intacte. La reprise menée par le service (appLinks.ts) : le compte devenu actif,
 * l'agent est relancé une seule fois, par l'app ou par le service, jamais par les deux ; pas si la conversation a
 * continué, ni après « Annuler » ; dans un groupe aussi ; et pour une application à clé.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import postgres from "postgres";
import { accountOf, cardIsLast, continueText, type LinkedAccount } from "../src/appLinks.ts";
import { failuresOf, hintText, signedOut, targetOf, toolkitOf } from "../src/connectHints.ts";
import { bench, KEY, messages, until, type Bench } from "./bench.ts";

const SERVER_KEY = `ors_${"c".repeat(43)}`;
const MCP_TOKEN = "jeton-mcp-de-test-assez-long-0123456789";

const account = (a: Partial<LinkedAccount> & Pick<LinkedAccount, "id" | "toolkit">): LinkedAccount => ({ alias: null, identity: null, status: "active", createdAt: 0, ...a });

describe("ce que l'agent apprend quand un compte manque", () => {
  it("reconnaît les erreurs de Composio et des fournisseurs, pas les autres", () => {
    assert.equal(signedOut("No connected account found for this user and toolkit"), "missing");
    assert.equal(signedOut("Connected account not found"), "missing");
    assert.equal(signedOut("No active connection. Initiate via COMPOSIO_MANAGE_CONNECTIONS."), "missing");
    assert.equal(signedOut("Auth refresh required"), "expired");
    assert.equal(signedOut("invalid_grant: Token has been expired or revoked."), "expired");
    assert.equal(signedOut("Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential."), "expired");
    assert.equal(signedOut("Request failed with status code 401"), "expired");
    assert.equal(signedOut("Invalid value for parameter 'max_results'"), null);
    assert.equal(signedOut("Rate limit exceeded, retry in 30 seconds"), null);
    assert.equal(signedOut("404 Not Found: the requested message does not exist"), null);
  });

  it("lit chaque outil d'une exécution groupée, et seulement ceux qui ont échoué", () => {
    const tools = [
      { tool_slug: "GMAIL_FETCH_EMAILS", account: "Perso" },
      { tool_slug: "GOOGLECALENDAR_EVENTS_LIST" },
      { tool_slug: "SLACK_LIST_CHANNELS" },
    ];
    const out = {
      successful: false,
      data: {
        results: [
          { index: 0, tool_slug: "GMAIL_FETCH_EMAILS", error: "Auth refresh required" },
          { index: 1, tool_slug: "GOOGLECALENDAR_EVENTS_LIST", response: { successful: false, error: "No connected account found for this user and toolkit" } },
          // Réussi : même s'il cite ces mots, il n'est pas lu.
          { index: 2, tool_slug: "SLACK_LIST_CHANNELS", response: { successful: true, data: { channels: [{ name: "not connected" }] } } },
        ],
      },
    };
    assert.deepEqual(failuresOf(tools, { result: { content: [{ type: "text", text: JSON.stringify(out) }] } }), [
      { slug: "GMAIL_FETCH_EMAILS", kind: "expired", account: "Perso" },
      { slug: "GOOGLECALENDAR_EVENTS_LIST", kind: "missing" },
    ]);
    // Une erreur de tout l'appel, en texte : les outils dont elle parle.
    assert.deepEqual(failuresOf(tools, { result: { isError: true, content: [{ type: "text", text: "Error: no connected account for toolkit gmail" }] } }), [
      { slug: "GMAIL_FETCH_EMAILS", kind: "missing", account: "Perso" },
    ]);
    assert.deepEqual(failuresOf(tools, { error: { message: "Internal error" } }), []);
  });

  it("l'application d'un outil : la plus longue du catalogue, sinon le début de son nom", () => {
    const catalog = [{ toolkit: "google", name: "Google" }, { toolkit: "googlecalendar", name: "Google Agenda" }];
    assert.equal(toolkitOf("GOOGLECALENDAR_EVENTS_LIST", catalog), "googlecalendar");
    assert.equal(toolkitOf("NOTION_SEARCH", catalog), "notion");
  });

  it("connecter ou reconnecter, et quel compte, d'après les comptes de l'application", () => {
    const f = (kind: "missing" | "expired", acc?: string) => ({ slug: "GMAIL_FETCH_EMAILS", kind, ...(acc ? { account: acc } : {}) });
    // Aucun compte : connecter.
    assert.deepEqual(targetOf(f("missing"), "gmail", "Gmail", []), { toolkit: "gmail", app: "Gmail", reconnect: false });
    // Le compte demandé a expiré : le reconnecter, sous son nom.
    const perso = account({ id: "ca_1", toolkit: "gmail", alias: "Perso", identity: "moi@gmail.com", status: "expired" });
    assert.deepEqual(targetOf(f("expired", "perso"), "gmail", "Gmail", [perso]), { toolkit: "gmail", app: "Gmail", account: "Perso", reconnect: true });
    // Sans nom, le seul compte expiré.
    assert.deepEqual(targetOf(f("missing"), "gmail", "Gmail", [perso]), { toolkit: "gmail", app: "Gmail", account: "Perso", reconnect: true });
    // Le compte demandé marche : la carte n'y pourrait rien.
    const travail = account({ id: "ca_2", toolkit: "gmail", alias: "Travail", identity: "moi@exemple.fr" });
    assert.equal(targetOf(f("expired", "moi@exemple.fr"), "gmail", "Gmail", [travail]), null);
    assert.equal(targetOf(f("missing"), "gmail", "Gmail", [travail]), null);
    // Un compte que l'utilisateur n'a pas encore : le connecter sous ce nom ; un nom de Composio n'en est pas un.
    assert.deepEqual(targetOf(f("missing", "Asso"), "gmail", "Gmail", [travail]), { toolkit: "gmail", app: "Gmail", account: "Asso", reconnect: false });
    assert.equal(targetOf(f("missing", "gmail_glunch-setae"), "gmail", "Gmail", [travail]), null);
    // Les comptes illisibles : d'après l'erreur seulement.
    assert.deepEqual(targetOf(f("expired", "gmail_glunch-setae"), "gmail", "Gmail", null), { toolkit: "gmail", app: "Gmail", reconnect: true });
  });

  it("le bloc à écrire est du JSON une fois la raison remplie", () => {
    const hint = hintText([{ toolkit: "gmail", app: "Gmail", account: "Perso", reconnect: true }]);
    assert.match(hint, /^\[Orion\] The Gmail account “Perso” needs to be reconnected: its connection expired\. This call did nothing/);
    const block = /```orion-connect\n(.*)\n```/.exec(hint)![1].replace(/<[^>]+>/, "Pour retrouver ton billet");
    assert.deepEqual(JSON.parse(block), { toolkit: "gmail", app: "Gmail", account: "Perso", why: "Pour retrouver ton billet" });
    assert.match(hint, /end your reply, without waiting/);
  });
});

describe("ce que le service garde pour la reprise", () => {
  it("le même texte que l'app", () => {
    assert.equal(continueText("Gmail", { alias: "Perso", identity: "moi@gmail.com" }), "It's connected: Gmail (Perso, moi@gmail.com). You can continue.");
    assert.equal(continueText("Notion", { alias: null, identity: null }), "It's connected: Notion. You can continue.");
  });

  it("la carte doit être la dernière chose dite, sans les rappels ni les « PASS »", () => {
    const m = (id: string, createdAt: number, extra: Record<string, unknown> = {}) => ({ id, data: { createdAt, ...extra } });
    assert.ok(cardIsLast([m("a", 1), m("carte", 2), m("rappel", 3, { reminder: { jobId: "j" } }), m("pass", 4, { status: "passed" })], "carte"));
    assert.ok(!cardIsLast([m("carte", 2), m("u", 3, { role: "user" })], "carte"));
    assert.ok(!cardIsLast([m("a", 1)], "carte"), "la carte n'y est plus");
  });

  it("une application à clé : le compte créé depuis le lien en tient lieu", () => {
    const old = account({ id: "ca_old", toolkit: "sendgrid", createdAt: 1000 });
    const fresh = account({ id: "ca_new", toolkit: "sendgrid", createdAt: 500_000 });
    assert.equal(accountOf({ id: "kl_x", toolkit: "sendgrid", createdAt: 400_000 }, [old, fresh])?.id, "ca_new");
    assert.equal(accountOf({ id: "kl_x", toolkit: "sendgrid", createdAt: 600_000 }, [old, fresh]), undefined);
    assert.equal(accountOf({ id: "ca_x", toolkit: "sendgrid", createdAt: 0 }, [old, fresh]), undefined);
  });
});

// ---------------------------------------------------------------- Le service, avec un faux compte.orionspace.app

type Gate = {
  url: string;
  accounts: LinkedAccount[];
  links: { body: any }[];
  /** La réponse de Composio à un appel d'outil : le texte du flux, tel quel. */
  answer: ((call: any) => string) | null;
  nextKey: boolean;
  close: () => Promise<void>;
};

const CATALOG = [
  { toolkit: "gmail", name: "Gmail" },
  { toolkit: "googlecalendar", name: "Google Agenda" },
  { toolkit: "sendgrid", name: "SendGrid" },
];

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function startGate(): Promise<Gate> {
  const gate: Gate = { url: "", accounts: [], links: [], answer: null, nextKey: false, close: async () => {} };
  let n = 0;
  const server = createServer(async (req, res) => {
    const json = (data: unknown) => void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    if (req.headers.authorization !== `Bearer ${SERVER_KEY}`) return void res.writeHead(401).end();
    const body = await readBody(req);
    if (req.url === "/api/connect/catalog") return json({ toolkits: CATALOG });
    if (req.url === "/api/connect/accounts") return json({ accounts: gate.accounts });
    if (req.url === "/api/connect/link") {
      const parsed = JSON.parse(body);
      gate.links.push({ body: parsed });
      const id = gate.nextKey ? `kl_${++n}` : `ca_${++n}`;
      gate.nextKey = false;
      gate.accounts.push(account({ id, toolkit: parsed.toolkit, alias: parsed.alias ?? null, status: "pending", createdAt: Date.now() }));
      return json({ id, url: `https://example.com/autoriser/${id}`, expiresAt: Date.now() + 10 * 60_000 });
    }
    if (req.url === "/api/connect/mcp") {
      const call = JSON.parse(body);
      const text = gate.answer?.(call) ?? `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: "{}" }] } })}\n\n`;
      return void res.writeHead(200, { "Content-Type": "text/event-stream" }).end(text);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  gate.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  gate.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return gate;
}

/** La réponse de Composio à COMPOSIO_MULTI_EXECUTE_TOOL, en flux comme le vrai : un résultat par outil. */
const sse = (id: unknown, out: unknown) => `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out) }] } })}\n\n`;

let gate: Gate;
let b: Bench;

before(async () => {
  gate = await startGate();
  b = await bench({ HERMES_API_KEY: KEY, ACCOUNT_ISSUER: gate.url, ACCOUNT_SERVER_KEY: SERVER_KEY, ORION_MCP_TOKEN: MCP_TOKEN, APPS_RESUME_POLL_MS: "150", APPS_RESUME_GRACE_MS: "700" });
});
after(async () => {
  await b.close();
  await gate.close();
});
beforeEach(() => {
  gate.accounts = [];
  gate.links = [];
  gate.answer = null;
});

const execute = (tools: unknown[]) =>
  fetch(b.root + "/mcp/apps", {
    method: "POST",
    headers: { Authorization: `Bearer ${MCP_TOKEN}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "COMPOSIO_MULTI_EXECUTE_TOOL", arguments: { tools, thought: "…" } } }),
  });

describe("le relais des outils", () => {
  it("un appel qui échoue faute de compte : l'erreur telle quelle, puis la carte à écrire", async () => {
    gate.answer = (call) => sse(call.id, { successful: false, error: null, data: { results: [{ index: 0, tool_slug: "GMAIL_FETCH_EMAILS", error: "No connected account found for this user and toolkit" }], error_count: 1 } });
    const res = await execute([{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: { query: "from:sncf" } }]);
    assert.equal(res.status, 200);
    const text = await res.text();
    const rpc = JSON.parse(text.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
    assert.equal(rpc.id, 7);
    const [original, hint] = rpc.result.content;
    assert.match(original.text, /No connected account found/);
    assert.match(hint.text, /^\[Orion\] Gmail isn't connected\./);
    assert.match(hint.text, /```orion-connect\n\{"toolkit": "gmail", "app": "Gmail", "why": "<[^>]+>"\}\n```/);
  });

  it("un compte expiré : le reconnecter, sous son nom", async () => {
    gate.accounts = [account({ id: "ca_perso", toolkit: "gmail", alias: "Perso", identity: "moi@gmail.com", status: "expired" })];
    gate.answer = (call) => sse(call.id, { successful: false, data: { results: [{ index: 0, tool_slug: "GMAIL_FETCH_EMAILS", error: "Auth refresh required" }] } });
    const text = await (await execute([{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: {}, account: "Perso" }])).text();
    assert.match(text, /The Gmail account “Perso” needs to be reconnected/);
    assert.match(text, /\\"account\\": \\"Perso\\"/);
  });

  it("une réponse normale passe intacte, à l'octet près", async () => {
    let sent = "";
    gate.answer = (call) => (sent = sse(call.id, { successful: true, data: { results: [{ index: 0, tool_slug: "GMAIL_GET_PROFILE", response: { successful: true, data: { emailAddress: "moi@gmail.com", messagesTotal: 12 } } }] } }));
    assert.equal(await (await execute([{ tool_slug: "GMAIL_GET_PROFILE", arguments: {} }])).text(), sent);
  });

  it("une autre erreur, ou un compte nommé qui marche, passe intacte aussi", async () => {
    let sent = "";
    gate.answer = (call) => (sent = sse(call.id, { successful: false, data: { results: [{ index: 0, tool_slug: "GMAIL_FETCH_EMAILS", error: "Invalid value for parameter 'max_results'" }] } }));
    assert.equal(await (await execute([{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: {} }])).text(), sent);
    gate.accounts = [account({ id: "ca_travail", toolkit: "gmail", alias: "Travail", status: "active" })];
    gate.answer = (call) => (sent = sse(call.id, { successful: false, data: { results: [{ index: 0, tool_slug: "GMAIL_FETCH_EMAILS", error: "Request failed with status code 401" }] } }));
    assert.equal(await (await execute([{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: {}, account: "Travail" }])).text(), sent);
  });
});

// ---------------------------------------------------------------- La reprise

describe("la reprise après « Connecter »", () => {
  const conversation = async (id: string, kind: "direct" | "group" = "direct", agentId = "marceau") => {
    const at = Date.now();
    const changes = [
      { kind: "conversation", id, data: { kind, title: "Billets", agentIds: [agentId], sessionId: `orion-${id}`, createdAt: at, updatedAt: at }, at },
      { kind: "message", id: `${id}-q`, parent: id, data: { id: `${id}-q`, role: "user", text: "Trouve le mail de la SNCF", createdAt: at - 2, status: "done" }, at },
      {
        kind: "message",
        id: `${id}-carte`,
        parent: id,
        data: { id: `${id}-carte`, role: "assistant", agentId, text: 'Il me faut Gmail.\n```orion-connect\n{"toolkit": "gmail", "app": "Gmail"}\n```', createdAt: at - 1, status: "done" },
        at,
      },
    ];
    assert.equal((await b.call("/changes", { device: "mac", changes })).status, 200);
  };
  const resume = (id: string, extra: Record<string, unknown> = {}) => ({
    conversationId: id,
    messageId: `${id}-carte`,
    app: "Gmail",
    kind: "direct",
    title: "Billets",
    sessionId: `orion-${id}`,
    agent: { id: "marceau", name: "Marceau", instructions: "Tu es Marceau." },
    names: [],
    ...extra,
  });
  const link = async (id: string, extra: Record<string, unknown> = {}, body: Record<string, unknown> = {}) => {
    const res = await b.call<{ id: string }>("/apps/link", { toolkit: "gmail", ...body, resume: resume(id, extra) });
    assert.equal(res.status, 200);
    return res.data.id;
  };
  const connected = (id: string, extra: Partial<LinkedAccount> = {}) => {
    const a = gate.accounts.find((x) => x.id === id)!;
    Object.assign(a, { status: "active", identity: "moi@gmail.com", ...extra });
  };
  const runsOf = (session: string) => b.hermes.runs.filter((r) => r.session === session);
  const stateOf = async (id: string) => {
    const sql = postgres(b.database, { max: 1, onnotice: () => {} });
    const [row] = await sql`select state from app_links where id = ${id}`;
    await sql.end();
    return row?.state as string | undefined;
  };

  it("le service l'annonce", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("apps-resume"));
  });

  it("l'app fermée : le service relance l'agent une fois, avec le texte de l'app, et l'app ne le refait pas", async () => {
    await conversation("c-ferme");
    const id = await link("c-ferme", {}, { alias: "Perso" });
    // orionspace.ai ne reçoit que ce qui le concerne.
    assert.deepEqual(gate.links.at(-1)!.body, { toolkit: "gmail", alias: "Perso" });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(runsOf("orion-c-ferme").length, 0, "rien tant que le compte n'est pas actif");
    connected(id);
    await until(async () => (await messages(b, "c-ferme")).some((m) => m.role === "assistant" && m.id !== "c-ferme-carte" && m.status === "done"), 10_000);
    const [run] = runsOf("orion-c-ferme");
    assert.equal(run.input, "It's connected: Gmail (Perso, moi@gmail.com). You can continue.");
    assert.equal(run.instructions, "Tu es Marceau.");
    const reply = (await messages(b, "c-ferme")).at(-1);
    assert.equal(reply.agentId, "marceau");
    assert.equal(reply.onServer, true);
    assert.equal((await b.call("/apps/links/" + id + "/resume", {})).data.resume, false, "l'app arrive trop tard : elle ne relance pas");
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(runsOf("orion-c-ferme").length, 1, "une seule reprise");
  });

  it("l'app ouverte : elle relance elle-même, et le service ne fait rien", async () => {
    await conversation("c-ouverte");
    const id = await link("c-ouverte");
    connected(id);
    assert.equal((await b.call("/apps/links/" + id + "/resume", {})).data.resume, true);
    assert.equal((await b.call("/apps/links/" + id + "/resume", {})).data.resume, true, "redemandé par la même app (réponse perdue)");
    assert.equal(await stateOf(id), "app");
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(runsOf("orion-c-ouverte").length, 0);
    // Un lien que le service ne connaît pas (une app d'avant, une fenêtre Applications) : à l'app, comme avant.
    assert.equal((await b.call("/apps/links/ca_inconnu/resume", {})).data.resume, true);
  });

  it("la conversation a continué depuis la carte : personne ne relance", async () => {
    await conversation("c-suite");
    const id = await link("c-suite");
    const at = Date.now();
    const later = { kind: "message", id: "c-suite-u2", parent: "c-suite", data: { id: "c-suite-u2", role: "user", text: "Laisse tomber, je chercherai moi-même.", createdAt: at, status: "done" }, at };
    assert.equal((await b.call("/changes", { device: "mac", changes: [later] })).status, 200);
    connected(id);
    await until(async () => (await stateOf(id)) === "skipped", 5000);
    assert.equal(runsOf("orion-c-suite").length, 0);
    assert.equal((await b.call("/apps/links/" + id + "/resume", {})).data.resume, false);
  });

  it("« Annuler » : personne ne relance, même si l'autorisation aboutit ensuite", async () => {
    await conversation("c-annule");
    const id = await link("c-annule");
    assert.deepEqual((await b.call("/apps/links/" + id + "/cancel", {})).data, { ok: true });
    connected(id);
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(await stateOf(id), "cancelled");
    assert.equal(runsOf("orion-c-annule").length, 0);
  });

  it("une connexion qui n'aboutit pas : rien ne part", async () => {
    await conversation("c-refus");
    const id = await link("c-refus");
    Object.assign(gate.accounts.find((a) => a.id === id)!, { status: "failed" });
    await until(async () => (await stateOf(id)) === "failed", 5000);
    assert.equal(runsOf("orion-c-refus").length, 0);
  });

  it("dans un groupe : le membre de la carte reprend dans le groupe", async () => {
    await conversation("c-groupe", "group", "marc");
    const id = await link("c-groupe", { kind: "group", title: "Week-end", sessionId: "orion-c-groupe-marc", agent: { id: "marc", name: "Marc", instructions: "Tu es Marc." }, names: [{ id: "marc", name: "Marc" }] });
    connected(id, { alias: "Gmail", identity: null });
    await until(async () => runsOf("orion-c-groupe-marc").length > 0, 10_000);
    const [run] = runsOf("orion-c-groupe-marc");
    assert.match(run.input, /\[Group “Week-end”\]\n\nIt's connected: Gmail \(Gmail\)\. You can continue\./);
    assert.equal(run.instructions, "Tu es Marc.");
    await until(async () => (await messages(b, "c-groupe")).some((m) => m.agentId === "marc" && m.id !== "c-groupe-carte" && m.status === "done"), 10_000);
  });

  it("une application à clé : le compte créé par le formulaire prend la place du lien", async () => {
    await conversation("c-cle");
    gate.nextKey = true;
    const id = await b.call<{ id: string }>("/apps/link", { toolkit: "sendgrid", resume: resume("c-cle", { app: "SendGrid" }) }).then((r) => r.data.id);
    assert.match(id, /^kl_/);
    // Le formulaire envoyé : le `kl_…` disparaît, le compte arrive.
    gate.accounts = [account({ id: "ca_sendgrid", toolkit: "sendgrid", alias: "SendGrid", status: "active", createdAt: Date.now() })];
    await until(async () => runsOf("orion-c-cle").length > 0, 10_000);
    assert.equal(runsOf("orion-c-cle")[0].input, "It's connected: SendGrid (SendGrid). You can continue.");
  });

  it("une reprise illisible n'empêche pas le lien", async () => {
    const res = await b.call<{ id: string }>("/apps/link", { toolkit: "gmail", resume: { conversationId: "" } });
    assert.equal(res.status, 200);
    assert.deepEqual(gate.links.at(-1)!.body, { toolkit: "gmail" });
    assert.equal(await stateOf(res.data.id), undefined);
  });
});

describe("un service qui ne relance pas (APPS_RESUME=off)", () => {
  it("ne l'annonce pas, et le lien se fait sans la conversation", async () => {
    await b.stop();
    await b.start({ APPS_RESUME: "off" });
    try {
      const { data } = await b.call("/health", undefined, null);
      assert.ok(data.features.includes("apps"));
      assert.ok(!data.features.includes("apps-resume"));
      assert.equal((await b.call("/apps/links/ca_1/resume", {})).status, 404);
      const res = await b.call("/apps/link", { toolkit: "gmail", resume: { conversationId: "c" } });
      assert.equal(res.status, 200);
      assert.deepEqual(gate.links.at(-1)!.body, { toolkit: "gmail" });
    } finally {
      await b.stop();
      await b.start();
    }
  });
});
