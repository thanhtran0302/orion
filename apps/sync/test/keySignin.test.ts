/**
 * Se connecter sans compte, avec l'adresse du serveur et la clé de Hermes (`POST /orion/v1/auth/key`, auth.ts) :
 * l'auto-hébergement. La clé de Hermes ne sert qu'une fois ; l'appareil reçoit la sienne.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { bench, KEY, type Bench } from "./bench.ts";

let b: Bench;

before(async () => {
  // ACCEPT_HERMES_KEY=false, comme l'installateur : la clé de Hermes ne passe plus sur les requêtes, mais sert à s'inscrire.
  b = await bench({ HERMES_API_KEY: KEY, ACCEPT_HERMES_KEY: "false", AUTH_PER_MINUTE: "60", WEB_ORIGINS: "https://orion.exemple.fr/, https://autre.exemple.fr" });
});
after(() => b.close());

const signIn = (key: unknown, extra: Record<string, unknown> = {}) =>
  b.request("POST", "/orion/v1/auth/key", { key, device: randomUUID(), name: "Mac de Camille", platform: "mac", ...extra }, null);

describe("se connecter avec la clé de Hermes", () => {
  it("le service l'annonce, sans compte", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("key-signin"));
    assert.ok(!data.features.includes("accounts"));
  });

  it("la bonne clé donne une clé d'appareil qui marche partout", async () => {
    const res = await signIn(KEY);
    assert.equal(res.status, 201);
    const { device, key } = res.data;
    assert.match(key, /^ord_[A-Za-z0-9_-]{43}$/);
    assert.equal(device.name, "Mac de Camille");
    assert.equal(device.platform, "mac");
    assert.equal(device.current, true);

    assert.equal((await b.call("/changes?since=0", undefined, key)).status, 200);
    const from = b.hermes.requests.length;
    assert.equal((await b.request("POST", "/v1/runs", { input: "Bonjour", session_id: "s-cle" }, key)).status, 202);
    assert.deepEqual(
      b.hermes.requests.slice(from).map((r) => r.key),
      [KEY],
    );
  });

  it("une autre clé est refusée, sans rien créer", async () => {
    const before = (await signIn(KEY)).data.key;
    const listed = (await b.request("GET", "/orion/v1/devices", undefined, before)).data.devices.length;
    const res = await signIn("pas-la-bonne-cle");
    assert.equal(res.status, 401);
    assert.equal(res.data.error.code, "wrong_server_key");
    assert.equal((await b.request("GET", "/orion/v1/devices", undefined, before)).data.devices.length, listed);
  });

  it("la clé de Hermes ne passe toujours pas sur les requêtes", async () => {
    const res = await b.request("GET", "/orion/v1/devices", undefined, KEY);
    assert.equal(res.status, 401);
    assert.equal(res.data.error.code, "hermes_key_refused");
  });

  it("depuis Orion Web : la plateforme web, et les origines de WEB_ORIGINS", async () => {
    assert.equal((await signIn(KEY, { name: "Firefox de Camille", platform: "web" })).status, 201);
    for (const origin of ["https://app.orionspace.app", "https://orion.exemple.fr", "https://autre.exemple.fr"]) {
      const res = await fetch(`${b.root}/orion/v1/auth/key`, { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST" } });
      assert.equal(res.status, 204, origin);
      assert.equal(res.headers.get("access-control-allow-origin"), origin);
    }
    const other = await fetch(`${b.root}/orion/v1/health`, { headers: { Origin: "https://ailleurs.exemple.fr" } });
    assert.equal(other.headers.get("access-control-allow-origin"), null);
  });

  it("une inscription incomplète est refusée", async () => {
    assert.equal((await signIn(KEY, { name: "" })).status, 400);
    assert.equal((await signIn(undefined)).status, 400);
    assert.equal((await signIn(KEY, { platform: "windows" })).status, 400);
  });
});

describe("KEY_SIGNIN=false", () => {
  let off: Bench;
  before(async () => {
    off = await bench({ HERMES_API_KEY: KEY, KEY_SIGNIN: "false" });
  });
  after(() => off.close());

  it("ni annoncé, ni possible", async () => {
    const { data } = await off.call("/health", undefined, null);
    assert.ok(!data.features.includes("key-signin"));
    const res = await off.request("POST", "/orion/v1/auth/key", { key: KEY, device: randomUUID(), name: "Mac", platform: "mac" }, null);
    assert.equal(res.status, 404);
    assert.equal(res.data.error.code, "key_signin_disabled");
  });
});
