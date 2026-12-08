/**
 * Les boutons des notifications (actions.ts, ticket 8, étape 1), contre un faux APNs et le faux Hermes : ce que porte
 * la notification (`aps.category`, `action`), la réponse par `POST /orion/v1/push/action` avec la clé de l'appareil,
 * une seule fois, l'enregistrement `answer`, la notification de remplacement, et les refus (réglée ailleurs, expirée,
 * appareil déconnecté, « Autoriser » sur une demande que la notification ne décrit pas en entier).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";
import postgres from "postgres";
import { bench, everything, group, KEY, MEMBERS, until, userMessage, waitMessages, type Bench } from "./bench.ts";
import { startFakeApns, type FakeApns, type Pushed } from "./fake-apns.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));
const TOKEN = "c3".repeat(32);
const DEVICE = "sync-iphone-de-test";
const SERVER_KEY = "ors_cle_du_serveur_de_test_0123456789";
const MCP_TOKEN = "jeton-mcp-de-test-0123456789";

let b: Bench;
let apns: FakeApns;
let iphone: { id: string; key: string };
let mac: { id: string; key: string };
let compte: ReturnType<typeof createServer>;
let apnsEnv: Record<string, string>;

/** scripts/device-key.ts, sur la base du banc. */
function deviceKey(...args: string[]): string {
  return execFileSync(process.execPath, ["scripts/device-key.ts", ...args], { cwd: APP, env: { ...process.env, DATABASE_URL: b.database }, encoding: "utf8" });
}

function newKey(name: string): { id: string; key: string } {
  const out = deviceKey("add", name);
  return { id: /\((dev_[^)]+)\)/.exec(out)![1], key: out.trim().split("\n").pop()! };
}

async function json(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

before(async () => {
  // Un faux compte.orionspace.app, juste assez pour qu'un envoi soit retenu (sends.ts).
  compte = createServer(async (req, res) => {
    const reply = (data: unknown) => void res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "s1" }).end(JSON.stringify(data));
    if (req.headers.authorization !== `Bearer ${SERVER_KEY}`) return void res.writeHead(401).end();
    if (req.url !== "/api/connect/mcp") return void res.writeHead(204).end();
    const body = await json(req);
    if (body.method === "initialize") return reply({ jsonrpc: "2.0", id: body.id, result: { serverInfo: { name: "faux" } } });
    if (body.method === "notifications/initialized") return void res.writeHead(202).end();
    return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { results: [], error_count: 0 } }) }] } });
  });
  await new Promise<void>((resolve) => compte.listen(0, "127.0.0.1", resolve));
  const issuer = `http://127.0.0.1:${(compte.address() as AddressInfo).port}`;

  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const file = join(tmpdir(), `orion-apns-${randomUUID()}.p8`);
  writeFileSync(file, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  apns = await startFakeApns();
  apnsEnv = { APNS_KEY_FILE: file, APNS_KEY_ID: "ABC123DEFG", APNS_TEAM_ID: "ZZFMM59KZH", APNS_URL: apns.urls.production, APNS_SANDBOX_URL: apns.urls.sandbox };
  b = await bench({
    ...apnsEnv,
    HERMES_API_KEY: KEY,
    DEVICE_KNOWN_MS: "500",
    WATCH_POLL_MS: "200",
    WATCH_GRACE_MS: "600",
    ACCOUNT_ISSUER: issuer,
    ACCOUNT_SERVER_KEY: SERVER_KEY,
    ORION_MCP_TOKEN: MCP_TOKEN,
    SENDS_HOLD_MS: "8000",
  });
  iphone = newKey("iPhone de Julien");
  mac = newKey("MacBook de Julien");
  const sql = postgres(b.database, { max: 1, onnotice: () => {} });
  await sql`update devices set platform = 'mac' where id = ${mac.id}`;
  await sql`update devices set platform = 'ios' where id = ${iphone.id}`;
  await sql.end();
  assert.equal((await b.call("/push/register", { device: DEVICE, token: TOKEN, platform: "ios", caps: ["actions"] }, iphone.key)).status, 200);
  // La clé se relie à l'appareil à l'inscription ; le service relit l'appareil au plus tard 500 ms après.
  await sleep(600);
});
after(async () => {
  await b.close();
  await apns.close();
  compte.close();
});
beforeEach(async () => {
  apns.pushed.length = 0;
  await b.call("/presence", { device: "mac", foreground: false });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const act = (body: Record<string, unknown>, key = iphone.key) => b.call("/push/action", { device: DEVICE, ...body }, key);

/** Une réponse directe que mène un appareil : le run sur Hermes, puis le suivi par le service (watch.ts). */
async function direct(text: string) {
  const conversationId = randomUUID();
  const messageId = randomUUID();
  const run = await b.request<{ run_id: string }>("POST", "/v1/runs", { input: text, session_id: `s-${conversationId.slice(0, 8)}` }, iphone.key);
  assert.equal(run.status, 202);
  const runId = run.data.run_id;
  assert.equal((await b.call("/runs/watch", { conversationId, messageId, runId, agentName: "Orion" }, iphone.key)).status, 202);
  return { conversationId, messageId, runId };
}

/** La notification d'une demande (la première pour cette conversation). */
async function asking(conversationId: string): Promise<Pushed> {
  let found: Pushed | undefined;
  await until(() => Boolean((found = apns.pushed.find((p) => p.payload.conversationId === conversationId && p.payload.action))), 10_000, () => apns.pushed.map((p) => p.payload));
  return found!;
}

/** Les notifications de remplacement (sans son) d'une demande. */
const replaced = (id: string) => apns.pushed.filter((p) => p.headers["apns-collapse-id"] === id && p.payload.aps["interruption-level"] === "passive");

const answers = async () => (await everything(b)).filter((r) => r.kind === "answer");

describe("annoncer les boutons", () => {
  it("le service annonce push-actions avec les notifications", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("push"));
    assert.ok(data.features.includes("push-actions"));
  });
});

describe("un feu vert d'une réponse directe", () => {
  it("décrit en mots simples : la notification le dit, avec « Autoriser une fois » ; Hermes reçoit once une seule fois", async () => {
    const { conversationId, messageId } = await direct("nettoie le dossier des téléchargements");
    const p = await asking(conversationId);
    assert.equal(p.payload.aps.category, "ORION_APPROVAL");
    assert.equal(p.payload.aps.alert.title, "Orion is waiting for your go-ahead");
    assert.equal(p.payload.aps.alert.body, "Supprimer les fichiers temporaires du téléchargement");
    assert.equal(p.payload.aps.sound, "default");
    const { ref, kind, expiresAt } = p.payload.action;
    assert.match(ref, /^act_[0-9a-f]{32}$/);
    assert.equal(kind, "approval");
    assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 10 * 60_000);

    const done = await act({ ref, action: "approve" });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.deepEqual(done.data, { state: "done", text: "Go-ahead given" });
    const approvals = b.hermes.approvals.filter((a) => a.request_id && String(a.request_id) === answersKey(p));
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].choice, "once");
    assert.equal(approvals[0].execution_generation, 1);

    // L'enregistrement `answer`, pour que l'appareil qui mène la réponse règle sa carte.
    const [answer] = (await answers()).filter((r) => r.data.messageId === messageId);
    assert.ok(answer);
    assert.equal(answer.id, `${messageId}:${answersKey(p)}:1`);
    assert.equal(answer.parent, conversationId);
    assert.equal(answer.device, "orion-sync");
    assert.deepEqual(
      { choice: answer.data.choice, by: answer.data.by, device: answer.data.device, deviceName: answer.data.deviceName, via: answer.data.via, generation: answer.data.generation },
      { choice: "once", by: "device", device: iphone.id, deviceName: "iPhone de Julien", via: "lockscreen", generation: 1 },
    );

    // La notification remplacée : même identifiant, sans son, sans boutons.
    const id = String(p.headers["apns-collapse-id"]);
    await until(() => replaced(id).length === 1);
    const [r] = replaced(id);
    assert.equal(r.token, TOKEN);
    assert.equal(r.payload.aps.alert.body, "Go-ahead given");
    assert.equal(r.payload.aps.alert.title, "Orion");
    assert.equal(r.payload.aps.sound, undefined);
    assert.equal(r.payload.aps.category, undefined);
    assert.equal(r.payload.action, undefined);
    assert.equal(r.payload.conversationId, conversationId);

    // Un second toucher (l'iPad, ou le même bouton) : déjà réglé, Hermes n'est pas rappelé.
    const again = await act({ ref, action: "deny" });
    assert.equal(again.status, 409);
    assert.equal(again.data.error.code, "settled");
    assert.equal(again.data.error.message, "Already handled from your iPhone.");
    assert.equal(b.hermes.approvals.filter((a) => String(a.request_id) === answersKey(p)).length, 1);
  });

  it("une commande : « Refuser » seul ; « Autoriser » est refusé, « Refuser » passe", async () => {
    const { conversationId } = await direct("supprime le dossier d'essai");
    const p = await asking(conversationId);
    assert.equal(p.payload.aps.category, "ORION_APPROVAL_DENY_ONLY");
    // La commande ne passe pas par Apple.
    assert.equal(p.payload.aps.alert.body, "Open Orion to see what it wants to do.");
    assert.ok(!JSON.stringify(p.payload).includes("rm -rf"));
    const { ref } = p.payload.action;
    const approve = await act({ ref, action: "approve" });
    assert.equal(approve.status, 403);
    assert.equal(approve.data.error.code, "open_app");
    assert.equal(b.hermes.approvals.filter((a) => String(a.request_id) === answersKey(p)).length, 0);
    const deny = await act({ ref, action: "deny" });
    assert.equal(deny.status, 200);
    assert.equal(deny.data.text, "You declined");
    assert.equal(b.hermes.approvals.find((a) => String(a.request_id) === answersKey(p))?.choice, "deny");
    await until(() => replaced(String(p.headers["apns-collapse-id"])).length === 1);
    assert.equal(replaced(String(p.headers["apns-collapse-id"]))[0].payload.aps.alert.body, "You declined");
  });

  it("déjà réglée sur le Mac : « Déjà réglé depuis ton Mac. », sans rappeler Hermes", async () => {
    const { conversationId, runId } = await direct("nettoie encore");
    const p = await asking(conversationId);
    // Le Mac répond dans l'app, directement à Hermes, et écrit sa carte.
    const requestId = answersKey(p);
    assert.equal((await b.request("POST", `/v1/runs/${runId}/approval`, { request_id: requestId, execution_generation: 1, choice: "once" }, mac.key)).status, 200);
    const messageId = String(p.headers["apns-collapse-id"]).split(":")[0];
    const message = { id: messageId, role: "assistant", text: "", createdAt: Date.now(), status: "running", runId, approvals: [{ id: "a1", requestId, generation: 1, detail: "x", state: "answered", answer: "once" }] };
    await b.call("/changes", { device: "sync-mac", changes: [{ kind: "message", id: messageId, parent: conversationId, data: message, at: Date.now() }] }, mac.key);
    const before = b.hermes.approvals.length;
    const r = await act({ ref: p.payload.action.ref, action: "approve" });
    assert.equal(r.status, 409);
    assert.equal(r.data.error.message, "Already handled from your Mac.");
    assert.equal(b.hermes.approvals.length, before);
    assert.equal(replaced(String(p.headers["apns-collapse-id"])).length, 0);
  });
});

describe("une question", () => {
  it("un choix envoie à Hermes le libellé brut, « (Recommended) » compris", async () => {
    const { conversationId, messageId } = await direct("une question pour toi");
    const p = await asking(conversationId);
    assert.equal(p.payload.action.kind, "question");
    // Les choix tels qu'affichés ; pas encore de boutons (étape 2).
    assert.deepEqual(p.payload.action.choices, ["Saturday", "Sunday"]);
    assert.equal(p.payload.aps.category, undefined);
    assert.equal((await act({ ref: p.payload.action.ref, action: "choice", choice: 5 })).status, 400);
    const r = await act({ ref: p.payload.action.ref, action: "choice", choice: 0 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data, { state: "done", text: "Answer sent: Saturday", label: "Saturday" });
    const sent = b.hermes.answers.filter((a) => String(a.request_id) === answersKey(p));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].answer, "Saturday (Recommended)");
    const [answer] = (await answers()).filter((x) => x.data.messageId === messageId);
    assert.equal(answer.data.choice, "Saturday (Recommended)");
  });
});

describe("un groupe mené par le service", () => {
  it("« Autoriser une fois » : la carte dit qu'il a été donné depuis l'iPhone", async () => {
    const c = group();
    await turn(c, "@Léa nettoie le dossier d'essai");
    const p = await asking(c.id);
    assert.equal(p.payload.aps.category, "ORION_APPROVAL");
    assert.equal(p.payload.aps.alert.title, "Léa is waiting for your go-ahead");
    assert.equal(p.payload.aps.alert.subtitle, "Week-end");
    const r = await act({ ref: p.payload.action.ref, action: "approve" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const list = await waitMessages(b, c.id, (l) => l[1]?.approvals?.[0]?.state === "answered");
    assert.deepEqual(
      { ...list[1].approvals[0], id: undefined, requestId: undefined, detail: undefined },
      { id: undefined, requestId: undefined, generation: 1, detail: undefined, choices: ["once", "deny"], state: "answered", answer: "once", via: "lockscreen", deviceName: "iPhone de Julien" },
    );
    await waitMessages(b, c.id, (l) => l[1]?.status === "done" && /It's deleted/.test(l[1].text));
    assert.ok((await answers()).some((x) => x.data.messageId === list[1].id && x.parent === c.id));
    const id = String(p.headers["apns-collapse-id"]);
    await until(() => replaced(id).length === 1);
    assert.equal(replaced(id)[0].payload.aps.alert.title, "Léa");
    assert.equal(replaced(id)[0].payload.aps.alert.subtitle, "Week-end");
  });

  it("une commande : « Refuser » seul, et l'agent apprend le refus", async () => {
    const c = group();
    await turn(c, "@Léa supprime le dossier d'essai");
    const p = await asking(c.id);
    assert.equal(p.payload.aps.category, "ORION_APPROVAL_DENY_ONLY");
    assert.equal((await act({ ref: p.payload.action.ref, action: "approve" })).status, 403);
    assert.equal((await act({ ref: p.payload.action.ref, action: "deny" })).status, 200);
    const list = await waitMessages(b, c.id, (l) => l[1]?.status === "done");
    assert.equal(list[1].approvals[0].answer, "deny");
    assert.match(list[1].text, /Nothing deleted\./);
  });
});

describe("un envoi retenu", () => {
  const mcp = (body: string) =>
    fetch(`${b.root}/mcp/apps`, { method: "POST", headers: { Authorization: `Bearer ${MCP_TOKEN}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body }).then((r) => r.text());
  const call = JSON.stringify({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "COMPOSIO_MULTI_EXECUTE_TOOL", arguments: { tools: [{ tool_slug: "GMAIL_SEND_EMAIL", account: "moi@exemple.fr", arguments: { recipient_email: "rh@hexa.com", subject: "Candidature", body: "Bonjour" } }] } },
  });

  it("n'a que « Ne pas envoyer » : rien ne part, et l'agent le sait", async () => {
    const answer = mcp(call);
    let p: Pushed | undefined;
    await until(() => Boolean((p = apns.pushed.find((x) => String(x.headers["apns-collapse-id"]).startsWith("send-")))), 10_000);
    assert.equal(p!.payload.aps.category, "ORION_HOLD");
    assert.equal(p!.payload.action.kind, "hold");
    const { ref } = p!.payload.action;
    for (const action of ["approve", "choice"]) assert.equal((await act({ ref, action, choice: 0 })).status, 400, action);
    const r = await act({ ref, action: "deny" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.text, "You declined: nothing went out.");
    assert.match(await answer, /Nothing went out: the user declined this send/);
    assert.equal((await act({ ref, action: "deny" })).status, 409);
  });
});

describe("les refus", () => {
  it("une demande invalide, une référence inconnue, l'appareil d'une autre clé", async () => {
    assert.equal((await act({ ref: "act_x", action: "peut-être" })).status, 400);
    assert.equal((await act({ ref: "act_x", action: "reply", text: "" })).status, 400);
    assert.equal((await act({ ref: "act_x", action: "reply", text: "x".repeat(4001) })).status, 400);
    const unknown = await act({ ref: "act_inconnue", action: "deny" });
    assert.equal(unknown.status, 410);
    assert.equal(unknown.data.error.message, "This request is no longer waiting for an answer.");
    // La clé du Mac ne répond pas pour l'iPhone ; la clé de Hermes non plus.
    assert.equal((await act({ ref: "act_inconnue", action: "deny" }, mac.key)).status, 403);
    assert.equal((await act({ ref: "act_inconnue", action: "deny" }, KEY)).status, 403);
    assert.equal((await act({ ref: "act_inconnue", action: "deny" }, null as unknown as string)).status, 401);
  });

  it("expirée : 410, et Hermes n'est pas appelé", async () => {
    await b.stop();
    await b.start({ PUSH_ACTION_TTL_MS: "800" });
    try {
      const { conversationId } = await direct("nettoie vite");
      const p = await asking(conversationId);
      assert.ok(p.payload.action.expiresAt <= Date.now() + 800);
      await sleep(900);
      const r = await act({ ref: p.payload.action.ref, action: "approve" });
      assert.equal(r.status, 410);
      assert.equal(r.data.error.code, "expired");
      assert.equal(b.hermes.approvals.filter((a) => String(a.request_id) === answersKey(p)).length, 0);
    } finally {
      await b.stop();
      await b.start();
    }
  });

  it("un appareil déconnecté : 401, ses boutons ne marchent plus", async () => {
    const { conversationId } = await direct("nettoie tout");
    const p = await asking(conversationId);
    deviceKey("revoke", iphone.id);
    await sleep(600);
    const r = await act({ ref: p.payload.action.ref, action: "deny" });
    assert.equal(r.status, 401);
    assert.equal(b.hermes.approvals.filter((a) => String(a.request_id) === answersKey(p)).length, 0);
  });
});

/** Le `prompt_id` de la demande annoncée : l'identifiant de la notification est `<message>:<prompt_id>`. */
function answersKey(p: Pushed): string {
  return String(p.headers["apns-collapse-id"]).split(":").slice(1).join(":") || p.payload.action.ref;
}

/** Confie un message de groupe au service, avec les membres du banc. */
function turn(conversation: ReturnType<typeof group>, text: string) {
  return b.call("/groups/turn", { conversation, user: userMessage(text), members: MEMBERS, addressed: ["lea"], payload: { images: [], documents: [] } });
}
