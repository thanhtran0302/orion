/**
 * Les codes de connexion reçus par mail (src/codes.ts, ticket #41) : pendant device_login_code, un faux Mac rappelle
 * `/orion/v1/codes/mail` avec sa clé d'appareil, et le service lit une fausse boîte Gmail (le serveur MCP des
 * applications, GMAIL_FETCH_EMAILS et GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID). Le code ne va qu'au Mac, une seule fois.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { bench, KEY, type Bench } from "./bench.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));
const SERVER_KEY = "ors_cle_du_serveur_de_test_0123456789";
const MCP_TOKEN = "jeton-mcp-de-test-assez-long-0123456789";

type Inbox = { messageId: string; sender: string; subject: string; preview: { body: string; subject: string }; messageTimestamp: string; text: string };
const inbox: Inbox[] = [];
const fullReads: string[] = [];
let compte: ReturnType<typeof createServer>;
let issuer = "";
let b: Bench;
let macKey = "";

async function json(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

const mail = (sender: string, subject: string, text: string, minutesAgo = 1): Inbox => ({
  messageId: randomUUID().slice(0, 8),
  sender,
  subject,
  preview: { body: text.slice(0, 80), subject },
  messageTimestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  text,
});

before(async () => {
  compte = createServer(async (req, res) => {
    const reply = (data: unknown, headers: Record<string, string> = {}) => void res.writeHead(200, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(data));
    if (req.headers.authorization !== `Bearer ${SERVER_KEY}`) return void res.writeHead(401).end();
    if (req.url === "/api/connect/accounts") return reply({ accounts: [{ id: "ca_1", toolkit: "gmail", alias: "moi@exemple.fr", status: "active" }] });
    if (req.url === "/api/connect/mcp") {
      const body = await json(req);
      if (body.method === "initialize") return reply({ jsonrpc: "2.0", id: body.id, result: { serverInfo: { name: "faux" } } }, { "Mcp-Session-Id": "s1" });
      if (body.method === "notifications/initialized") return void res.writeHead(202).end();
      const call = body.params.arguments.tools[0];
      let data: unknown = { messages: inbox.map(({ text: _text, ...m }) => m) };
      if (call.tool_slug === "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID") {
        fullReads.push(call.arguments.message_id);
        const m = inbox.find((x) => x.messageId === call.arguments.message_id);
        data = m ? { messageId: m.messageId, sender: m.sender, subject: m.subject, messageText: m.text } : {};
      }
      return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { results: [{ response: { successful: true, data } }] } }) }] } });
    }
    res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => compte.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(compte.address() as AddressInfo).port}`;
  b = await bench({ ORION_MCP_TOKEN: MCP_TOKEN, ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY, DEVICE_WAIT_MS: "6000", CODES_MAIL_EVERY_MS: "0" });
  const out = execFileSync(process.execPath, ["scripts/device-key.ts", "add", "Mac de test"], { cwd: APP, env: { ...process.env, DATABASE_URL: b.database }, encoding: "utf8" });
  macKey = out.trim().split("\n").pop()!;
});
after(async () => {
  await b?.close();
  compte.close();
});

const call = async (name: string, args: Record<string, unknown>) => {
  const res = await fetch(b.url.replace("/orion/v1", "/mcp/mac"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${MCP_TOKEN}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return ((await res.json()) as any).result.content[0].text as string;
};

type Got = { status: number; data: any };

/**
 * Un faux Mac qui permet les codes : à chaque demande, il rappelle `/codes/mail` (sa clé d'appareil) jusqu'à une
 * réponse qui compte, la garde pour le test, et rend à l'agent une phrase sans le code, comme l'app.
 */
async function fakeMac(device: string) {
  const abort = new AbortController();
  const asks: Record<string, unknown>[] = [];
  const got: Got[] = [];
  const query = new URLSearchParams({ device, name: "Mac de test", model: "mac", kinds: "codes" });
  const res = await fetch(`${b.url}/device/channel?${query}`, { headers: { Authorization: `Bearer ${macKey}` }, signal: abort.signal });
  assert.equal(res.status, 200);
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      for (const m of decoder.decode(chunk).matchAll(/data: (\{.*\})/g)) {
        const ask = JSON.parse(m[1]) as { id: string; args: Record<string, unknown> };
        asks.push(ask.args);
        let last: Got = { status: 0, data: null };
        for (let i = 0; i < 30 && typeof ask.args.request === "string"; i++) {
          last = await b.call("/codes/mail", { request: ask.args.request }, macKey);
          if (last.status !== 200 || last.data.found === true || last.data.refused || last.data.elsewhere || last.data.ambiguous) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        got.push(last);
        await b.call("/device/result", { id: ask.id, device, ok: true, text: last.data?.found ? "Le code est tapé dans la page par le Mac." : "Pas de code." }, macKey);
      }
    }
  })().catch(() => {});
  return { asks, got, close: () => abort.abort() };
}

describe("les codes de connexion reçus par mail", () => {
  it("/health annonce « codes-mail »", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("codes-mail"));
  });

  it("la route ne répond qu'à une clé d'appareil, et seulement pour une demande en cours", async () => {
    assert.equal((await b.call("/codes/mail", { request: "x" }, KEY)).status, 403, "la clé de Hermes ne lit pas de code");
    assert.equal((await b.call("/codes/mail", { request: "inconnue" }, macKey)).status, 409);
    assert.equal((await b.call("/codes/mail", {}, macKey)).status, 400);
  });

  it("un mail du site avec le code : au Mac seulement, une seule fois ; le code ne passe ni par l'agent ni par le journal", async () => {
    inbox.length = 0;
    inbox.push(mail("Doctolib <no-reply@doctolib.fr>", "Votre code Doctolib", "Votre code de connexion : 555111"));
    inbox.push(mail("Lumen <no-reply@lumen-demo.fr>", "Connexion à Lumen", "Bonjour,\nQuelqu'un, sans doute toi, essaie d'ouvrir ton compte Lumen depuis un nouvel appareil.\nVotre code de connexion : 482913\nIl expire dans 10 minutes.\n© 2026 Lumen, 75008 Paris"));
    const mac = await fakeMac("mac-1");
    const text = await call("device_login_code", { site: "https://www.lumen-demo.fr/connexion" });
    assert.equal(text, "Le code est tapé dans la page par le Mac.");
    assert.equal(mac.asks.length, 1);
    assert.equal(mac.asks[0].site, "https://www.lumen-demo.fr/connexion");
    assert.match(String(mac.asks[0].request), /^[0-9a-f-]{36}$/);
    const [first] = mac.got;
    assert.equal(first.status, 200);
    assert.deepEqual({ ...first.data, at: 0 }, { found: true, code: "482913", sender: "Lumen", address: "no-reply@lumen-demo.fr", account: "moi@exemple.fr", at: 0 });
    assert.equal((await b.call("/codes/mail", { request: mac.asks[0].request }, macKey)).status, 409, "la demande est finie");
    assert.ok(!b.logs().includes("482913"), "jamais dans le journal du service");
    // Le code n'était pas dans l'aperçu : seul le mail de Lumen a été lu en entier, pas celui de Doctolib.
    assert.deepEqual(fullReads, [inbox[1].messageId]);
    // Un même mail ne sert qu'une fois.
    assert.equal(await call("device_login_code", { site: "lumen-demo.fr" }), "Pas de code.");
    mac.close();
  });

  it("un mail de banque, ou qui parle de paiement : refusé, sans code", async () => {
    inbox.length = 0;
    inbox.push(mail("Lumen <no-reply@lumen-demo.fr>", "Confirmez votre achat Lumen", "Code 482913 pour confirmer votre achat de 49,90 €"));
    const mac = await fakeMac("mac-2");
    await call("device_login_code", { site: "lumen-demo.fr" });
    assert.deepEqual({ ...mac.got[0].data, at: 0 }, { refused: "payment", sender: "Lumen", address: "no-reply@lumen-demo.fr", account: "moi@exemple.fr", at: 0 });
    mac.close();
  });

  it("un site qui ne se lit jamais (une banque) : le Mac ne reçoit même pas de demande pour les mails", async () => {
    const mac = await fakeMac("mac-3");
    await call("device_login_code", { site: "boursobank.com" });
    assert.deepEqual(mac.asks, [{ site: "boursobank.com" }]);
    mac.close();
  });

  it("un lien de connexion du site : le Mac le reçoit pour l'ouvrir ; un lien qui passe par un traceur : seulement où il mène", async () => {
    inbox.length = 0;
    inbox.push(mail("Lumen <bonjour@lumen-demo.fr>", "Ton lien pour te connecter", '<p>Bonjour</p><a href="https://www.lumen-demo.fr/auth/magic?token=t0k3n&amp;u=8">Se connecter</a><a href="https://www.lumen-demo.fr/aide">Aide</a>'));
    const mac = await fakeMac("mac-4");
    await call("device_login_code", { site: "lumen-demo.fr" });
    assert.deepEqual({ ...mac.got[0].data, at: 0 }, { found: true, link: "https://www.lumen-demo.fr/auth/magic?token=t0k3n&u=8", sender: "Lumen", address: "bonjour@lumen-demo.fr", account: "moi@exemple.fr", at: 0 });
    inbox.length = 0;
    inbox.push(mail("Lumen <bonjour@lumen-demo.fr>", "Ton lien pour te connecter", '<a href="https://click.tracker-mail.com/ls/click?upn=abc&login=1">Se connecter</a>'));
    await call("device_login_code", { site: "lumen-demo.fr" });
    assert.deepEqual({ ...mac.got[1].data, at: 0 }, { found: false, elsewhere: "click.tracker-mail.com", sender: "Lumen", address: "bonjour@lumen-demo.fr", account: "moi@exemple.fr", at: 0 });
    mac.close();
  });

  it("deux expéditeurs du site avec deux codes différents : on ne devine pas", async () => {
    inbox.length = 0;
    inbox.push(mail("Lumen <no-reply@lumen-demo.fr>", "Ton code Lumen : 111222", "x"));
    inbox.push(mail("Lumen Pro <pro@mail.lumen-demo.fr>", "Ton code Lumen : 333444", "x", 2));
    const mac = await fakeMac("mac-5");
    await call("device_login_code", { site: "lumen-demo.fr" });
    assert.deepEqual(mac.got[0].data, { found: false, ambiguous: true });
    mac.close();
  });
});
