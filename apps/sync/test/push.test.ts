/**
 * Les notifications (push.ts) et le suivi des runs lancés par les appareils (watch.ts), contre un faux APNs : ce qui
 * part, signé comment, vers quel environnement, et quand rien ne part (Orion au premier plan quelque part).
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, verify, type KeyObject } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { bench, everything, group, KEY, turn, until, userMessage, waitMessages, type Bench } from "./bench.ts";
import { startFakeApns, type FakeApns } from "./fake-apns.ts";

const TEAM = "ZZFMM59KZH";
const KEY_ID = "ABC123DEFG";
const TOPIC = "io.github.thanhtran0302.orion";
const TOKEN = "a1".repeat(32);

let b: Bench;
let apns: FakeApns;
let publicKey: KeyObject;

before(async () => {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  publicKey = pair.publicKey;
  const file = join(tmpdir(), `orion-apns-${randomUUID()}.p8`);
  writeFileSync(file, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  apns = await startFakeApns();
  b = await bench({
    APNS_KEY_FILE: file,
    APNS_KEY_ID: KEY_ID,
    APNS_TEAM_ID: TEAM,
    APNS_URL: apns.urls.production,
    APNS_SANDBOX_URL: apns.urls.sandbox,
    WATCH_POLL_MS: "200",
    WATCH_GRACE_MS: "600",
  });
  assert.equal((await b.call("/push/register", { device: "iphone", token: TOKEN, platform: "ios" })).status, 200);
});
after(async () => {
  await b.close();
  await apns.close();
});
beforeEach(async () => {
  apns.pushed.length = 0;
  apns.reply = () => ({ status: 200 });
  await b.call("/presence", { device: "mac", foreground: false });
});

const pushedFor = (conversationId: string) => apns.pushed.filter((p) => p.payload.conversationId === conversationId);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("s'enregistrer", () => {
  it("le service annonce les notifications et le suivi des runs", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("push"));
    assert.ok(data.features.includes("watch"));
  });

  it("refuse un jeton qui n'en est pas un", async () => {
    assert.equal((await b.call("/push/register", { device: "iphone", token: "pas-un-jeton", platform: "ios" })).status, 400);
    assert.equal((await b.call("/push/register", { device: "", token: TOKEN, platform: "ios" })).status, 400);
    assert.equal((await b.call("/presence", { device: "mac", foreground: "oui" })).status, 400);
  });
});

describe("les groupes", () => {
  it("la réponse du groupe part vers l'iPhone, signée par la clé APNs", async () => {
    const c = group();
    await turn(b, c, userMessage("Quel budget pour un voyage à Lyon ?"));
    const [, reply] = await waitMessages(b, c.id, (l) => l[1]?.status === "done");
    await until(() => pushedFor(c.id).length === 1);
    const [p] = pushedFor(c.id);

    assert.equal(p.environment, "production");
    assert.equal(p.token, TOKEN);
    assert.equal(p.headers[":method"], "POST");
    assert.equal(p.headers["apns-topic"], TOPIC);
    assert.equal(p.headers["apns-push-type"], "alert");
    assert.equal(p.headers["apns-collapse-id"], reply.id);
    assert.deepEqual(p.payload.aps.alert, { title: "Léa", subtitle: "Week-end", body: "Reply with the group's input to “Quel budget pour un voyage à Lyon ?”." });
    assert.equal(p.payload.aps["thread-id"], c.id);

    // Le jeton d'APNs : un JWT ES256 signé par la clé, avec l'équipe et l'identifiant de la clé.
    const jwt = String(p.headers.authorization).replace(/^bearer /, "");
    const [header, claims, signature] = jwt.split(".");
    assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "ES256", kid: KEY_ID });
    assert.equal(JSON.parse(Buffer.from(claims, "base64url").toString()).iss, TEAM);
    assert.ok(verify("sha256", Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
  });

  it("un feu vert attendu part aussi, une seule fois", async () => {
    const c = group();
    await turn(b, c, userMessage("@Léa supprime le dossier d'essai"), ["lea"]);
    const list = await waitMessages(b, c.id, (l) => l[1]?.approvals?.[0]?.state === "pending");
    await until(() => pushedFor(c.id).length === 1);
    assert.equal(pushedFor(c.id)[0].payload.aps.alert.title, "Léa is waiting for your go-ahead");
    // La commande est technique : la notification ne la montre pas.
    assert.equal(pushedFor(c.id)[0].payload.aps.alert.body, "Open Orion to see what it wants to do.");
    await b.call("/groups/approve", { conversationId: c.id, messageId: list[1].id, approvalId: list[1].approvals[0].id, choice: "once" });
    await waitMessages(b, c.id, (l) => l[1]?.status === "done");
    await until(() => pushedFor(c.id).length === 2);
    assert.deepEqual(
      pushedFor(c.id).map((p) => p.payload.aps.alert.title),
      ["Léa is waiting for your go-ahead", "Léa"],
    );
  });

  it("rien ne part quand Orion est au premier plan sur un appareil", async () => {
    await b.call("/presence", { device: "mac", foreground: true });
    const c = group();
    await turn(b, c, userMessage("Tu as un conseil ?"));
    await waitMessages(b, c.id, (l) => l[1]?.status === "done");
    await sleep(500);
    assert.equal(pushedFor(c.id).length, 0);
  });

  it("personne ne répond : pas de notification", async () => {
    const c = group();
    await turn(b, c, userMessage("Merci !"));
    await waitMessages(b, c.id, (l) => l[0]?.triage?.state === "done");
    await sleep(500);
    assert.equal(pushedFor(c.id).length, 0);
  });
});

describe("les environnements d'Apple", () => {
  it("un jeton de sandbox : production d'abord, puis sandbox, retenu pour la suite", async () => {
    const sandboxToken = "b2".repeat(32);
    await b.call("/push/register", { device: "ipad", token: sandboxToken, platform: "ios" });
    const tried: string[] = [];
    apns.reply = (environment, token) => {
      if (token === sandboxToken) tried.push(environment);
      return token === sandboxToken && environment === "production" ? { status: 400, reason: "BadDeviceToken" } : { status: 200 };
    };
    for (const text of ["Tu as un conseil ?", "Et un autre ?"]) {
      const c = group();
      await turn(b, c, userMessage(text));
      await until(() => pushedFor(c.id).length === 2);
      assert.deepEqual(pushedFor(c.id).map((p) => `${p.environment}:${p.token.slice(0, 2)}`).sort(), ["production:a1", "sandbox:b2"]);
    }
    assert.deepEqual(tried, ["production", "sandbox", "sandbox"]);
    await b.call("/push/unregister", { device: "ipad" });
  });

  it("un jeton qu'Apple ne connaît plus est oublié", async () => {
    const goneToken = "c3".repeat(32);
    await b.call("/push/register", { device: "ancien", token: goneToken, platform: "ios" });
    let refused = 0;
    apns.reply = (_environment, token) => (token === goneToken ? (refused++, { status: 410, reason: "Unregistered" }) : { status: 200 });
    for (const text of ["Tu as un conseil ?", "Et un autre ?"]) {
      const c = group();
      await turn(b, c, userMessage(text));
      await until(() => pushedFor(c.id).length === 1);
    }
    assert.equal(refused, 1, "plus rien n'est envoyé à ce jeton");
  });
});

describe("les conversations directes (suivi des runs)", () => {
  /** Ce que fait une app : lancer le run sur Hermes, écrire sa réponse en cours, demander au service de la suivre. */
  async function direct(text: string, agentName = "Léa") {
    const conversationId = randomUUID();
    const messageId = randomUUID();
    const res = await fetch(`${b.hermes.url}/v1/runs`, {
      method: "POST",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ input: `L'utilisateur : ${text}\n\nÀ toi, ${agentName} :`, session_id: `orion-${conversationId}` }),
    });
    const { run_id: runId } = (await res.json()) as { run_id: string };
    const reply = { role: "assistant", agentId: "lea", text: "", createdAt: Date.now(), status: "running", runId, tools: [] };
    await b.call("/changes", {
      device: "iphone",
      changes: [
        { kind: "conversation", id: conversationId, data: { kind: "direct", agentIds: ["lea"], sessionId: `orion-${conversationId}`, title: "Léa" }, at: Date.now() },
        { kind: "message", id: messageId, parent: conversationId, data: reply, at: Date.now() },
      ],
    });
    assert.equal((await b.call("/runs/watch", { conversationId, messageId, runId, agentName })).status, 202);
    return { conversationId, messageId, runId, reply };
  }
  const stored = async (id: string) => (await everything(b)).filter((c) => c.kind === "message" && c.id === id).at(-1)!;

  it("prévient quand la réponse est prête, et écrit la fin si l'iPhone dort", async () => {
    const { conversationId, messageId } = await direct("Tu as un conseil ?");
    await until(() => pushedFor(conversationId).length === 1);
    const [p] = pushedFor(conversationId);
    assert.deepEqual(p.payload.aps.alert, { title: "Léa", body: "Agent: Reply alone to “”." });
    assert.equal(p.headers["apns-collapse-id"], messageId);
    await until(async () => (await stored(messageId)).data.status === "done");
    const m = await stored(messageId);
    assert.equal(m.device, "orion-sync");
    assert.equal(m.data.text, "Agent: Reply alone to “”.", "« Léa : » est retiré");
    assert.deepEqual(m.data.usage, { input: 1000, output: 100, cacheRead: 10 });
  });

  it("n'écrit rien si l'appareil a écrit la fin lui-même", async () => {
    const { conversationId, messageId, reply } = await direct("Tu as un conseil ?");
    await until(() => pushedFor(conversationId).length === 1);
    await b.call("/changes", { device: "iphone", changes: [{ kind: "message", id: messageId, parent: conversationId, data: { ...reply, status: "done", text: "Écrit par l'iPhone" }, at: Date.now() }] });
    await sleep(1200);
    const m = await stored(messageId);
    assert.equal(m.device, "iphone");
    assert.equal(m.data.text, "Écrit par l'iPhone");
  });

  it("un run que Hermes a perdu : la fin est écrite, en échec, au lieu d'une bulle en cours pour toujours", async () => {
    const { conversationId, messageId, runId, reply } = await direct("Réponds avec patience");
    const tools = [{ id: "t1", tool: "web_search", status: "running" }];
    await b.call("/changes", { device: "iphone", changes: [{ kind: "message", id: messageId, parent: conversationId, data: { ...reply, tools }, at: Date.now() }] });
    b.hermes.runs.splice(b.hermes.runs.findIndex((r) => r.id === runId), 1);
    await until(async () => (await stored(messageId)).data.status !== "running");
    const m = await stored(messageId);
    assert.equal(m.device, "orion-sync");
    assert.equal(m.data.status, "error");
    assert.match(m.data.error, /Interrupted: your server's agent restarted and lost this reply\. Try again\./);
    assert.equal(m.data.tools[0].status, "unknown", "une étape restée ouverte est sans résultat, pas en échec");
  });

  it("Hermes redémarre pendant la réponse : « Interrompu », pas « Arrêté »", async () => {
    const { messageId, runId } = await direct("Réponds avec patience");
    const run = b.hermes.runs.find((r) => r.id === runId)!;
    await until(() => run.status === "running");
    run.status = "interrupted";
    await until(async () => (await stored(messageId)).data.status !== "running");
    const m = await stored(messageId);
    assert.equal(m.data.status, "error");
    assert.match(m.data.error, /Interrupted: your server's agent restarted during the reply\. Try again\./);
  });

  it("prévient d'un feu vert attendu", async () => {
    const { conversationId } = await direct("supprime le dossier d'essai");
    await until(() => pushedFor(conversationId).length === 1);
    assert.equal(pushedFor(conversationId)[0].payload.aps.alert.title, "Léa is waiting for your go-ahead");
    const run = b.hermes.runs.at(-1)!;
    await fetch(`${b.hermes.url}/v1/runs/${run.id}/stop`, { method: "POST", headers: { Authorization: `Bearer ${KEY}` } });
  });

  it("refuse un suivi mal formé", async () => {
    assert.equal((await b.call("/runs/watch", { conversationId: "c", messageId: "m" })).status, 400);
    // Un profil dont ni l'app ni le service n'a la clé : le suivi ne mènerait à rien.
    const unknown = await b.call("/runs/watch", { conversationId: "c", messageId: "m", runId: "r", agentName: "Léa", profile: "lea" });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.data.error.code, "unknown_profile");
  });
});
