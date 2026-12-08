/**
 * Le coffre (`src/vault.ts`) : le service range les connexions de l'utilisateur dans le coffre de Hermes, par les méthodes
 * `vault.*` de son tableau de bord (ici un faux, en JSON-RPC sur `/api/ws`, comme Hermes 0.22.5). Le mot de passe n'est
 * relayé qu'à Hermes : jamais rendu, ni écrit dans le journal du service.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { after, before, beforeEach, describe, it } from "node:test";
import { bench, KEY, until, type Bench } from "./bench.ts";
import { wsFrame, wsRead } from "./fake-hermes.ts";

const SERVE_TOKEN = "jeton-du-tableau-de-bord";
/** Un mot de passe qu'on cherche ensuite partout. */
const SECRET = "Repérable-Mot-De-Passe-42";

type Call = { method: string; params: Record<string, any> };
type Item = { id: string; kind: string; label: string; origin: string | null; created_at: string; identifier?: string; identifier_type?: string; secret: Record<string, string> };

/** Le faux tableau de bord : son coffre, les appels reçus, et s'il connaît le coffre (Hermes d'avant 0.22.5 : non). */
function fakeDashboard() {
  const state = { items: [] as Item[], calls: [] as Call[], hasVault: true, added: 0 };
  const server = createServer((_req, res) => void res.writeHead(404).end());
  server.on("upgrade", (req, socket: Duplex) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/api/ws" || url.searchParams.get("token") !== SERVE_TOKEN) return void socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, "", ""].join("\r\n"));
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let frame = wsRead(buffer); frame; frame = wsRead(buffer)) {
        buffer = buffer.subarray(frame.length);
        if (frame.opcode === 8) return void socket.end();
        if (frame.opcode !== 1) continue;
        const { id, method, params } = JSON.parse(frame.payload.toString("utf8")) as { id: number; method: string; params: Record<string, any> };
        state.calls.push({ method, params });
        const reply = answer(state, method, params);
        socket.write(wsFrame(JSON.stringify({ jsonrpc: "2.0", id, ...reply })));
      }
    });
    socket.on("error", () => {});
  });
  return { state, server };
}

/** Ce que répond Hermes (tui_gateway/methods_vault.py), en plus simple. */
function answer(state: ReturnType<typeof fakeDashboard>["state"], method: string, params: Record<string, any>): { result?: unknown; error?: unknown } {
  if (method === "display.status") return { result: { running: false, lease: { holder: "agent" } } };
  if (!method.startsWith("vault.") || !state.hasVault) return { error: { code: -32601, message: `unknown method: ${method}` } };
  if (method === "vault.sources") return { result: { sources: [{ name: "local", enabled: true }] } };
  if (method === "vault.list") {
    // Jamais le secret : seulement ce que rend VaultItemMeta, plus le backend.
    return { result: { items: state.items.map(({ secret: _, ...meta }) => ({ ...meta, backend: "local" })) } };
  }
  if (method === "vault.add") {
    const { kind, label, origin, secret } = params;
    const id = `vault_${(++state.added).toString(16).padStart(12, "0")}`;
    const created_at = new Date(Date.now() + state.added).toISOString();
    if (kind === "address") {
      // Comme agent/vault_store.py : seulement ADDRESS_FIELDS, et les quatre exigés ; le reste est jeté sans rien dire.
      const fields = ["address_line1", "address_line2", "city", "state", "postal_code", "country"];
      const kept = Object.fromEntries(Object.entries(secret ?? {}).filter(([k, v]) => fields.includes(k) && String(v ?? "").trim())) as Record<string, string>;
      const missing = ["address_line1", "city", "postal_code", "country"].filter((f) => !(f in kept));
      if (missing.length) return { error: { code: 5095, message: `address items require ${missing.join(", ")}` } };
      state.items.push({ id, kind, label, origin: origin ?? null, created_at, secret: kept });
      return { result: { id } };
    }
    if (kind !== "login" || !origin || !secret?.password || !secret?.identifier || !["email", "phone", "username"].includes(secret.identifier_type)) {
      return { error: { code: 5095, message: "login items require identifier and password" } };
    }
    state.items.push({ id, kind, label, origin, created_at, identifier: secret.identifier, identifier_type: secret.identifier_type, secret: { password: secret.password } });
    return { result: { id } };
  }
  if (method === "vault.remove") {
    const before = state.items.length;
    state.items = state.items.filter((i) => i.id !== params.id);
    return { result: { removed: state.items.length < before } };
  }
  return { error: { code: -32601, message: `unknown method: ${method}` } };
}

const dashboard = fakeDashboard();
let b: Bench;

before(async () => {
  await new Promise<void>((resolve) => dashboard.server.listen(0, "127.0.0.1", resolve));
  b = await bench({ HERMES_SERVE_URL: `http://127.0.0.1:${(dashboard.server.address() as AddressInfo).port}`, HERMES_SERVE_TOKEN: SERVE_TOKEN });
  await until(async () => (await features()).includes("vault"), 10_000, () => b.logs());
});
after(async () => {
  await b.close();
  dashboard.server.closeAllConnections();
  await new Promise((resolve) => dashboard.server.close(resolve));
});
beforeEach(() => {
  dashboard.state.items = [];
  dashboard.state.added = 0;
  dashboard.state.calls = [];
  dashboard.state.hasVault = true;
});

async function features(): Promise<string[]> {
  return ((await (await fetch(`${b.url}/health`)).json()) as { features: string[] }).features;
}

const add = (login: Record<string, unknown>, key: string | null = KEY) => b.request<any>("POST", "/orion/v1/vault/logins", login, key);
const IMPOTS = { origin: "https://cfspart.impots.gouv.fr/LoginMDP?op=c", username: "1234567890123", password: SECRET, label: "Impôts" };

describe("le coffre", () => {
  it("le service l'annonce", async () => {
    assert.ok((await features()).includes("vault"));
  });

  it("ranger une connexion : l'origine exacte de la page, l'identifiant à part, le mot de passe seulement pour Hermes", async () => {
    const res = await add(IMPOTS);
    assert.equal(res.status, 201);
    assert.deepEqual({ ...res.data.login, addedAt: 0 }, { id: "vault_000000000001", label: "Impôts", origin: "https://cfspart.impots.gouv.fr", username: "1234567890123", addedAt: 0 });
    assert.ok(!JSON.stringify(res.data).includes(SECRET));
    const sent = dashboard.state.calls.find((c) => c.method === "vault.add")!;
    assert.deepEqual(sent.params, {
      kind: "login",
      label: "Impôts",
      origin: "https://cfspart.impots.gouv.fr",
      secret: { identifier_type: "phone", identifier: "1234567890123", password: SECRET },
    });
  });

  it("la liste : le site et l'identifiant, jamais le mot de passe, la plus récente d'abord", async () => {
    await add(IMPOTS);
    await add({ origin: "edf.fr", username: "paul@exemple.fr", password: "autre-secret" });
    const res = await b.request<any>("GET", "/orion/v1/vault/logins");
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.data.logins.map((l: any) => [l.label, l.origin, l.username]),
      [
        ["edf.fr", "https://edf.fr", "paul@exemple.fr"],
        ["Impôts", "https://cfspart.impots.gouv.fr", "1234567890123"],
      ],
    );
    assert.ok(!JSON.stringify(res.data).includes(SECRET));
  });

  it("une adresse en http, ou qui n'en est pas une : refusée, sans rien envoyer à Hermes", async () => {
    for (const origin of ["http://edf.fr", "javascript:alert(1)", "localhost", ""]) {
      const res = await add({ ...IMPOTS, origin });
      assert.equal(res.status, 400, origin);
    }
    assert.equal((await add({ ...IMPOTS, origin: "http://edf.fr" })).data.error.message, "Ce site n'est pas sécurisé (pas de cadenas dans ton navigateur) : Orion n'y range pas de mot de passe.");
    assert.equal(dashboard.state.calls.filter((c) => c.method === "vault.add").length, 0);
  });

  it("sans identifiant ou sans mot de passe : refusé", async () => {
    assert.equal((await add({ ...IMPOTS, username: " " })).data.error.message, "Écris ton identifiant.");
    assert.equal((await add({ ...IMPOTS, password: "" })).data.error.message, "Écris ton mot de passe.");
  });

  it("remplacer le mot de passe : une nouvelle connexion au même nom, l'ancienne retirée", async () => {
    const old = (await add(IMPOTS)).data.login;
    const res = await b.request<any>("POST", `/orion/v1/vault/logins/${old.id}/password`, { password: "nouveau-secret" });
    assert.equal(res.status, 200);
    assert.notEqual(res.data.login.id, old.id);
    assert.equal(res.data.login.label, "Impôts");
    assert.deepEqual(
      dashboard.state.items.map((i) => [i.origin, i.identifier, i.secret.password]),
      [["https://cfspart.impots.gouv.fr", "1234567890123", "nouveau-secret"]],
    );
  });

  it("retirer une connexion, puis une qui n'existe plus : 404", async () => {
    const login = (await add(IMPOTS)).data.login;
    assert.equal((await b.request("DELETE", `/orion/v1/vault/logins/${login.id}`)).status, 204);
    assert.equal(dashboard.state.items.length, 0);
    assert.equal((await b.request("DELETE", `/orion/v1/vault/logins/${login.id}`)).status, 404);
  });

  it("le mot de passe n'est jamais dans le journal du service", async () => {
    const login = (await add(IMPOTS)).data.login;
    await b.request("POST", `/orion/v1/vault/logins/${login.id}/password`, { password: `${SECRET}-bis` });
    await add({ ...IMPOTS, origin: "http://edf.fr" });
    assert.match(b.logs(), /Coffre : connexion rangée \(cfspart\.impots\.gouv\.fr\)/);
    assert.ok(!b.logs().includes(SECRET));
  });

  it("sans clé : refusé", async () => {
    assert.equal((await add(IMPOTS, null)).status, 401);
    assert.equal(dashboard.state.calls.length, 0);
  });

  it("l'écran passe toujours par le même tableau de bord", async () => {
    const res = await b.request<any>("GET", "/orion/v1/screen");
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, { running: false, control: "agent", blocker: null });
  });
});

/** Une rue qu'on cherche ensuite partout. */
const STREET = "12 rue des Lilas-Repérables";
const addAddress = (address: Record<string, unknown>, key: string | null = KEY) => b.request<any>("POST", "/orion/v1/vault/addresses", address, key);
const MAISON = { origin: "https://www.fnac.com/checkout/livraison", label: "Maison", line1: STREET, line2: "Bâtiment B", postalCode: "69003", city: "Lyon", country: "France" };

describe("les adresses du coffre", () => {
  it("le service les annonce", async () => {
    assert.ok((await features()).includes("vault-addresses"));
  });

  it("ranger une adresse : liée à l'origine exacte du site, ses champs sous les noms de Hermes, rien de son contenu en retour", async () => {
    const res = await addAddress(MAISON);
    assert.equal(res.status, 201);
    assert.deepEqual({ ...res.data.address, addedAt: 0 }, { id: "vault_000000000001", label: "Maison", origin: "https://www.fnac.com", addedAt: 0 });
    assert.ok(!JSON.stringify(res.data).includes(STREET));
    const sent = dashboard.state.calls.find((c) => c.method === "vault.add")!;
    assert.deepEqual(sent.params, {
      kind: "address",
      label: "Maison",
      origin: "https://www.fnac.com",
      secret: { address_line1: STREET, address_line2: "Bâtiment B", postal_code: "69003", city: "Lyon", country: "France" },
    });
  });

  it("sans nom ni complément : « Mon adresse », et rien de vide n'est envoyé", async () => {
    const res = await addAddress({ origin: "leroymerlin.fr", line1: "  3   place Bellecour ", postalCode: "69002", city: "Lyon", country: "France" });
    assert.equal(res.status, 201);
    assert.equal(res.data.address.label, "Mon adresse");
    assert.equal(res.data.address.origin, "https://leroymerlin.fr");
    assert.deepEqual(dashboard.state.calls.find((c) => c.method === "vault.add")!.params.secret, { address_line1: "3 place Bellecour", postal_code: "69002", city: "Lyon", country: "France" });
  });

  it("la liste : le nom et le site, jamais le contenu ; les connexions et les adresses chacune de leur côté", async () => {
    await addAddress(MAISON);
    await add(IMPOTS);
    await addAddress({ ...MAISON, label: "Bureau", origin: "https://www.amazon.fr" });
    const res = await b.request<any>("GET", "/orion/v1/vault/addresses");
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.data.addresses.map((a: any) => [a.label, a.origin]),
      [
        ["Bureau", "https://www.amazon.fr"],
        ["Maison", "https://www.fnac.com"],
      ],
    );
    assert.ok(!JSON.stringify(res.data).includes(STREET));
    const logins = (await b.request<any>("GET", "/orion/v1/vault/logins")).data.logins;
    assert.deepEqual(logins.map((l: any) => l.label), ["Impôts"]);
  });

  it("un champ manquant, un site en http : refusé en mots simples, sans rien envoyer à Hermes", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ ...MAISON, line1: " " }, "Écris le numéro et la rue."],
      [{ ...MAISON, postalCode: undefined }, "Écris le code postal."],
      [{ ...MAISON, city: "" }, "Écris la ville."],
      [{ ...MAISON, country: null }, "Écris le pays."],
      [{ ...MAISON, city: "x".repeat(201) }, "Une ligne de ton adresse a trop de caractères."],
      [{ ...MAISON, origin: "" }, "Écris l'adresse du site."],
      [{ ...MAISON, origin: "http://www.fnac.com" }, "Ce site n'est pas sécurisé (pas de cadenas dans ton navigateur) : Orion n'y range pas ton adresse."],
    ];
    for (const [address, message] of cases) {
      const res = await addAddress(address);
      assert.equal(res.status, 400, message);
      assert.equal(res.data.error.message, message);
    }
    assert.equal(dashboard.state.calls.filter((c) => c.method === "vault.add").length, 0);
  });

  it("la modifier : l'adresse entière, rangée à nouveau, l'ancienne retirée", async () => {
    const old = (await addAddress(MAISON)).data.address;
    const res = await b.request<any>("POST", `/orion/v1/vault/addresses/${old.id}`, { ...MAISON, line1: "5 avenue Foch", line2: "" });
    assert.equal(res.status, 200);
    assert.notEqual(res.data.address.id, old.id);
    assert.equal(res.data.address.label, "Maison");
    assert.deepEqual(
      dashboard.state.items.map((i) => [i.kind, i.origin, i.secret.address_line1, i.secret.address_line2]),
      [["address", "https://www.fnac.com", "5 avenue Foch", undefined]],
    );
  });

  it("modifier une adresse qui n'existe plus, ou avec un champ manquant : rien ne change", async () => {
    const old = (await addAddress(MAISON)).data.address;
    assert.equal((await b.request<any>("POST", `/orion/v1/vault/addresses/${old.id}`, { ...MAISON, city: "" })).status, 400);
    const gone = await b.request<any>("POST", "/orion/v1/vault/addresses/vault_0000000000ff", MAISON);
    assert.equal(gone.status, 404);
    assert.equal(gone.data.error.message, "Cette adresse n'est plus dans ton coffre.");
    assert.deepEqual(dashboard.state.items.map((i) => i.id), [old.id]);
  });

  it("la retirer, puis une qui n'existe plus : 404 ; une connexion ne se retire pas par là", async () => {
    const address = (await addAddress(MAISON)).data.address;
    const login = (await add(IMPOTS)).data.login;
    assert.equal((await b.request("DELETE", `/orion/v1/vault/addresses/${address.id}`)).status, 204);
    assert.equal((await b.request("DELETE", `/orion/v1/vault/addresses/${address.id}`)).status, 404);
    assert.equal((await b.request("DELETE", `/orion/v1/vault/addresses/${login.id}`)).status, 404);
    assert.deepEqual(dashboard.state.items.map((i) => i.id), [login.id]);
  });

  it("le contenu d'une adresse n'est jamais dans le journal du service", async () => {
    const address = (await addAddress(MAISON)).data.address;
    await b.request("POST", `/orion/v1/vault/addresses/${address.id}`, { ...MAISON, line2: `${STREET}-bis` });
    await addAddress({ ...MAISON, origin: "http://www.fnac.com" });
    assert.match(b.logs(), /Coffre : adresse rangée \(www\.fnac\.com\)/);
    assert.ok(!b.logs().includes(STREET));
  });

  it("sans clé : refusé", async () => {
    assert.equal((await addAddress(MAISON, null)).status, 401);
    assert.equal((await b.request("GET", "/orion/v1/vault/addresses", undefined, null)).status, 401);
    assert.equal(dashboard.state.calls.length, 0);
  });
});

describe("un Hermes sans coffre (avant 0.22.5)", () => {
  it("le service ne l'annonce pas, et le dit en mots simples", async () => {
    dashboard.state.hasVault = false;
    await b.stop();
    await b.start();
    await until(() => dashboard.state.calls.some((c) => c.method === "vault.sources"), 10_000, () => b.logs());
    assert.ok(!(await features()).includes("vault"));
    assert.ok(!(await features()).includes("vault-addresses"));
    const res = await add(IMPOTS);
    assert.equal(res.status, 404);
    assert.equal(res.data.error.message, "Ton serveur ne sait pas encore garder tes mots de passe.");
    const address = await addAddress(MAISON);
    assert.equal(address.status, 404);
    assert.equal(address.data.error.message, "Ton serveur ne sait pas encore garder tes adresses.");
  });
});
