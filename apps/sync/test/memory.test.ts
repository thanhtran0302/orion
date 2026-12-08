/**
 * La mémoire de l'agent (`src/memory.ts`) : le service la lit par le tableau de bord de Hermes (ici un faux), dans le
 * dossier du profil, sans faire travailler l'agent.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { bench, KEY, type Bench } from "./bench.ts";

const SERVE_TOKEN = "jeton-du-tableau-de-bord";
const HOME = "/home/agent/.hermes";
/** Les fichiers du faux tableau de bord, par chemin. */
const files = new Map<string, string>();
const asked: { path: string | null; profile: string | null }[] = [];
let down = false;
let serve: Server;
let b: Bench;

before(async () => {
  serve = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.headers.authorization !== `Bearer ${SERVE_TOKEN}`) return void res.writeHead(401).end();
    if (down) return void res.writeHead(500).end();
    if (url.pathname === "/api/profiles") {
      const profiles = [{ name: "default", path: HOME, is_default: true }, { name: "lea", path: `${HOME}/profiles/lea/`, is_default: false }];
      return void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ profiles }));
    }
    if (url.pathname !== "/api/fs/download") return void res.writeHead(404).end();
    const path = url.searchParams.get("path");
    asked.push({ path, profile: url.searchParams.get("profile") });
    const content = path ? files.get(path) : undefined;
    if (content === undefined) return void res.writeHead(404, { "Content-Type": "application/json" }).end('{"detail":"Not found"}');
    res.writeHead(200, { "Content-Type": "text/markdown" }).end(content);
  });
  await new Promise<void>((resolve) => serve.listen(0, "127.0.0.1", resolve));
  b = await bench({ HERMES_SERVE_URL: `http://127.0.0.1:${(serve.address() as AddressInfo).port}`, HERMES_SERVE_TOKEN: SERVE_TOKEN });
});
after(async () => {
  await b.close();
  await new Promise((resolve) => serve.close(resolve));
});
beforeEach(() => {
  files.clear();
  asked.length = 0;
  down = false;
});

const memory = (query = "", key: string | null = KEY) => fetch(`${b.url}/memory${query}`, { headers: key ? { Authorization: `Bearer ${key}` } : {} });

describe("la mémoire de l'agent", () => {
  it("le service l'annonce", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("memory"));
  });

  it("ses notes et ce qu'il sait de l'utilisateur, tels quels (sans la marque d'ordre des octets)", async () => {
    files.set(`${HOME}/memories/MEMORY.md`, "Préfère les réponses courtes\n§\nCherche une box internet");
    files.set(`${HOME}/memories/USER.md`, "﻿Habite à Lyon");
    const res = await memory();
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { memory: "Préfère les réponses courtes\n§\nCherche une box internet", user: "Habite à Lyon" });
  });

  it("un fichier pas encore créé est une mémoire vide", async () => {
    files.set(`${HOME}/memories/USER.md`, "Habite à Lyon");
    assert.deepEqual(await (await memory()).json(), { memory: "", user: "Habite à Lyon" });
  });

  it("un agent à profil dédié : le dossier de son profil, demandé avec son profil", async () => {
    files.set(`${HOME}/profiles/lea/memories/MEMORY.md`, "Suit le budget");
    assert.deepEqual(await (await memory("?profile=lea")).json(), { memory: "Suit le budget", user: "" });
    assert.ok(asked.every((a) => a.profile === "lea" && a.path?.startsWith(`${HOME}/profiles/lea/memories/`)));
  });

  it("un profil inconnu : 404", async () => {
    const res = await memory("?profile=inconnu");
    assert.equal(res.status, 404);
    assert.equal(asked.length, 0);
  });

  it("le tableau de bord en panne : 503, en mots simples", async () => {
    files.set(`${HOME}/memories/USER.md`, "Habite à Lyon");
    down = true;
    const res = await memory();
    assert.equal(res.status, 503);
    assert.equal(((await res.json()) as { error: { message: string } }).error.message, "La mémoire est momentanément indisponible.");
  });

  it("sans clé : refusé", async () => {
    assert.equal((await memory("", null)).status, 401);
  });
});
