/**
 * Se connecter avec son compte, de bout en bout (src/main/account.ts) : l'e-mail, le code à 6 chiffres reçu, puis
 * l'inscription de l'appareil sur son serveur. Contre un faux orionspace.ai et un faux Orion Sync écrits d'après le
 * contrat (test/fakes.ts). Lancer avec `pnpm test`.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  AccountError,
  accountUrl,
  listDevices,
  listProfiles,
  putProfile,
  removeDevice,
  removeProfile,
  requestCode,
  signedOutBy,
  serverUrl,
  signIn,
  signInWithKey,
  type ThisDevice,
} from "../src/main/account.ts";
import { startFakeAccount, startFakeSync, type FakeAccount, type FakeSync, type FakeUser } from "./fakes.ts";

const owner: FakeUser = { id: "user_01JCAMILLE", email: "camille@example.com" };
const mac: ThisDevice = { id: "6f1c2a-mac", name: "Mac de Camille", platform: "mac" };
let account: FakeAccount;
let sync: FakeSync;

/** Demande un code, le lit dans l'e-mail, et se connecte avec. */
async function signInAs(email: string, device: ThisDevice = mac) {
  await requestCode(account.url, email);
  return signIn(account.url, email, account.lastCode(email)!, device);
}

async function rejects(promise: Promise<unknown>, code: string, message?: string): Promise<AccountError> {
  const error = await promise.then(
    () => assert.fail(`attendu : ${code}`),
    (e: unknown) => e,
  );
  assert.ok(error instanceof AccountError, String(error));
  assert.equal(error.code, code);
  if (message) assert.equal(error.message, message);
  return error;
}

before(async () => {
  account = await startFakeAccount([owner]);
  sync = await startFakeSync({ issuer: account.url, serverId: "srv_camille", owner: owner.id });
});

after(async () => {
  await account.close();
  await sync.close();
});

beforeEach(() => {
  owner.server = { id: "srv_camille", url: sync.url };
  account.reset();
  sync.calls.length = 0;
  sync.features = ["sync", "devices", "accounts"];
  sync.account = { issuer: account.url, serverId: "srv_camille", owner: owner.id };
});

describe("se connecter", () => {
  it("l'e-mail, le code reçu, puis la clé de l'appareil", async () => {
    const expiresAt = await requestCode(account.url, "camille@example.com");
    assert.ok(Math.abs(expiresAt - (Date.now() + 10 * 60_000)) < 5000, "le code vaut 10 minutes");
    const code = account.lastCode("camille@example.com");
    assert.match(code ?? "", /^\d{6}$/);

    const signed = await signIn(account.url, "camille@example.com", code!, mac);
    assert.equal(signed.url, sync.url);
    assert.equal(signed.email, "camille@example.com");
    assert.match(signed.key, /^ord_[A-Za-z0-9_-]{43}$/);
    assert.deepEqual({ name: signed.device.name, platform: signed.device.platform, current: signed.device.current }, { name: "Mac de Camille", platform: "mac", current: true });
    assert.deepEqual(account.calls.slice(0, 2), ["POST /api/app/code", "POST /api/app/verify"]);
    assert.deepEqual(sync.calls, ["GET /orion/v1/health", "POST /orion/v1/auth/device"]);
    // L'appareil est inscrit sous son identifiant de synchro, et sa clé ouvre le serveur.
    assert.equal(sync.devices.at(-1)?.device, "6f1c2a-mac");
    assert.ok((await listDevices({ url: signed.url, token: signed.key })).some((d) => d.id === signed.device.id && d.current));
  });

  it("un mauvais code : invalid_code, et le bon marche encore", async () => {
    await requestCode(account.url, "camille@example.com");
    const right = account.lastCode("camille@example.com")!;
    const wrong = right === "000000" ? "111111" : "000000";
    await rejects(signIn(account.url, "camille@example.com", wrong, mac), "invalid_code", "Ce code ne marche pas. Vérifie-le, ou demande-en un nouveau.");
    assert.deepEqual(sync.calls, []);
    assert.match((await signIn(account.url, "camille@example.com", right, mac)).key, /^ord_/);
  });

  it("un code ne sert qu'une fois", async () => {
    await signInAs("camille@example.com");
    await rejects(signIn(account.url, "camille@example.com", account.lastCode("camille@example.com")!, mac), "invalid_code");
  });

  it("trop de codes demandés : rate_limited, avec le délai de Retry-After", async () => {
    for (let i = 0; i < 3; i++) await requestCode(account.url, "camille@example.com");
    const error = await rejects(requestCode(account.url, "camille@example.com"), "rate_limited");
    assert.ok(error.retryAfter && error.retryAfter > 0 && error.retryAfter <= 600, `Retry-After : ${error.retryAfter}`);
  });

  it("trop d'essais : rate_limited, il faut un nouveau code", async () => {
    await requestCode(account.url, "camille@example.com");
    for (let i = 0; i < 5; i++) await rejects(signIn(account.url, "camille@example.com", "999999", mac), "invalid_code");
    await rejects(signIn(account.url, "camille@example.com", account.lastCode("camille@example.com")!, mac), "rate_limited", "Trop d'essais. Demande un nouveau code.");
  });

  it("un compte tout neuf, sans serveur : « On prépare ton serveur », sans rien demander au VPS", async () => {
    await rejects(signInAs("nouveau@example.com"), "server_pending", "On prépare ton serveur.");
    assert.deepEqual(sync.calls, []);
  });

  it("une adresse qui n'en est pas une : invalid_request, avec le message du service", async () => {
    await rejects(requestCode(account.url, "camille"), "invalid_request", "Cette adresse e-mail n'a pas l'air bonne.");
  });

  it("WorkOS en panne : unavailable", async () => {
    account.down = true;
    await rejects(requestCode(account.url, "camille@example.com"), "unavailable");
  });

  it("hors ligne : unreachable", async () => {
    await rejects(requestCode("http://127.0.0.1:9", "camille@example.com"), "unreachable", "Orion n'arrive pas à joindre le service de connexion. Vérifie ta connexion à Internet.");
  });

  it("un serveur sans `accounts` : « Ton serveur doit être mis à jour », sans essayer de s'inscrire", async () => {
    sync.features = ["sync", "devices"];
    await rejects(signInAs("camille@example.com"), "outdated", "Ton serveur doit être mis à jour.");
    assert.deepEqual(sync.calls, ["GET /orion/v1/health"]);
  });

  it("une attestation que le serveur refuse : son message", async () => {
    sync.account = { issuer: account.url, serverId: "srv_camille", owner: "user_01JQUELQUUNDAUTRE" };
    await rejects(signInAs("camille@example.com"), "invalid_assertion", "Ton serveur a refusé la connexion. Reconnecte-toi.");
  });

  it("le serveur injoignable : server_unreachable", async () => {
    owner.server = { id: "srv_camille", url: "http://127.0.0.1:9" };
    await rejects(signInAs("camille@example.com"), "server_unreachable");
  });

  it("l'adresse d'orionspace.ai : la constante, ou ORION_ACCOUNT_URL en développement", () => {
    const saved = process.env.ORION_ACCOUNT_URL;
    delete process.env.ORION_ACCOUNT_URL;
    assert.equal(accountUrl(), "https://compte.orionspace.app");
    process.env.ORION_ACCOUNT_URL = "http://127.0.0.1:4810/";
    assert.equal(accountUrl(), "http://127.0.0.1:4810");
    if (saved === undefined) delete process.env.ORION_ACCOUNT_URL;
    else process.env.ORION_ACCOUNT_URL = saved;
  });
});

describe("ton propre serveur, avec la clé de Hermes", () => {
  beforeEach(() => {
    sync.features = ["sync", "devices", "key-signin"];
    sync.account = null;
  });

  it("l'adresse et la clé de Hermes donnent la clé de l'appareil, sans compte", async () => {
    const signed = await signInWithKey(`${sync.url}/`, " cle-hermes-de-test ", mac);
    assert.equal(signed.url, sync.url);
    assert.equal(signed.email, "");
    assert.match(signed.key, /^ord_[A-Za-z0-9_-]{43}$/);
    assert.notEqual(signed.key, "cle-hermes-de-test");
    assert.deepEqual(sync.calls, ["GET /orion/v1/health", "POST /orion/v1/auth/key"]);
    assert.equal(account.calls.length, 0, "rien ne passe par orionspace.ai");
    assert.ok((await listDevices({ url: signed.url, token: signed.key })).some((d) => d.id === signed.device.id && d.current));
  });

  it("une autre clé : wrong_server_key, et aucun appareil créé", async () => {
    const before = sync.devices.length;
    await rejects(signInWithKey(sync.url, "pas-la-bonne", mac), "wrong_server_key", "Cette clé ne correspond pas à celle de Hermes sur ce serveur.");
    assert.equal(sync.devices.length, before);
  });

  it("un serveur qui ne l'accepte pas : outdated, sans envoyer la clé", async () => {
    sync.features = ["sync", "devices", "accounts"];
    await rejects(signInWithKey(sync.url, "cle-hermes-de-test", mac), "outdated");
    assert.deepEqual(sync.calls, ["GET /orion/v1/health"]);
  });

  it("l'adresse de Hermes au lieu d'Orion Sync : not_orion", async () => {
    await rejects(signInWithKey(`${sync.url}/nulle-part`, "cle-hermes-de-test", mac), "not_orion");
  });

  it("personne à cette adresse : server_unreachable", async () => {
    await rejects(signInWithKey("http://127.0.0.1:9", "cle-hermes-de-test", mac), "server_unreachable");
  });

  it("une adresse qui n'en est pas une : invalid_address", async () => {
    await rejects(signInWithKey("ftp://orion", "cle", mac), "invalid_address");
    assert.equal(sync.calls.length, 0);
  });

  it("l'adresse : https par défaut, sans / final", () => {
    assert.equal(serverUrl("orion.exemple.fr"), "https://orion.exemple.fr");
    assert.equal(serverUrl(" https://orion.exemple.fr/ "), "https://orion.exemple.fr");
    assert.equal(serverUrl("http://10.0.0.2:8650"), "http://10.0.0.2:8650");
    assert.equal(serverUrl("https://exemple.fr/orion/"), "https://exemple.fr/orion");
    assert.equal(serverUrl(""), "");
    assert.equal(serverUrl("https://exemple.fr/?x=1"), "");
  });
});

describe("les appareils", () => {
  it("la liste, Déconnecter un autre appareil, puis Se déconnecter", async () => {
    const macSigned = await signInAs("camille@example.com");
    const iphone = await signInAs("camille@example.com", { id: "7a9d-iphone", name: "iPhone de Camille", platform: "ios" });
    const macAccess = { url: macSigned.url, token: macSigned.key };
    const iphoneAccess = { url: iphone.url, token: iphone.key };

    const list = await listDevices(macAccess);
    const names = list.filter((d) => d.id === macSigned.device.id || d.id === iphone.device.id).map((d) => [d.name, d.current]);
    assert.deepEqual(names.sort(), [["Mac de Camille", true], ["iPhone de Camille", false]].sort());
    assert.ok(list.every((d, i) => i === 0 || list[i - 1].lastSeenAt >= d.lastSeenAt), "le plus récemment vu d'abord");

    // L'iPhone est perdu : le Mac le déconnecte, et sa clé est refusée.
    await removeDevice(macAccess, iphone.device.id);
    const refused = await fetch(`${iphone.url}/orion/v1/devices`, { headers: { Authorization: `Bearer ${iphone.key}` } });
    assert.equal(signedOutBy(refused.status, await refused.text()), "Cet appareil a été déconnecté.");
    await rejects(listDevices(iphoneAccess), "device_revoked", "Cet appareil a été déconnecté.");
    assert.ok(!(await listDevices(macAccess)).some((d) => d.id === iphone.device.id));

    // Déjà déconnecté : rien à refaire.
    await removeDevice(macAccess, iphone.device.id);

    // Se déconnecter : le Mac se retire lui-même.
    await removeDevice(macAccess, macSigned.device.id);
    await rejects(listDevices(macAccess), "device_revoked");
  });

  it("se reconnecter sur le même appareil coupe son ancienne clé", async () => {
    const ipad: ThisDevice = { id: "8b2e-ipad", name: "iPad", platform: "ios" };
    const first = await signInAs("camille@example.com", ipad);
    const second = await signInAs("camille@example.com", ipad);
    assert.notEqual(first.key, second.key);
    await rejects(listDevices({ url: first.url, token: first.key }), "device_revoked");
    assert.ok((await listDevices({ url: second.url, token: second.key })).some((d) => d.current));
  });
});

describe("les refus de clé", () => {
  const body = (code: string) => JSON.stringify({ error: { code, message: "…" } });

  it("device_revoked et invalid_key déconnectent, avec le message du contrat", () => {
    assert.equal(signedOutBy(401, body("device_revoked")), "Cet appareil a été déconnecté.");
    assert.equal(signedOutBy(401, body("invalid_key")), "Ta connexion n'est plus valable.");
  });

  it("les autres refus, non", () => {
    assert.equal(signedOutBy(401, body("missing_key")), null);
    assert.equal(signedOutBy(401, body("hermes_key_refused")), null);
    assert.equal(signedOutBy(503, body("hermes_unavailable")), null);
    assert.equal(signedOutBy(403, body("device_revoked")), null);
    assert.equal(signedOutBy(401, JSON.stringify({ error: { message: "Invalid API key" } })), null);
    assert.equal(signedOutBy(401, "<html>Unauthorized</html>"), null);
  });
});

describe("les profils dédiés, gardés par le serveur", () => {
  it("la clé part au serveur, qui l'essaie auprès de Hermes ; puis il l'oublie", async () => {
    const signed = await signInAs("camille@example.com");
    const access = { url: signed.url, token: signed.key };
    sync.hermesProfiles.set("compta", "cle-du-profil-compta");

    await rejects(putProfile(access, "compta", "mauvaise-cle"), "invalid_profile_key");
    assert.deepEqual(await listProfiles(access), []);

    await putProfile(access, "compta", "cle-du-profil-compta");
    assert.deepEqual(await listProfiles(access), ["compta"]);
    assert.equal(sync.profiles.get("compta")?.key, "cle-du-profil-compta");

    await removeProfile(access, "compta");
    assert.deepEqual(await listProfiles(access), []);
  });
});
