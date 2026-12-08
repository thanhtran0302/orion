/**
 * Les documents de l'utilisateur (`src/documents.ts`) : gardés dans un dossier du serveur, une fiche par document dans
 * la synchro, un plafond, et seul le service écrit les fiches.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { cleanName } from "../src/documents.ts";
import { bench, everything, KEY, type Bench } from "./bench.ts";

let b: Bench;
let dir: string;
const MCP_TOKEN = "jeton-mcp-de-test-assez-long-0123456789";

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "orion-documents-"));
  // Un plafond d'1 Mo et des morceaux de 64 Ko, pour les tester sans envoyer des gigaoctets.
  b = await bench({ DOCUMENTS_DIR: dir, DOCUMENTS_QUOTA_MB: "1", DOCUMENTS_CHUNK_KB: "64", ORION_MCP_TOKEN: MCP_TOKEN });
});
after(async () => {
  await b.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, path: string, body?: unknown, key: string | null = KEY): Promise<{ status: number; data: any }> {
  const res = await fetch(b.url + path, {
    method,
    headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

const b64 = (text: string) => Buffer.from(text).toString("base64");
const upload = (name: string, content: string, extra: Record<string, unknown> = {}) =>
  call("POST", "/documents", { name, mime: "application/pdf", data: b64(content), ...extra });
const fiche = async (id: string) => (await everything(b)).filter((c) => c.kind === "document" && c.id === id).at(-1);

describe("le nom d'un fichier", () => {
  it("200 octets au plus (Linux en permet 255), coupé entre deux caractères, extension gardée", () => {
    const chinese = cleanName(`${"文".repeat(300)}.pdf`);
    assert.ok(Buffer.byteLength(chinese) <= 200);
    assert.ok(chinese.endsWith("文.pdf"));
    const emoji = cleanName(`${"😀".repeat(100)}.png`);
    assert.ok(emoji.isWellFormed() && Buffer.byteLength(emoji) <= 200 && emoji.endsWith(".png"));
    assert.equal(cleanName("Facture mars.pdf"), "Facture mars.pdf");
    assert.equal(cleanName(`${"a".repeat(200)}.docx`).length, 150);
  });
});

describe("garder un document", () => {
  it("le fichier arrive dans son dossier, sous son nom, avec son texte, et sa fiche part par la synchro", async () => {
    const res = await upload("CV Thanh Tran.pdf", "%PDF-1.7 cv", { text: "Thanh Tran\nLead dev chez Acme depuis 2025", source: { conversationId: "c1", messageId: "m1" } });
    assert.equal(res.status, 201);
    const doc = res.data.document;
    assert.match(doc.id, /^[0-9a-f]{16}$/);
    assert.equal(doc.path, join(dir, doc.id, "CV Thanh Tran.pdf"));
    assert.equal(readFileSync(doc.path, "utf8"), "%PDF-1.7 cv");
    assert.equal(readFileSync(doc.textPath, "utf8"), "Thanh Tran\nLead dev chez Acme depuis 2025");
    assert.equal(doc.textChars, 41);
    assert.equal(doc.size, 11);
    // L'agent lit le fichier, sans pouvoir l'écrire : lisible par le groupe, rien pour les autres.
    assert.equal(statSync(doc.path).mode & 0o777, 0o640);

    const synced = await fiche(doc.id);
    assert.equal(synced?.device, "orion-sync");
    assert.equal(synced?.data.name, "CV Thanh Tran.pdf");
    assert.deepEqual(synced?.data.source, { conversationId: "c1", messageId: "m1" });
  });

  it("un nom dangereux devient un nom sûr", async () => {
    const { data } = await upload("../../etc/.passwd\n.pdf", "x");
    assert.equal(data.document.name, "etc .passwd .pdf");
    assert.ok(data.document.path.startsWith(join(dir, data.document.id) + "/"));
    // Jamais un nom caché : il ne peut pas prendre la place du texte (.texte.txt).
    assert.equal((await upload(". .texte.txt", "x")).data.document.name, "texte.txt");
  });

  it("refuse un fichier vide, ou un envoi mal formé", async () => {
    assert.equal((await upload("vide.pdf", "")).status, 400);
    assert.equal((await call("POST", "/documents", { name: "a.pdf" })).status, 400);
  });

  it("un appareil ne peut pas écrire une fiche lui-même", async () => {
    const res = await call("POST", "/changes", { device: "mac", changes: [{ kind: "document", id: "0123456789abcdef", data: { name: "x", path: "/etc/passwd" }, at: Date.now() }] });
    assert.equal(res.status, 400);
  });

  it("seulement avec la clé, et le service l'annonce", async () => {
    assert.equal((await upload("a.pdf", "x").then(() => call("GET", "/documents", undefined, null))).status, 401);
    assert.ok((await b.call("/health")).data.features.includes("documents"));
  });
});

describe("lire, renommer, décrire, remplacer, supprimer", () => {
  it("le fichier et son texte, pour l'aperçu ou le téléchargement", async () => {
    const { data } = await upload("Facture.pdf", "%PDF facture", { text: "Facture EDF" });
    const id = data.document.id;
    const inline = await fetch(`${b.url}/documents/${id}/file`, { headers: { Authorization: `Bearer ${KEY}` } });
    assert.equal(inline.headers.get("content-type"), "application/pdf");
    assert.equal(inline.headers.get("content-disposition"), "inline; filename*=UTF-8''Facture.pdf");
    assert.equal(await inline.text(), "%PDF facture");
    const download = await fetch(`${b.url}/documents/${id}/file?download=1`, { headers: { Authorization: `Bearer ${KEY}` } });
    assert.match(download.headers.get("content-disposition") ?? "", /^attachment;/);
    await download.arrayBuffer();
    const text = await fetch(`${b.url}/documents/${id}/text`, { headers: { Authorization: `Bearer ${KEY}` } });
    assert.equal(await text.text(), "Facture EDF");
  });

  it("renommer déplace le fichier ; décrire garde ce que l'agent en dit", async () => {
    const { data } = await upload("Document (3).pdf", "%PDF cv", { text: "CV" });
    const id = data.document.id;
    const res = await call("PATCH", `/documents/${id}`, { name: "CV Thanh.pdf", category: "CV", description: "CV de Thanh, dernier poste chez Acme", date: "mars 2026" });
    assert.equal(res.status, 200);
    assert.equal(res.data.document.path, join(dir, id, "CV Thanh.pdf"));
    assert.ok(existsSync(join(dir, id, "CV Thanh.pdf")));
    assert.ok(!existsSync(join(dir, id, "Document (3).pdf")));
    assert.equal((await fiche(id))?.data.category, "CV");

    const cleared = await call("PATCH", `/documents/${id}`, { date: null });
    assert.equal(cleared.data.document.date, undefined);
    assert.equal(cleared.data.document.category, "CV");
  });

  it("une nouvelle version garde la fiche et la catégorie, efface la description", async () => {
    const { data } = await upload("CV 2025.pdf", "ancien", { text: "ancien" });
    const id = data.document.id;
    await call("PATCH", `/documents/${id}`, { category: "CV", description: "ancien CV" });
    const res = await call("PUT", `/documents/${id}`, { name: "CV 2026.pdf", mime: "application/pdf", data: b64("nouveau") });
    assert.equal(res.status, 200);
    const doc = res.data.document;
    assert.equal(doc.id, id);
    assert.equal(doc.category, "CV");
    assert.equal(doc.description, undefined);
    assert.equal(doc.addedAt, data.document.addedAt);
    assert.equal(readFileSync(join(dir, id, "CV 2026.pdf"), "utf8"), "nouveau");
    assert.ok(!existsSync(join(dir, id, "CV 2025.pdf")), "l'ancienne version est partie");
    assert.equal(doc.textPath, undefined, "pas de texte pour la nouvelle version");
    assert.ok(!existsSync(join(dir, id, ".texte.txt")));
  });

  it("supprimer retire le dossier, et la fiche disparaît des appareils", async () => {
    const { data } = await upload("Brouillon.pdf", "x");
    const id = data.document.id;
    assert.equal((await call("DELETE", `/documents/${id}`)).status, 200);
    assert.ok(!existsSync(join(dir, id)));
    assert.equal((await fiche(id))?.data, null);
    assert.equal((await call("DELETE", `/documents/${id}`)).status, 404);
    assert.equal((await fetch(`${b.url}/documents/${id}/file`, { headers: { Authorization: `Bearer ${KEY}` } })).status, 404);
  });

  it("un identifiant qui n'en est pas un ne sort jamais du dossier", async () => {
    for (const id of ["..", "%2e%2e", "abc", "0123456789ABCDEF"]) {
      assert.equal((await fetch(`${b.url}/documents/${id}/file`, { headers: { Authorization: `Bearer ${KEY}` } })).status, 404, id);
    }
  });
});

describe("le plafond", () => {
  it("compte la place prise, et refuse ce qui dépasse", async () => {
    const before = (await call("GET", "/documents")).data;
    assert.equal(before.quota, 1024 * 1024);
    const big = "x".repeat(1024 * 1024 - before.used + 1);
    const res = await upload("Gros.pdf", big);
    assert.equal(res.status, 507);
    assert.match(res.data.error.message, /full|doesn't fit/);

    const fits = await upload("Juste.pdf", "x".repeat(1024 * 1024 - before.used));
    assert.equal(fits.status, 201);
    assert.equal((await call("GET", "/documents")).data.used, 1024 * 1024);
    await call("DELETE", `/documents/${fits.data.document.id}`);
    assert.equal((await call("GET", "/documents")).data.used, before.used);
  });
});

describe("envoyer par morceaux", () => {
  const CHUNK = 64 * 1024;
  const start = (body: Record<string, unknown>) => call("POST", "/documents/uploads", { mime: "video/mp4", ...body });
  async function chunk(id: string, offset: number, bytes: Uint8Array): Promise<{ status: number; data: any }> {
    const res = await fetch(`${b.url}/documents/uploads/${id}?offset=${offset}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/octet-stream" },
      body: bytes,
    });
    return { status: res.status, data: await res.json() };
  }
  /** Un fichier envoyé en entier, morceau par morceau. */
  async function send(name: string, file: Buffer, extra: Record<string, unknown> = {}) {
    const started = await start({ name, size: file.length, ...extra });
    assert.equal(started.status, 201, JSON.stringify(started.data));
    const { id, chunk: size } = started.data.upload;
    for (let offset = 0; offset < file.length; offset += size) assert.equal((await chunk(id, offset, file.subarray(offset, offset + size))).status, 200);
    return call("POST", `/documents/uploads/${id}`);
  }
  const file = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7) % 251));

  it("le service l'annonce, et donne la taille des morceaux", async () => {
    assert.ok((await b.call("/health")).data.features.includes("uploads"));
    const { data } = await start({ name: "a.mp4", size: 10 });
    assert.match(data.upload.id, /^[0-9a-f]{24}$/);
    assert.equal(data.upload.chunk, CHUNK);
    await call("DELETE", `/documents/uploads/${data.upload.id}`);
  });

  it("un fichier de plusieurs morceaux devient un document, à l'octet près, sans plafond par fichier", async () => {
    const content = file(5 * CHUNK + 123);
    const res = await send("Vacances.mp4", content, { text: "sous-titres", source: { conversationId: "c2", messageId: "m2" } });
    assert.equal(res.status, 201);
    const doc = res.data.document;
    assert.match(doc.id, /^[0-9a-f]{16}$/);
    assert.equal(doc.size, content.length);
    assert.equal(doc.path, join(dir, doc.id, "Vacances.mp4"));
    assert.ok(readFileSync(doc.path).equals(content));
    assert.equal(readFileSync(doc.textPath, "utf8"), "sous-titres");
    assert.equal(statSync(doc.path).mode & 0o777, 0o640);
    assert.deepEqual((await fiche(doc.id))?.data.source, { conversationId: "c2", messageId: "m2" });
    await call("DELETE", `/documents/${doc.id}`);
  });

  it("un morceau renvoyé remplace le précédent ; un morceau en avance, trop gros, ou une fin trop tôt sont refusés", async () => {
    const content = file(2 * CHUNK + 10);
    const { id } = (await start({ name: "Film.mp4", size: content.length })).data.upload;
    assert.equal((await chunk(id, CHUNK, content.subarray(CHUNK, 2 * CHUNK))).status, 409, "en avance");
    assert.equal((await chunk(id, 0, file(CHUNK + 1))).status, 413, "plus gros qu'un morceau");
    assert.equal((await chunk(id, 0, content.subarray(0, CHUNK))).data.received, CHUNK);
    // La réponse s'était perdue : l'app renvoie le même morceau.
    assert.equal((await chunk(id, 0, content.subarray(0, CHUNK))).data.received, CHUNK);
    assert.equal((await call("POST", `/documents/uploads/${id}`)).status, 409, "pas fini");
    assert.equal((await chunk(id, CHUNK, content.subarray(CHUNK, 2 * CHUNK))).status, 200);
    assert.equal((await chunk(id, 2 * CHUNK, file(11))).status, 413, "plus long que le fichier annoncé");
    assert.equal((await chunk(id, 2 * CHUNK, content.subarray(2 * CHUNK))).data.received, content.length);
    const doc = (await call("POST", `/documents/uploads/${id}`)).data.document;
    assert.ok(readFileSync(doc.path).equals(content));
    assert.equal((await call("POST", `/documents/uploads/${id}`)).status, 404, "déjà fini");
    await call("DELETE", `/documents/${doc.id}`);
  });

  it("la place est retenue dès le début : deux envois ne dépassent pas le plafond ensemble", async () => {
    const { used, quota } = (await call("GET", "/documents")).data;
    const size = Math.floor((quota - used) * 0.6);
    const first = await start({ name: "Un.mp4", size });
    assert.equal(first.status, 201);
    const second = await start({ name: "Deux.mp4", size });
    assert.equal(second.status, 507);
    assert.match(second.data.error.message, /doesn't fit: \d+ KB left/);
    assert.equal((await start({ name: "Énorme.mp4", size: quota + 1 })).status, 507, "plus gros que tout le plafond");

    // Abandonné : le morceau de fichier part, et la place revient.
    const id = first.data.upload.id;
    await chunk(id, 0, file(CHUNK));
    assert.ok(existsSync(join(dir, ".envois", id)));
    assert.equal(statSync(join(dir, ".envois")).mode & 0o777, 0o700, "l'agent ne lit pas les envois en cours");
    assert.equal((await call("DELETE", `/documents/uploads/${id}`)).status, 200);
    assert.ok(!existsSync(join(dir, ".envois", id)));
    const again = await start({ name: "Deux.mp4", size });
    assert.equal(again.status, 201);
    await call("DELETE", `/documents/uploads/${again.data.upload.id}`);
  });

  it("une nouvelle version par morceaux garde la fiche et la catégorie", async () => {
    const { data } = await upload("Plan.pdf", "v1", { text: "v1" });
    const id = data.document.id;
    await call("PATCH", `/documents/${id}`, { category: "Maison" });
    const content = file(3 * CHUNK);
    const res = await send("Plan v2.pdf", content, { mime: "application/pdf", replace: id });
    assert.equal(res.status, 201);
    assert.equal(res.data.document.id, id);
    assert.equal(res.data.document.category, "Maison");
    assert.ok(readFileSync(join(dir, id, "Plan v2.pdf")).equals(content));
    assert.ok(!existsSync(join(dir, id, "Plan.pdf")));
    assert.equal((await start({ name: "x.pdf", size: 3, replace: "0000000000000000" })).status, 404);
    await call("DELETE", `/documents/${id}`);
  });

  it("refuse un fichier vide, une taille absurde, un envoi inconnu", async () => {
    assert.equal((await start({ name: "vide.mp4", size: 0 })).status, 400);
    assert.equal((await start({ name: "x.mp4", size: -1 })).status, 400);
    assert.equal((await start({ name: "x.mp4", size: "12" })).status, 400);
    assert.equal((await chunk("0".repeat(24), 0, file(10))).status, 404);
    assert.equal((await fetch(`${b.url}/documents/uploads/${"0".repeat(24)}`, { method: "PUT", headers: { Authorization: `Bearer ${KEY}` }, body: "x" })).status, 400, "sans position");
  });
});

describe("l'outil document_text (serveur MCP orion-documents)", () => {
  async function mcp(body: unknown, token: string | null = MCP_TOKEN) {
    const res = await fetch(b.url.replace("/orion/v1", "/mcp/documents"), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  }
  const read = async (args: Record<string, unknown>) =>
    (await mcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "document_text", arguments: args } })).data.result;

  it("se présente et donne un seul outil", async () => {
    const init = await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    assert.equal(init.data.result.serverInfo.name, "orion-documents");
    const list = await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.deepEqual(list.data.result.tools.map((t: any) => t.name), ["document_text"]);
  });

  it("refuse sans la clé de Hermes", async () => {
    assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, null)).status, 401);
    assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "autre")).status, 401);
  });

  it("lit le texte d'un document par son identifiant, par morceaux", async () => {
    const doc = (await upload("Bail.pdf", "%PDF bail", { text: "Bail de location\n" + "x".repeat(70_000) })).data.document;
    const first = await read({ id: doc.id });
    assert.ok(!first.isError);
    assert.match(first.content[0].text, /^“Bail\.pdf”:\n\nBail de location\n/);
    assert.match(first.content[0].text, /“Bail\.pdf”:\n\nBail de location\n/);
    const next = await read({ id: doc.id, offset: 60_000 });
    assert.match(next.content[0].text, /“Bail\.pdf”, from character 60000:\n\n/);
    assert.doesNotMatch(next.content[0].text, /redemande avec offset/);
  });

  it("une image sans texte : le dit ; un identifiant inconnu ou un chemin : refusé", async () => {
    const photo = (await call("POST", "/documents", { name: "Carte.png", mime: "image/png", data: b64("png") })).data.document;
    assert.match((await read({ id: photo.id })).content[0].text, /“Carte\.png” has no text \(image or scanned document\): look at it with vision_analyze and its path, /);
    for (const id of ["0000000000000000", "../../etc/passwd", "/etc/passwd", 42]) {
      const result = await read({ id });
      assert.equal(result.isError, true, String(id));
    }
  });
});
