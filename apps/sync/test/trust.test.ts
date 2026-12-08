/**
 * Les niveaux de confiance (`src/trust.ts`, ticket 7) : chaque case du tableau, les autorisations exactes, le niveau
 * relu à chaque décision ; puis le service avec un faux compte.orionspace.app et le faux Hermes : les cartes de lecture
 * et de modification (`access.ts`), les approbations de Hermes réglées par le niveau (`watch.ts`, `groups.ts`), un envoi
 * en « Me laisser faire », et le journal (`journal.ts`) avec son export.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { classify, fieldsOf, toolWords } from "../src/access.ts";
import { approvalDetail, commandWord, grantOf, levelValue, verdict, type ActionClass, type Grant, type TrustLevel } from "../src/trust.ts";
import { bench, everything, group, KEY, MEMBERS, until, userMessage, waitMessages, type Bench } from "./bench.ts";

const SERVER_KEY = "ors_cle_du_serveur_de_test_0123456789";
const MCP_TOKEN = "jeton-mcp-de-test-assez-long-0123456789";

// ---------------------------------------------------------------- Le tableau

describe("le tableau des niveaux", () => {
  const LEVELS: TrustLevel[] = ["ask", "read", "sends", "full"];
  const expected: Record<ActionClass, Record<TrustLevel, "allow" | "ask">> = {
    "app.read": { ask: "ask", read: "allow", sends: "allow", full: "allow" },
    "app.write": { ask: "ask", read: "ask", sends: "allow", full: "allow" },
    "app.send": { ask: "ask", read: "ask", sends: "ask", full: "allow" },
    "agent.approval": { ask: "ask", read: "ask", sends: "allow", full: "allow" },
    "vault.payment": { ask: "ask", read: "ask", sends: "ask", full: "ask" },
    "device.write": { ask: "ask", read: "ask", sends: "allow", full: "allow" },
  };
  for (const [action, row] of Object.entries(expected) as [ActionClass, Record<TrustLevel, "allow" | "ask">][]) {
    it(action, () => {
      for (const level of LEVELS) {
        const d = verdict(action, level, [], { toolkit: "gmail", tool: "GMAIL_FETCH_EMAILS", account: "Perso", command: "rm -rf /tmp/x" });
        assert.equal(d.verdict, row[level], `${action} en ${level}`);
        if (d.verdict === "allow") assert.equal(d.rule, `level:${level}`);
      }
    });
  }

  it("une valeur inconnue vaut « Me demander » ; absente, rien (le défaut : « Lire sans demander »)", () => {
    assert.equal(levelValue("tout"), "ask");
    assert.equal(levelValue(3), "ask");
    assert.equal(levelValue(undefined), undefined);
    assert.equal(levelValue(null), undefined);
    assert.equal(levelValue("sends"), "sends");
  });
});

describe("les autorisations exactes", () => {
  const grant = (data: Partial<Grant>): Grant => grantOf(data.id ?? "g_1", { scope: "agent", agentId: "lea", label: "x", createdAt: 1, ...data })!;
  const draft = grant({ type: "app_tool", toolkit: "gmail", tool: "GMAIL_CREATE_EMAIL_DRAFT", account: "Perso" });

  it("un outil sur un compte : le même passe, sur un autre compte non", () => {
    assert.equal(verdict("app.write", "read", [draft], { toolkit: "gmail", tool: "GMAIL_CREATE_EMAIL_DRAFT", account: "perso" }).verdict, "allow");
    assert.equal(verdict("app.write", "read", [draft], { toolkit: "gmail", tool: "GMAIL_CREATE_EMAIL_DRAFT", account: "Travail" }).verdict, "ask");
    assert.equal(verdict("app.write", "read", [draft], { toolkit: "gmail", tool: "GMAIL_DELETE_DRAFT", account: "Perso" }).verdict, "ask");
    assert.equal(verdict("app.write", "ask", [draft], { toolkit: "gmail", tool: "GMAIL_CREATE_EMAIL_DRAFT", account: "Perso" }).rule, `grant:${draft.id}`);
  });

  it("la lecture d'une application sur un compte, en « Me demander »", () => {
    const read = grant({ id: "g_2", type: "app_read", toolkit: "gmail", account: "Perso" });
    assert.equal(verdict("app.read", "ask", [read], { toolkit: "gmail", tool: "GMAIL_FETCH_EMAILS", account: "Perso" }).verdict, "allow");
    assert.equal(verdict("app.read", "ask", [read], { toolkit: "gmail", tool: "GMAIL_FETCH_EMAILS", account: "Travail" }).verdict, "ask");
    assert.equal(verdict("app.write", "ask", [read], { toolkit: "gmail", tool: "GMAIL_CREATE_EMAIL_DRAFT", account: "Perso" }).verdict, "ask", "lire n'est pas modifier");
  });

  it("une commande à l'identique : un caractère de différence demande", () => {
    const command = grant({ id: "g_3", type: "agent_command", command: "rm -rf /tmp/essai" });
    assert.equal(verdict("agent.approval", "read", [command], { command: "rm -rf /tmp/essai" }).verdict, "allow");
    assert.equal(verdict("agent.approval", "read", [command], { command: "rm -rf /tmp/essai2" }).verdict, "ask");
    assert.equal(verdict("agent.approval", "read", [command], { command: "rm -rf /tmp/essa" }).verdict, "ask");
  });

  it("jamais pour un envoi ni un paiement ; une fiche illisible ne vaut rien", () => {
    assert.equal(grantOf("g", { scope: "agent", agentId: "lea", type: "app_send", toolkit: "gmail", tool: "GMAIL_SEND_EMAIL", label: "x" }), null);
    assert.equal(grantOf("g", { scope: "conversation", agentId: "lea", type: "app_read", toolkit: "gmail", label: "x" }), null, "sans conversation");
    assert.equal(grantOf("g", { scope: "agent", type: "app_read", toolkit: "gmail", label: "x" }), null, "sans agent");
    const send = grant({ id: "g_4", type: "app_tool", toolkit: "gmail", tool: "GMAIL_SEND_EMAIL", account: "Perso" });
    assert.equal(verdict("app.send", "read", [send], { toolkit: "gmail", tool: "GMAIL_SEND_EMAIL", account: "Perso" }).verdict, "ask");
    assert.equal(verdict("vault.payment", "full", [], {}).verdict, "ask");
  });

  it("le texte d'une demande de Hermes, comme les apps le gardent ; le journal n'en garde que le programme", () => {
    assert.equal(approvalDetail({ command: "rm -rf /tmp/essai", description: "recursive delete" }), "rm -rf /tmp/essai");
    assert.equal(approvalDetail({ description: "Supprimer les fichiers" }), "Supprimer les fichiers");
    assert.equal(commandWord("/usr/bin/rm -rf /tmp/essai"), "rm");
    assert.equal(commandWord("Supprimer les fichiers"), "Supprimer");
    assert.equal(commandWord("$(curl x)"), "");
  });
});

describe("lire, modifier, envoyer", () => {
  it("classe les outils de Composio ; un outil inconnu est une modification", () => {
    for (const slug of ["GMAIL_FETCH_EMAILS", "GMAIL_LIST_THREADS", "GOOGLECALENDAR_EVENTS_LIST", "GOOGLECALENDAR_FIND_EVENT", "GOOGLEDRIVE_DOWNLOAD_FILE", "NOTION_SEARCH", "GITHUB_GET_A_REPOSITORY", "SLACK_FETCH_CONVERSATION_HISTORY"]) assert.equal(classify(slug), "read", slug);
    for (const slug of ["GMAIL_CREATE_EMAIL_DRAFT", "GMAIL_MOVE_TO_TRASH", "GMAIL_ADD_LABEL_TO_EMAIL", "GOOGLECALENDAR_CREATE_EVENT", "GOOGLECALENDAR_QUICK_ADD", "NOTION_UPDATE_PAGE", "LINEAR_DO_SOMETHING", "GOOGLEDRIVE_LIST_AND_DELETE_FILES"]) assert.equal(classify(slug), "write", slug);
    for (const slug of ["GMAIL_SEND_EMAIL", "GMAIL_REPLY_TO_THREAD", "SLACK_CHAT_POST_MESSAGE"]) assert.equal(classify(slug), "send", slug);
  });

  it("en mots simples : pour la carte et pour le journal", () => {
    assert.deepEqual(toolWords("GMAIL_FETCH_EMAILS"), { label: "Lire tes e-mails", done: "a lu tes e-mails" });
    assert.deepEqual(toolWords("GOOGLECALENDAR_CREATE_EVENT"), { label: "Créer un événement", done: "a créé un événement" });
    assert.deepEqual(toolWords("GMAIL_CREATE_EMAIL_DRAFT"), { label: "Créer un e-mail", done: "a créé un e-mail" });
    assert.deepEqual(toolWords("LINEAR_DO_SOMETHING"), { label: "Modifier quelque chose dans Linear", done: "a modifié quelque chose dans Linear" });
    assert.deepEqual(fieldsOf({ summary: "Dîner", start_datetime: "2026-11-12T20:00", attendees: ["paul@exemple.fr", { email: "julie@exemple.fr" }], description: "un long texte" }), [
      { label: "Titre", value: "Dîner" },
      { label: "Date", value: "2026-11-12T20:00" },
      { label: "Avec", value: "paul@exemple.fr, julie@exemple.fr" },
    ]);
  });
});

// ---------------------------------------------------------------- Le service

const forwarded: string[] = [];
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
    if (body.params?.name === "COMPOSIO_SEARCH_TOOLS" || !Array.isArray(body.params?.arguments?.tools)) {
      return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { toolkit_connection_statuses: [] } }) }] } });
    }
    const slugs = body.params.arguments.tools.map((t: { tool_slug: string; account?: string }) => `${t.tool_slug}@${t.account ?? ""}`);
    forwarded.push(slugs.join("+"));
    return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { results: slugs.map(() => ({ response: { successful: true } })), error_count: 0 } }) }] } });
  });
  await new Promise<void>((resolve) => compte.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(compte.address() as AddressInfo).port}`;
});
after(() => compte.close());

const fetchMails = (account = "Perso") => ({ tool_slug: "GMAIL_FETCH_EMAILS", account, arguments: { query: "is:unread" } });
const draft = (account = "Perso") => ({ tool_slug: "GMAIL_CREATE_EMAIL_DRAFT", account, arguments: { recipient_email: "syndic@exemple.fr", subject: "Fuite", body: "Bonjour…" } });
const sendMail = { tool_slug: "GMAIL_SEND_EMAIL", account: "Perso", arguments: { recipient_email: "syndic@exemple.fr", subject: "Fuite", body: "Bonjour, il y a une fuite." } };

describe("le service : les niveaux, les cartes, le journal", () => {
  let b: Bench;
  const device = "mac-de-sophie";
  const write = (changes: unknown[]) => b.call("/changes", { device, changes });
  before(async () => {
    b = await bench({ HERMES_API_KEY: KEY, ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY, ORION_MCP_TOKEN: MCP_TOKEN, ACCESS_HOLD_MS: "3000", SENDS_HOLD_MS: "3000", SENDS_UNDO_MS: "800", WATCH_POLL_MS: "200", WATCH_GRACE_MS: "300" });
    const now = Date.now();
    await write([
      { kind: "agent", id: "orion", data: { name: "Orion", role: "", instructions: "", color: "violet", master: true, createdAt: 1, updatedAt: 1 }, at: 1 },
      { kind: "agent", id: "lea", data: { name: "Léa", role: "Compta", instructions: "", color: "blue", trust: "read", createdAt: now, updatedAt: now }, at: now },
      { kind: "agent", id: "marc", data: { name: "Marc", role: "Voyages", instructions: "", color: "green", createdAt: now, updatedAt: now }, at: now },
    ]);
  });
  after(() => b.close());

  /** Une conversation directe, la réponse de l'agent en cours (l'appelant du relais). */
  async function conversation(agentId: string, trust?: string) {
    const id = randomUUID();
    const replyId = randomUUID();
    const now = Date.now();
    const meta = { kind: "direct", title: `Avec ${agentId}`, agentIds: [agentId], sessionId: `s-${id.slice(0, 8)}`, createdAt: now, updatedAt: now };
    await write([
      { kind: "conversation", id, data: { ...meta, ...(trust ? { trust } : {}) }, at: now },
      { kind: "message", id: randomUUID(), parent: id, data: { role: "user", text: "Résume mes mails", createdAt: now - 2000 }, at: now },
      { kind: "message", id: replyId, parent: id, data: { role: "assistant", agentId, text: "", createdAt: now - 1000, status: "running" }, at: now },
    ]);
    return {
      id,
      replyId,
      setTrust: (level: string | null) => write([{ kind: "conversation", id, data: { ...meta, ...(level ? { trust: level } : {}), updatedAt: Date.now() }, at: Date.now() }]),
      done: () => write([{ kind: "message", id: replyId, parent: id, data: { role: "assistant", agentId, text: "Fait.", createdAt: now - 1000, status: "done" }, at: Date.now() }]),
    };
  }

  const apps = (tools: unknown[], rpc = 7) =>
    fetch(`${b.root}/mcp/apps`, {
      method: "POST",
      headers: { Authorization: `Bearer ${MCP_TOKEN}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpc, method: "tools/call", params: { name: "COMPOSIO_MULTI_EXECUTE_TOOL", arguments: { tools } } }),
    }).then((r) => r.text());

  const latest = async (kind: string) => {
    const last = new Map<string, any>();
    for (const c of (await everything(b)).filter((c) => c.kind === kind)) {
      if (c.data) last.set(c.id, c.data);
      else last.delete(c.id);
    }
    return [...last].map(([id, d]) => ({ id, ...d }));
  };
  const pendingAccess = async () => {
    let found: any;
    await until(async () => (found = (await latest("access")).find((a) => a.state === "pending")) !== undefined, 5000);
    return found;
  };
  const journal = async (query = "") => (await b.call<{ entries: any[]; more: boolean }>(`/journal${query}`)).data.entries;

  it("le service l'annonce", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("trust"));
  });

  it("Léa à « Lire sans demander » : la lecture passe, sans carte ; le journal le dit", async () => {
    const c = await conversation("lea");
    const before = forwarded.length;
    const text = await apps([fetchMails()]);
    assert.match(text, /successful/);
    assert.deepEqual(forwarded.slice(before), ["GMAIL_FETCH_EMAILS@Perso"]);
    assert.equal((await latest("access")).length, 0);
    await until(async () => (await journal("?agent=lea")).some((e) => e.action === "read"), 3000);
    const [read] = (await journal("?agent=lea")).filter((e) => e.action === "read");
    assert.equal(read.summary, "a lu tes e-mails (Gmail « Perso »)");
    assert.equal(read.decision, "auto");
    assert.equal(read.rule, "level:read");
    assert.equal(read.agentName, "Léa");
    assert.equal(read.conversationTitle, "Avec lea");
    await c.done();
  });

  it("un brouillon : la carte de modification ; « Toujours » : le suivant passe seul, avec « ton autorisation »", async () => {
    const c = await conversation("lea");
    const before = forwarded.length;
    const first = apps([draft()]);
    const card = await pendingAccess();
    assert.equal(card.kind, "write");
    assert.equal(card.agentName, "Léa");
    assert.equal(card.messageId, c.replyId);
    assert.equal(card.summary, "créer un e-mail");
    assert.equal(card.appName, "Gmail");
    assert.equal(card.account, "Perso");
    assert.deepEqual(card.choices, ["once", "conversation", "always", "deny"]);
    assert.deepEqual(card.actions[0].fields, [
      { label: "Titre", value: "Fuite" },
      { label: "Avec", value: "syndic@exemple.fr" },
    ]);
    assert.equal(forwarded.length, before, "rien n'est fait avant la réponse");
    const answered = await b.call(`/access/${card.id}`, { decision: "always" });
    assert.equal(answered.status, 200);
    assert.match(await first, /successful/);
    assert.deepEqual(forwarded.slice(before), ["GMAIL_CREATE_EMAIL_DRAFT@Perso"]);
    const grants = await latest("grant");
    assert.equal(grants.length, 1);
    assert.equal(grants[0].scope, "agent");
    assert.equal(grants[0].agentId, "lea");
    assert.equal(grants[0].tool, "GMAIL_CREATE_EMAIL_DRAFT");
    assert.equal(grants[0].label, "Créer un e-mail dans Gmail « Perso »");
    assert.equal((await b.call(`/access/${card.id}`, { decision: "once" })).status, 409, "pas deux fois");

    // Le suivant passe seul.
    assert.match(await apps([draft()]), /successful/);
    assert.equal(forwarded.length, before + 2);
    await until(async () => (await journal("?agent=lea")).some((e) => e.rule === `grant:${grants[0].id}`), 3000);
    const auto = (await journal("?agent=lea")).find((e) => e.rule === `grant:${grants[0].id}`);
    assert.equal(auto.decision, "auto");
    assert.equal(auto.detail.ruleLabel, "Créer un e-mail dans Gmail « Perso »");

    // Le même brouillon sur l'autre compte : la carte revient.
    const other = apps([draft("Travail")]);
    const again = await pendingAccess();
    assert.equal(again.account, "Travail");
    await b.call(`/access/${again.id}`, { decision: "deny" });
    assert.match(await other, /Rien n'a été fait : l'utilisateur a refusé/);
    assert.equal(forwarded.length, before + 2, "refusé : rien n'est fait");
    await until(async () => (await journal("?agent=lea")).some((e) => e.decision === "denied"), 3000);
    const denied = (await journal("?agent=lea")).find((e) => e.decision === "denied");
    assert.equal(denied.summary, "voulait créer un e-mail (Gmail « Travail »)");

    // Retirée (sur l'iPhone) : la demande suivante montre la carte.
    await b.call("/changes", { device: "iphone-de-sophie", changes: [{ kind: "grant", id: grants[0].id, parent: "lea", data: null, at: Date.now() + 1000 }] });
    const removed = apps([draft()]);
    const back = await pendingAccess();
    await b.call(`/access/${back.id}`, { decision: "once" });
    assert.match(await removed, /successful/);
    assert.equal((await latest("grant")).length, 0, "« Une fois » n'écrit rien");
    await until(async () => (await journal()).some((e) => e.area === "settings" && /retiré l'autorisation/.test(e.summary)), 3000);
    await c.done();
  });

  it("sans réponse à temps : rien n'est fait, l'agent le sait", async () => {
    const c = await conversation("lea");
    const before = forwarded.length;
    const text = await apps([{ tool_slug: "GOOGLECALENDAR_CREATE_EVENT", account: "Perso", arguments: { summary: "Dîner" } }]);
    assert.match(text, /n'a pas répondu à temps/);
    assert.equal(forwarded.length, before);
    assert.ok((await latest("access")).some((a) => a.state === "expired"));
    await c.done();
  });

  it("« Me demander » : la lecture demande ; « pour cette conversation » vaut pour la suite de celle-ci seulement", async () => {
    const c = await conversation("marc", "ask");
    const first = apps([fetchMails()]);
    const card = await pendingAccess();
    assert.equal(card.kind, "read");
    assert.equal(card.summary, "lire tes e-mails");
    await b.call(`/access/${card.id}`, { decision: "conversation" });
    assert.match(await first, /successful/);
    assert.match(await apps([fetchMails()]), /successful/, "la suite de la conversation passe");
    const [grant] = await latest("grant");
    assert.equal(grant.scope, "conversation");
    assert.equal(grant.conversationId, c.id);
    assert.equal(grant.type, "app_read");
    await c.done();
    // Une autre conversation avec Marc, à « Me demander » : la carte revient.
    const d = await conversation("marc", "ask");
    const other = apps([fetchMails()]);
    const again = await pendingAccess();
    await b.call(`/access/${again.id}`, { decision: "deny" });
    assert.match(await other, /refusé/);
    await d.done();
  });

  it("le niveau changé pendant la réponse vaut dès l'appel suivant ; une valeur inconnue vaut « Me demander »", async () => {
    const c = await conversation("lea", "full");
    assert.match(await apps([draft()]), /successful/, "« Me laisser faire » : la modification passe");
    await c.setTrust("ask");
    const next = apps([fetchMails()]);
    const card = await pendingAccess();
    assert.equal(card.kind, "read");
    await b.call(`/access/${card.id}`, { decision: "once" });
    await next;
    await c.setTrust("n'importe quoi");
    const odd = apps([fetchMails()]);
    const asked = await pendingAccess();
    await b.call(`/access/${asked.id}`, { decision: "deny" });
    await odd;
    await c.done();
  });

  it("personne en train de répondre : comme avant (la lecture et la modification passent)", async () => {
    const before = forwarded.length;
    assert.match(await apps([draft("Inconnu")]), /successful/);
    assert.equal(forwarded.length, before + 1);
  });

  it("« Me laisser faire » : un envoi part sans fenêtre, avec 10 secondes pour l'annuler", async () => {
    const c = await conversation("lea", "full");
    const before = forwarded.length;
    const answer = apps([sendMail]);
    let leaving: any;
    await until(async () => (leaving = (await latest("send")).find((s) => s.state === "leaving")) !== undefined, 5000);
    assert.deepEqual({ by: leaving.auto.by, reason: leaving.auto.reason }, { by: "level", reason: "level" });
    assert.equal(leaving.messageId, c.replyId);
    assert.match(await answer, /successful/);
    assert.deepEqual(forwarded.slice(before), ["GMAIL_SEND_EMAIL@Perso"]);
    await until(async () => (await journal("?agent=lea")).some((e) => e.action === "send"), 3000);
    const sent = (await journal("?agent=lea")).find((e) => e.action === "send");
    assert.equal(sent.summary, "a envoyé un mail à syndic@exemple.fr (Gmail « Perso »)");
    assert.equal(sent.rule, "level:full");
    await c.setTrust("sends");
    const held = apps([sendMail]);
    let pending: any;
    await until(async () => (pending = (await latest("send")).find((s) => s.state === "pending")) !== undefined, 5000);
    await b.call(`/sends/${pending.id}`, { decision: "cancel" });
    assert.match(await held, /Rien n'est parti/);
    await c.done();
  });

  it("une approbation de Hermes en « Seulement les envois » : réglée par le service, une seule fois, avec un `answer`", async () => {
    const c = await conversation("lea", "sends");
    const run = await b.request<{ run_id: string }>("POST", "/v1/runs", { input: "supprime le dossier", session_id: `s-${c.id.slice(0, 8)}` });
    const runId = run.data.run_id;
    assert.equal((await b.call("/runs/watch", { conversationId: c.id, messageId: c.replyId, runId, agentName: "Léa", agentId: "lea" })).status, 202);
    await until(() => b.hermes.approvals.some((a) => a.run === runId), 6000, () => b.logs());
    await new Promise((r) => setTimeout(r, 600));
    const mine = b.hermes.approvals.filter((a) => a.run === runId);
    assert.equal(mine.length, 1, "une seule réponse");
    assert.equal(mine[0].choice, "once", "jamais « always »");
    const [answer] = (await latest("answer")).filter((a) => a.messageId === c.replyId);
    assert.equal(answer.by, "trust");
    assert.equal(answer.rule, "level:sends");
    assert.equal(answer.label, "Me demander seulement pour les envois");
    await until(async () => (await journal("?agent=lea")).some((e) => e.area === "agent"), 3000);
    const line = (await journal("?agent=lea")).find((e) => e.area === "agent");
    assert.equal(line.summary, "a fait une action sur son ordinateur (« rm »)");
    assert.equal(line.decision, "auto");
    assert.doesNotMatch(JSON.stringify(line), /tmp\/essai/, "jamais la commande entière");
    await c.done();
  });

  it("« Toujours autoriser exactement cette commande » : la même passe pour cet agent, pas pour un autre", async () => {
    const at = Date.now();
    await write([{ kind: "grant", id: "g_cmd", parent: "lea", data: { scope: "agent", agentId: "lea", type: "agent_command", command: "rm -rf /tmp/essai", label: "Commande sur son ordinateur", createdAt: at }, at }]);
    const c = await conversation("lea");
    const run = await b.request<{ run_id: string }>("POST", "/v1/runs", { input: "supprime le dossier", session_id: `s-${c.id.slice(0, 8)}` });
    await b.call("/runs/watch", { conversationId: c.id, messageId: c.replyId, runId: run.data.run_id, agentName: "Léa", agentId: "lea" });
    await until(() => b.hermes.approvals.some((a) => a.run === run.data.run_id), 6000);
    const [answer] = (await latest("answer")).filter((a) => a.messageId === c.replyId);
    assert.equal(answer.by, "grant");
    assert.equal(answer.rule, "grant:g_cmd");
    await c.done();

    // Marc, sans autorisation, à « Lire sans demander » : la demande attend l'utilisateur.
    const d = await conversation("marc");
    const other = await b.request<{ run_id: string }>("POST", "/v1/runs", { input: "supprime le dossier", session_id: `s-${d.id.slice(0, 8)}` });
    await b.call("/runs/watch", { conversationId: d.id, messageId: d.replyId, runId: other.data.run_id, agentName: "Marc", agentId: "marc" });
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(b.hermes.approvals.filter((a) => a.run === other.data.run_id).length, 0, "pas pour un autre agent");
    await b.request("POST", `/v1/runs/${other.data.run_id}/approval`, { request_id: "x", execution_generation: 1, choice: "deny" });
    await d.done();
  });

  it("une question n'est jamais réglée par un niveau, même « Me laisser faire »", async () => {
    const c = await conversation("lea", "full");
    const run = await b.request<{ run_id: string }>("POST", "/v1/runs", { input: "une question", session_id: `s-${c.id.slice(0, 8)}` });
    await b.call("/runs/watch", { conversationId: c.id, messageId: c.replyId, runId: run.data.run_id, agentName: "Léa", agentId: "lea" });
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(b.hermes.answers.filter((a) => a.run === run.data.run_id).length, 0);
    await b.request("POST", `/v1/runs/${run.data.run_id}/stop`, {});
    await c.done();
  });

  it("dans un groupe : le niveau du groupe vaut pour ses membres, et l'approbation se règle seule", async () => {
    const conversation = group({ trust: "sends" });
    await write([{ kind: "conversation", id: conversation.id, data: conversation, at: Date.now() }]);
    assert.equal((await b.call("/groups/turn", { conversation, user: userMessage("@Léa supprime le dossier"), members: MEMBERS, addressed: ["lea"], payload: { images: [], documents: [] } })).status, 202);
    const list = await waitMessages(b, conversation.id, (l) => l.some((m) => m.role === "assistant" && m.status === "done"), 20_000);
    const reply = list.find((m) => m.role === "assistant" && m.approvals?.length);
    assert.ok(reply, JSON.stringify(list));
    assert.equal(reply.approvals[0].state, "answered");
    assert.equal(reply.approvals[0].answer, "once");
    assert.equal(reply.approvals[0].by, "trust");
    assert.equal(reply.approvals[0].label, "Me demander seulement pour les envois");
  });

  it("le journal : un réglage changé, les filtres, l'export (UTF-8, `;`) et « Effacer »", async () => {
    const now = Date.now();
    await write([{ kind: "agent", id: "marc", data: { name: "Marc", role: "Voyages", instructions: "", color: "green", trust: "ask", createdAt: now, updatedAt: now + 5000 }, at: now + 5000 }]);
    // Celui de Marc : un test d'avant peut écrire le sien (le niveau d'un groupe) un peu plus tard.
    const marc = (e: any) => e.action === "level" && e.agentId === "marc";
    await until(async () => (await journal()).some(marc), 3000);
    const level = (await journal()).find(marc);
    assert.equal(level.summary, "Tu as passé Marc à « Me demander avant d'agir »");
    assert.equal(level.agentId, "marc");
    const page = await b.call<{ entries: any[]; more: boolean }>("/journal?limit=2");
    assert.equal(page.data.entries.length, 2);
    assert.equal(page.data.more, true);
    const next = await b.call<{ entries: any[] }>(`/journal?limit=2&before=${page.data.entries[1].id}`);
    assert.ok(next.data.entries.every((e: any) => e.id < page.data.entries[1].id));
    const csv = await fetch(`${b.url}/journal.csv?from=${now - 3600_000}&to=${Date.now() + 60_000}`, { headers: { Authorization: `Bearer ${KEY}` } });
    assert.equal(csv.headers.get("content-type"), "text/csv; charset=utf-8");
    const bytes = new Uint8Array(await csv.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf], "l'indicateur UTF-8");
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    assert.match(text, /^﻿Date;Agent;Conversation;Domaine;Action;Décision;Règle;Appareil;Détail\r\n/);
    assert.match(text, /Léa;Avec lea;Applications;Lecture : a lu tes e-mails \(Gmail « Perso »\);Seul;Lire sans demander/);
    assert.match(text, /Marc;;Réglages;Niveau : Tu as passé Marc à « Me demander avant d'agir »;Changé;Me demander avant d'agir/);
    assert.doesNotMatch(text, /Bonjour, il y a une fuite/, "jamais le corps d'un message");
    assert.equal((await b.request("DELETE", "/orion/v1/journal")).status, 204);
    assert.equal((await journal()).length, 0);
  });
});
