/**
 * Les fichiers que les agents donnent à l'utilisateur (`src/files.ts`) : le service les lit par le tableau de bord de
 * Hermes (ici un faux), et ne laisse passer que les documents, images et archives.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { bench, KEY, type Bench } from "./bench.ts";

const SERVE_TOKEN = "jeton-du-tableau-de-bord";
const asked: { path: string | null; profile: string | null }[] = [];
let serve: Server;
let b: Bench;

before(async () => {
  // Le tableau de bord de Hermes : un PDF, un fichier sensible qu'il refuse, et rien d'autre.
  serve = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.headers.authorization !== `Bearer ${SERVE_TOKEN}`) return void res.writeHead(401).end();
    const path = url.searchParams.get("path");
    asked.push({ path, profile: url.searchParams.get("profile") });
    if (url.pathname !== "/api/fs/download") return void res.writeHead(404).end();
    if (path === "/home/agent/Rapport final.pdf") return void res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": "8" }).end("%PDF-1.7");
    if (path === "/home/agent/secrets.txt") return void res.writeHead(403, { "Content-Type": "application/json" }).end('{"detail":"Access to sensitive files is not allowed"}');
    res.writeHead(404, { "Content-Type": "application/json" }).end('{"detail":"Not found"}');
  });
  await new Promise<void>((resolve) => serve.listen(0, "127.0.0.1", resolve));
  b = await bench({ HERMES_SERVE_URL: `http://127.0.0.1:${(serve.address() as AddressInfo).port}`, HERMES_SERVE_TOKEN: SERVE_TOKEN });
});
after(async () => {
  await b.close();
  await new Promise((resolve) => serve.close(resolve));
});

const download = (path: string, extra = "", key: string | null = KEY) =>
  fetch(`${b.url}/files?path=${encodeURIComponent(path)}${extra}`, { headers: key ? { Authorization: `Bearer ${key}` } : {} });

describe("télécharger le fichier d'un agent", () => {
  it("le fichier arrive, avec son nom, sans dire où il était", async () => {
    const res = await download("/home/agent/Rapport final.pdf");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    assert.equal(res.headers.get("content-disposition"), "attachment; filename*=UTF-8''Rapport%20final.pdf");
    assert.equal(await res.text(), "%PDF-1.7");
    assert.deepEqual(asked.at(-1), { path: "/home/agent/Rapport final.pdf", profile: null });
  });

  it("par le profil dédié de l'agent", async () => {
    await (await download("/home/agent/Rapport final.pdf", "&profile=lea")).arrayBuffer();
    assert.equal(asked.at(-1)?.profile, "lea");
  });

  it("refuse ce qui n'est pas un document, sans même le demander à Hermes", async () => {
    const before = asked.length;
    for (const path of ["/etc/passwd", "/home/agent/.env", "relatif/rapport.pdf", "/home/agent/script.sh"]) {
      const res = await download(path);
      assert.equal(res.status, 403, path);
      assert.match(((await res.json()) as any).error.message, /This file can't be downloaded\./);
    }
    assert.equal(asked.length, before);
  });

  it("ce que Hermes refuse, ou qui n'existe plus", async () => {
    assert.equal((await download("/home/agent/secrets.txt")).status, 403);
    const gone = await download("/home/agent/Ancien.pdf");
    assert.equal(gone.status, 404);
    assert.equal(((await gone.json()) as any).error.message, "This file no longer exists.");
  });

  it("seulement avec la clé, et le service l'annonce", async () => {
    assert.equal((await download("/home/agent/Rapport final.pdf", "", null)).status, 401);
    assert.ok((await b.call("/health")).data.features.includes("files"));
  });
});

describe("le serveur d'un client : le tableau de bord sans l'écran (HERMES_SCREEN=false)", () => {
  it("les fichiers, mais pas l'écran", async () => {
    assert.ok((await b.call("/health")).data.features.includes("screen"), "sans réglage, l'écran est annoncé");
    await b.stop();
    await b.start({ HERMES_SCREEN: "false" });
    const { features } = (await b.call("/health")).data;
    assert.ok(features.includes("files"));
    assert.ok(!features.includes("screen"));
  });
});
