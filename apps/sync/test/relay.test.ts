/**
 * Le relais des notifications (relay.ts) : un serveur client, sans clé APNs, envoie par le serveur qui l'a. Deux bancs :
 * le relais (avec la clé, devant un faux APNs) et un client (PUSH_RELAY_URL, PUSH_RELAY_KEY).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";
import { bench, group, turn, until, userMessage, type Bench } from "./bench.ts";
import { startFakeApns, type FakeApns } from "./fake-apns.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));
const TOKEN = "d4".repeat(32);

let relay: Bench;
let client: Bench;
let apns: FakeApns;
let key: string;

/** scripts/relay-key.ts, sur la base du relais. */
function relayKey(...args: string[]): string {
  return execFileSync(process.execPath, ["scripts/relay-key.ts", ...args], { cwd: APP, env: { ...process.env, DATABASE_URL: relay.database }, encoding: "utf8" });
}
const newKey = (name: string) => relayKey("add", name).trim().split("\n").pop()!;
const base = (b: Bench) => b.url.replace("/orion/v1", "");

function relayPush(body: unknown, auth: string | null = key) {
  return fetch(`${relay.url}/relay/push`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
    body: JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, data: await res.json() }));
}

before(async () => {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const file = join(tmpdir(), `orion-apns-${randomUUID()}.p8`);
  writeFileSync(file, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  apns = await startFakeApns();
  relay = await bench({
    APNS_KEY_FILE: file,
    APNS_KEY_ID: "ABC123DEFG",
    APNS_TEAM_ID: "ZZFMM59KZH",
    APNS_URL: apns.urls.production,
    APNS_SANDBOX_URL: apns.urls.sandbox,
    RELAY_PER_MINUTE: "20",
    RELAY_KNOWN_MS: "0",
  });
  key = newKey("client-a");
  client = await bench({ PUSH_RELAY_URL: `${base(relay)}/`, PUSH_RELAY_KEY: key });
  assert.equal((await client.call("/push/register", { device: "iphone", token: TOKEN, platform: "ios" })).status, 200);
});
after(async () => {
  await client?.close();
  await relay?.close();
  await apns?.close();
});
beforeEach(() => {
  apns.pushed.length = 0;
  apns.reply = () => ({ status: 200 });
});

const pushedFor = (conversationId: string) => apns.pushed.filter((p) => p.payload.conversationId === conversationId);

describe("les clés du relais", () => {
  it("le relais l'annonce, le client annonce les notifications sans relayer", async () => {
    assert.ok((await relay.call("/health", undefined, null)).data.features.includes("relay"));
    const features = (await client.call("/health", undefined, null)).data.features;
    assert.ok(features.includes("push"));
    assert.ok(!features.includes("relay"));
  });

  it("une clé, affichée une fois ; la liste ne la montre pas", () => {
    assert.match(key, /^orr_[A-Za-z0-9_-]{43}$/);
    const list = relayKey("list");
    assert.match(list, /^client-a\t/m);
    assert.ok(!list.includes(key));
    assert.throws(() => relayKey("add", "client-a"), /already exists/);
  });

  it("refuse sans clé, avec une autre clé, ou la clé de Hermes", async () => {
    const body = { token: TOKEN, environment: null, payload: { aps: {} }, id: "x" };
    assert.equal((await relayPush(body, null)).status, 401);
    assert.equal((await relayPush(body, `orr_${"x".repeat(43)}`)).status, 401);
    assert.equal((await relayPush(body, "cle-de-test")).status, 401);
    assert.equal(apns.pushed.length, 0);
  });

  it("refuse une notification mal formée ou trop grosse", async () => {
    assert.equal((await relayPush({ token: "pas-un-jeton", payload: {}, id: "x" })).status, 400);
    assert.equal((await relayPush({ token: TOKEN, environment: "test", payload: {}, id: "x" })).status, 400);
    assert.equal((await relayPush({ token: TOKEN, payload: { aps: { alert: { body: "a".repeat(5000) } } }, id: "x" })).status, 400);
  });
});

describe("par le relais", () => {
  it("la réponse d'un groupe chez le client part vers Apple par le relais", async () => {
    const c = group();
    await turn(client, c, userMessage("Quel budget pour un voyage à Lyon ?"));
    await until(() => pushedFor(c.id).length === 1, 15_000, () => client.logs());
    const [p] = pushedFor(c.id);
    assert.equal(p.token, TOKEN);
    assert.equal(p.environment, "production");
    assert.equal(p.headers["apns-topic"], "io.github.thanhtran0302.orion");
    assert.equal(p.payload.aps.alert.title, "Léa");
    assert.match(relayKey("list"), /client-a\t.*\t[1-9]\d* notification/);
  });

  it("un jeton de sandbox : le relais essaie, le client retient l'environnement", async () => {
    const sandboxToken = "e5".repeat(32);
    await client.call("/push/register", { device: "ipad", token: sandboxToken, platform: "ios" });
    const tried: string[] = [];
    apns.reply = (environment, token) => {
      if (token === sandboxToken) tried.push(environment);
      return token === sandboxToken && environment === "production" ? { status: 400, reason: "BadDeviceToken" } : { status: 200 };
    };
    for (const text of ["Tu as un conseil ?", "Et un autre ?"]) {
      const c = group();
      await turn(client, c, userMessage(text));
      await until(() => pushedFor(c.id).length === 2);
    }
    assert.deepEqual(tried, ["production", "sandbox", "sandbox"]);
    await client.call("/push/unregister", { device: "ipad" });
  });

  it("un jeton qu'Apple ne connaît plus est oublié chez le client", async () => {
    const goneToken = "f6".repeat(32);
    await client.call("/push/register", { device: "ancien", token: goneToken, platform: "ios" });
    let refused = 0;
    apns.reply = (_environment, token) => (token === goneToken ? (refused++, { status: 410, reason: "Unregistered" }) : { status: 200 });
    for (const text of ["Tu as un conseil ?", "Et un autre ?"]) {
      const c = group();
      await turn(client, c, userMessage(text));
      await until(() => pushedFor(c.id).length === 1);
    }
    assert.equal(refused, 1);
  });

  it("au-delà de la limite par minute, le relais refuse", async () => {
    const hurried = newKey("presse");
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) statuses.push((await relayPush({ token: TOKEN, environment: "production", payload: { aps: {} }, id: `n${i}` }, hurried)).status);
    assert.deepEqual(statuses.slice(0, 20), Array(20).fill(200));
    assert.equal(statuses[20], 429);
  });

  it("une clé retirée ne passe plus ; le client le dit dans son journal", async () => {
    assert.match(relayKey("revoke", "client-a"), /revoked/);
    assert.equal((await relayPush({ token: TOKEN, payload: { aps: {} }, id: "x" })).status, 401);
    const c = group();
    await turn(client, c, userMessage("Tu as un conseil ?"));
    await until(() => client.logs().includes("the relay answered 401"), 15_000, () => client.logs());
    assert.equal(pushedFor(c.id).length, 0);
  });
});
