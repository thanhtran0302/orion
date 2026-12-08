/**
 * L'inscription d'un appareil avec une attestation d'orionspace.ai (`POST /orion/v1/auth/device`, auth.ts), contre un
 * faux orionspace.ai qui publie ses clés publiques (des clés ES256 générées ici), et un faux APNs pour « Nouvel appareil
 * connecté ».
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID, sign, type KeyObject } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { bench, KEY, until, type Bench } from "./bench.ts";
import { startFakeApns, type FakeApns } from "./fake-apns.ts";

const SERVER = "srv_test";
const OWNER = "user_01JTEST";
/** Un iPhone déjà inscrit aux notifications : c'est lui qu'on prévient. */
const OLD_PHONE = "a7".repeat(32);
const REFUSED = "Your server refused the sign-in. Sign in again.";

type SigningKey = { kid: string; privateKey: KeyObject; publicKey: KeyObject };
/** Un faux orionspace.ai : ses clés publiques (`/.well-known/jwks.json`), qu'on change pendant les tests. */
type Issuer = { url: string; keys: SigningKey[]; fetches: number; close: () => Promise<void> };

const signingKey = (kid: string): SigningKey => ({ kid, ...generateKeyPairSync("ec", { namedCurve: "prime256v1" }) });

async function startIssuer(): Promise<Issuer> {
  const issuer: Issuer = { url: "", keys: [signingKey("2026-10")], fetches: 0, close: async () => {} };
  const server = createServer((req, res) => {
    if (req.url !== "/.well-known/jwks.json") return void res.writeHead(404).end();
    issuer.fetches++;
    const keys = issuer.keys.map((k) => ({ ...k.publicKey.export({ format: "jwk" }), kid: k.kid, alg: "ES256", use: "sig" }));
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "max-age=3600" }).end(JSON.stringify({ keys }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  issuer.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  issuer.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return issuer;
}

let b: Bench;
let apns: FakeApns;
let issuer: Issuer;

before(async () => {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const file = join(tmpdir(), `orion-apns-${randomUUID()}.p8`);
  writeFileSync(file, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  apns = await startFakeApns();
  issuer = await startIssuer();
  b = await bench({
    HERMES_API_KEY: KEY,
    ACCOUNT_ISSUER: issuer.url,
    ACCOUNT_SERVER_ID: SERVER,
    ACCOUNT_OWNER: OWNER,
    AUTH_PER_MINUTE: "60",
    APNS_KEY_FILE: file,
    APNS_KEY_ID: "ABC123DEFG",
    APNS_TEAM_ID: "ZZFMM59KZH",
    APNS_URL: apns.urls.production,
    APNS_SANDBOX_URL: apns.urls.sandbox,
  });
  assert.equal((await b.call("/push/register", { device: "ancien-iphone", token: OLD_PHONE, platform: "ios" })).status, 200);
});
after(async () => {
  await b.close();
  await apns.close();
  await issuer.close();
});

/** Une attestation telle qu'orionspace.ai la signe (docs/comptes.md, « L'attestation »). */
function jwt(claims: Record<string, unknown>, key = issuer.keys[0], header: Record<string, unknown> = {}): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "ES256", typ: "JWT", kid: key.kid, ...header })}.${part(claims)}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), { key: key.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

function claims(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return { iss: issuer.url, aud: SERVER, sub: OWNER, email: "camille@example.com", jti: randomBytes(16).toString("base64url"), iat: now, exp: now + 120, ...extra };
}

const enroll = (assertion: unknown, extra: Record<string, unknown> = {}) =>
  b.request("POST", "/orion/v1/auth/device", { assertion, device: randomUUID(), name: "iPhone de Camille", platform: "ios", ...extra }, null);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Attend que les notifications des inscriptions d'avant soient arrivées, puis les oublie. */
async function quiet(): Promise<void> {
  let count = -1;
  while (count !== apns.pushed.length) {
    count = apns.pushed.length;
    await sleep(300);
  }
  apns.pushed.length = 0;
}

describe("s'inscrire", () => {
  it("le service annonce les comptes", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("accounts"));
    assert.ok(data.features.includes("devices"));
  });

  it("une attestation valide donne une clé qui marche partout", async () => {
    const res = await enroll(jwt(claims()));
    assert.equal(res.status, 201);
    const { device, key } = res.data;
    assert.deepEqual(Object.keys(res.data).sort(), ["device", "key"]);
    assert.match(key, /^ord_[A-Za-z0-9_-]{43}$/);
    assert.match(device.id, /^dev_/);
    assert.deepEqual({ ...device, createdAt: 0, lastSeenAt: 0 }, { id: device.id, name: "iPhone de Camille", platform: "ios", createdAt: 0, lastSeenAt: 0, current: true });
    assert.ok(Math.abs(device.createdAt - Date.now()) < 5000);
    assert.equal(device.lastSeenAt, device.createdAt);

    assert.equal((await b.call("/changes?since=0", undefined, key)).status, 200);
    const listed = (await b.request("GET", "/orion/v1/devices", undefined, key)).data.devices;
    assert.deepEqual(
      listed.filter((d: any) => d.current).map((d: any) => d.id),
      [device.id],
    );
    const from = b.hermes.requests.length;
    const run = await b.request("POST", "/v1/runs", { input: "À toi, Léa : Tu as un conseil ?", session_id: "s-compte" }, key);
    assert.equal(run.status, 202);
    assert.deepEqual(
      b.hermes.requests.slice(from).map((r) => r.key),
      [KEY],
    );
  });

  it("les autres appareils sont prévenus : « Nouvel appareil connecté »", async () => {
    await quiet();
    // Même avec Orion au premier plan quelque part : c'est une alerte de sécurité.
    await b.call("/presence", { device: "mac", foreground: true });
    assert.equal((await enroll(jwt(claims()), { name: "Mac de Camille", platform: "mac" })).status, 201);
    await until(() => apns.pushed.length === 1);
    const [p] = apns.pushed;
    assert.equal(p.token, OLD_PHONE);
    assert.equal(p.payload.aps.alert.title, "New device signed in");
    assert.match(p.payload.aps.alert.body, /^Mac de Camille\. If it wasn't you, sign it out in Orion's Settings, “Devices”\./);
    await b.call("/presence", { device: "mac", foreground: false });
  });

  it("le même appareil qui se réinscrit : une nouvelle clé, l'ancienne est coupée, il n'est pas prévenu", async () => {
    const device = randomUUID();
    const first = await enroll(jwt(claims()), { device });
    const token = "b8".repeat(32);
    assert.equal((await b.request("POST", "/orion/v1/push/register", { device, token, platform: "ios" }, first.data.key)).status, 200);

    await quiet();
    const second = await enroll(jwt(claims()), { device });
    assert.equal(second.status, 201);
    assert.notEqual(second.data.key, first.data.key);
    const old = await b.call("/changes?since=0", undefined, first.data.key);
    assert.equal(old.status, 401);
    assert.equal(old.data.error.code, "device_revoked");
    assert.equal((await b.call("/changes?since=0", undefined, second.data.key)).status, 200);
    await until(() => apns.pushed.length >= 1);
    await sleep(300);
    assert.deepEqual(
      apns.pushed.map((p) => p.token),
      [OLD_PHONE],
    );

    // Ses notifications continuent : c'est le même appareil. Le suivant le prévient.
    await quiet();
    await enroll(jwt(claims()), { name: "iPad de Camille" });
    await until(() => apns.pushed.length === 2);
    assert.deepEqual(apns.pushed.map((p) => p.token).sort(), [OLD_PHONE, token].sort());
  });

  it("un navigateur s'inscrit comme web", async () => {
    const res = await enroll(jwt(claims()), { name: "Chrome de Camille", platform: "web" });
    assert.equal(res.status, 201);
    assert.equal(res.data.device.platform, "web");
    assert.equal(res.data.device.name, "Chrome de Camille");
  });

  it("un champ qui manque, ou trop long : 400", async () => {
    for (const extra of [{ name: "" }, { name: "é".repeat(61) }, { platform: "android" }, { device: "" }, { device: undefined }]) {
      const res = await enroll(jwt(claims()), extra);
      assert.equal(res.status, 400, JSON.stringify(extra));
      assert.equal(res.data.error.code, "invalid_request");
    }
    assert.equal((await enroll(undefined)).data.error.code, "invalid_request");
    assert.equal((await enroll(jwt(claims()), { name: "  Mac de Léa  ".padEnd(70) })).data.device.name, "Mac de Léa", "espaces retirés");
  });
});

describe("refusées", () => {
  const cases: [string, () => string, RegExp][] = [
    ["expirée", () => jwt(claims({ iat: Math.floor(Date.now() / 1000) - 300, exp: Math.floor(Date.now() / 1000) - 60 })), /expired/],
    ["pour un autre serveur (aud)", () => jwt(claims({ aud: "srv_autre" })), /aud/],
    ["pour un autre compte (sub)", () => jwt(claims({ sub: "user_autre" })), /sub/],
    ["d'un autre émetteur (iss)", () => jwt(claims({ iss: "https://ailleurs.example" })), /iss/],
    ["signée par une autre clé", () => jwt(claims(), { ...signingKey("2026-10") }), /invalid signature/],
    ["modifiée après signature", () => {
      const [head, , signature] = jwt(claims()).split(".");
      return `${head}.${Buffer.from(JSON.stringify(claims({ sub: OWNER, aud: SERVER, email: "autre@example.com" }))).toString("base64url")}.${signature}`;
    }, /invalid signature/],
    ["sans signature (alg none)", () => jwt(claims(), issuer.keys[0], { alg: "none" }).split(".").slice(0, 2).join(".") + ".", /algorithm/],
    ["d'une clé inconnue (kid)", () => jwt(claims(), { ...signingKey("inconnue") }), /unknown signing key/],
    ["pas un JWT", () => "pas-un-jwt", /isn't a JWT/],
  ];

  for (const [what, make, reason] of cases) {
    it(what, async () => {
      const res = await enroll(make());
      assert.equal(res.status, 401);
      // Un message vague pour l'app ; la vraie raison, dans le journal du serveur.
      assert.deepEqual(res.data, { error: { code: "invalid_assertion", message: REFUSED } });
      await until(() => reason.test(b.logs().split("\n").filter((l) => l.includes("Device registration refused")).at(-1) ?? ""), 2000, () => b.logs());
    });
  }

  it("rejouée : une attestation ne sert qu'une fois", async () => {
    const assertion = jwt(claims());
    assert.equal((await enroll(assertion)).status, 201);
    const again = await enroll(assertion);
    assert.equal(again.status, 401);
    assert.equal(again.data.error.code, "invalid_assertion");
    assert.match(b.logs(), /already seen/);
  });

  it("30 s de marge pour l'horloge", async () => {
    const now = Math.floor(Date.now() / 1000);
    assert.equal((await enroll(jwt(claims({ iat: now - 130, exp: now - 10 })))).status, 201);
  });
});

describe("les clés publiques d'orionspace.ai", () => {
  it("gardées : une inscription ne les relit pas", async () => {
    const before = issuer.fetches;
    assert.equal((await enroll(jwt(claims()))).status, 201);
    assert.equal((await enroll(jwt(claims()))).status, 201);
    assert.equal(issuer.fetches, before);
  });

  it("relues pour une clé inconnue : un changement de clé passe sans toucher au serveur", async () => {
    const before = issuer.fetches;
    issuer.keys.push(signingKey("2026-11"));
    assert.equal((await enroll(jwt(claims(), issuer.keys[1]))).status, 201);
    assert.equal(issuer.fetches, before + 1);
    assert.equal((await enroll(jwt(claims(), issuer.keys[0]))).status, 201, "l'ancienne marche encore pendant le changement");
  });

  it("injoignables et pas en cache : 503", async () => {
    await b.stop();
    await b.start({ ACCOUNT_ISSUER: "http://127.0.0.1:9" });
    const res = await enroll(jwt(claims({ iss: "http://127.0.0.1:9" })));
    assert.equal(res.status, 503);
    assert.equal(res.data.error.code, "issuer_unavailable");
  });
});

describe("les limites", () => {
  it("sans les variables ACCOUNT_* : 404, et le service ne l'annonce pas", async () => {
    await b.stop();
    await b.start({ ACCOUNT_ISSUER: "", ACCOUNT_SERVER_ID: "", ACCOUNT_OWNER: "" });
    assert.ok(!(await b.call("/health", undefined, null)).data.features.includes("accounts"));
    const res = await enroll(jwt(claims()));
    assert.equal(res.status, 404);
    assert.equal(res.data.error.code, "accounts_disabled");
  });

  it("au plus 10 essais par minute", async () => {
    await b.stop();
    await b.start({ AUTH_PER_MINUTE: "10" });
    for (let i = 0; i < 10; i++) assert.equal((await enroll("pas-un-jwt")).status, 401);
    const res = await enroll(jwt(claims()));
    assert.equal(res.status, 429);
    assert.equal(res.data.error.code, "rate_limited");
    const wait = Number(res.headers.get("retry-after"));
    assert.ok(wait >= 1 && wait <= 60, `Retry-After : ${wait}`);
  });
});
