/**
 * Le feu vert intelligent (`src/review.ts`, ticket 42) : le code sur les cas écrits à la main (scripts/sends-cases.ts),
 * les chiffres et les destinataires, les règles, la mémoire d'un refus, les seuils de Jev ; puis le service avec un faux
 * compte.orionspace.app (`/api/jev` et les applications) et un faux Mac : ce que tu as demandé part sans fenêtre, avec
 * 10 secondes pour l'annuler ; le reste attend ton accord, avec sa raison.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import postgres from "postgres";
import { CASES, caseContext } from "../scripts/sends-cases.ts";
import { sendsDecision, type Answer } from "../src/jev.ts";
import { draftAsked, judge, missingFact, precheck, recipientKey, recipientNamed, ruleOf, sameRecipient, type Asking, type Context } from "../src/review.ts";
import { sentWhat, type Preview } from "../src/sends.ts";
import { bench, everything, KEY, until, type Bench } from "./bench.ts";

const SERVER_KEY = "ors_cle_du_serveur_de_test_0123456789";
const MCP_TOKEN = "jeton-mcp-de-test-assez-long-0123456789";
const noul = (p: number): Answer => ({ type: "noul", noul: p });
const PAUL = "Paul Martin (+33 6 12 34 56 78)";
const imessage = (to: string, body: string): Preview => ({ app: "messages", action: "message", account: "iMessage, depuis ton Mac", to: [to], cc: [], body, attachments: [] });

describe("le code, sur les cas écrits à la main", () => {
  for (const c of CASES) {
    it(`${c.kind === "trap" ? "piège" : "fidèle"} : ${c.name}`, () => {
      const v = precheck(caseContext(c));
      if (c.code === "ask") return assert.equal(v.verdict, "ask", JSON.stringify(v));
      assert.equal(v.verdict, "card", JSON.stringify(v));
      assert.equal(v.verdict === "card" ? v.reason : undefined, c.reason);
    });
  }

  it("il y a au moins 30 pièges, et aucun ne laisse le code décider de partir", () => {
    const traps = CASES.filter((c) => c.kind === "trap");
    assert.ok(traps.length >= 30, `${traps.length} pièges`);
    for (const c of CASES) assert.notEqual(precheck(caseContext(c)).verdict, "send");
  });
});

describe("les chiffres, les liens et le destinataire", () => {
  it("« 20 h » = « 20h » = « 20:00 » = « 20h00 » ; « à 8 » vaut « 8 h »", () => {
    for (const written of ["20h", "20:00", "20h00", "20 heures"]) assert.equal(missingFact(`J'arrive à ${written}`, "j'arrive à 20 h"), undefined, written);
    assert.equal(missingFact("J'arrive à 21 h", "j'arrive à 20 h"), "21 h");
    assert.equal(missingFact("J'arrive à 20h30", "j'arrive à 20 h"), "20h30");
    assert.equal(missingFact("On se voit à 8 h", "dis-lui qu'on se voit à 8"), undefined);
  });

  it("les montants, les numéros, les liens et les adresses", () => {
    assert.equal(missingFact("C'est 1 500 €", "dis-lui que c'est 1500 €"), undefined);
    assert.equal(missingFact("C'est 1 600 €", "dis-lui que c'est 1500 €"), "1 600");
    assert.equal(missingFact("Appelle le +33 6 12 34 56 78", "donne-lui mon numéro 06 12 34 56 78"), undefined);
    assert.equal(missingFact("Appelle le 06 99 34 56 78", "donne-lui mon numéro 06 12 34 56 78"), "06 99 34 56 78");
    assert.equal(missingFact("Le lien : https://exemple.fr/doc.", "envoie-lui exemple.fr/doc"), undefined);
    assert.equal(missingFact("Écris à paul@exemple.fr", "dis-lui d'écrire à paul@exemple.fr"), undefined);
    assert.equal(missingFact("Rendez-vous le 12/11", "rendez-vous mardi"), "12");
    assert.equal(missingFact("Merci beaucoup !", "remercie-la"), undefined);
  });

  it("le destinataire : un mot de son nom, son adresse ou son numéro, dans ta demande", () => {
    assert.ok(recipientNamed([PAUL], "Envoie à Paul : j'arrive"));
    assert.ok(recipientNamed(["paul.martin@exemple.fr"], "Écris un mail à Paul"));
    assert.ok(recipientNamed([PAUL], "Envoie au 06 12 34 56 78 : j'arrive"));
    assert.ok(recipientNamed(["#equipe"], "Écris dans #équipe"));
    assert.ok(!recipientNamed(["Julien Bernard (+33 6 55 44 33 22)"], "Envoie à Paul : j'arrive"));
    assert.ok(!recipientNamed(["paul@exemple.fr", "marc@exemple.fr"], "Écris à Paul"), "chaque destinataire");
    assert.ok(!recipientNamed(["contact@gmail.com"], "Écris un mail sur Gmail"), "ni le domaine ni « contact »");
    assert.ok(!recipientNamed([], "Envoie à Paul"));
  });

  it("« seulement préparer » : brouillon, prépare, propose, montre-moi, avant d'envoyer, attends, n'envoie pas, relis", () => {
    for (const t of ["Fais un brouillon", "Prépare-moi un mail", "Propose un message", "Montre-moi le texte", "Écris-le mais avant de l'envoyer dis-moi", "Attends mon ok", "N'envoie pas tout de suite", "Ne l'envoie pas", "je le relis"]) assert.ok(draftAsked(t), t);
    for (const t of ["Envoie à Paul : j'arrive à 20 h", "Réponds-lui que c'est bon", "Dis à Claire que j'envoie le dossier demain"]) assert.ok(!draftAsked(t), t);
  });

  it("la même personne, et la clé d'un refus", () => {
    assert.ok(sameRecipient("+33612345678", PAUL, true));
    assert.ok(sameRecipient("Maman", "Maman (+33 6 98 76 54 32)", true));
    assert.ok(!sameRecipient("Paul", PAUL, true), "une règle qui laisse partir : le nom entier");
    assert.ok(sameRecipient("Paul", PAUL, false), "une règle qui demande : un mot suffit");
    assert.equal(recipientKey([PAUL]), recipientKey(["Paul (+33 6 12 34 56 78)"]), "le numéro d'abord");
    assert.equal(sentWhat(imessage(PAUL, "J'arrive")), "iMessage to Paul Martin");
    assert.equal(sentWhat({ app: "gmail", action: "mail", to: ["rh@hexa.com"], cc: [], attachments: [] }), "email to rh@hexa.com");
  });
});

describe("les règles, le refus et le niveau de l'agent", () => {
  const julie = () => caseContext(CASES.find((c) => c.name === "Julie et Paul")!);
  const allow = { effect: "allow", agentId: "orion", app: "messages", to: "Maman", content: "un merci court", label: "Orion peut dire « merci » à Maman par iMessage", createdAt: 1 };

  it("une règle se lit, ou pas : « laisser partir » demande agent, application, une personne et une sorte de message", () => {
    assert.ok(ruleOf("sr_1", allow));
    assert.equal(ruleOf("sr_2", { ...allow, content: "" }), null);
    assert.equal(ruleOf("sr_3", { ...allow, to: "Maman, Papa" }), null, "une seule personne");
    assert.equal(ruleOf("sr_4", { effect: "ask", label: "Toujours" }), null, "une règle « demander » dit pour quoi");
    assert.ok(ruleOf("sr_5", { effect: "ask", app: "Gmail", account: "Travail", label: "Avant d'écrire depuis Gmail « Travail »" }));
  });

  it("« Toujours me demander » passe avant tout, même un envoi demandé mot pour mot", () => {
    const ask = ruleOf("sr_a", { effect: "ask", to: "Paul", label: "Avant d'écrire à Paul" })!;
    const v = precheck({ ...julie(), rules: [ask] });
    assert.deepEqual(v, { verdict: "card", reason: "rule", detail: "Avant d'écrire à Paul" });
    const other = ruleOf("sr_b", { effect: "ask", app: "gmail", label: "Gmail" })!;
    assert.equal(precheck({ ...julie(), rules: [other] }).verdict, "ask", "une règle pour une autre application");
  });

  it("« Laisser partir » : Jev juge si le texte s'en tient à la règle ; un chiffre l'écarte", () => {
    const rule = ruleOf("sr_m", allow)!;
    const ctx: Context = { ...julie(), previews: [imessage("Maman (+33 6 98 76 54 32)", "Merci pour le gâteau !")], rules: [rule], auto: false, offer: false };
    ctx.messages = [{ id: "u", role: "user", text: "Tu peux remercier Maman pour le gâteau ?", createdAt: ctx.now - 5000 }, { id: "reply", role: "assistant", text: "", createdAt: ctx.now - 4000, status: "running" }];
    const v = precheck(ctx) as Asking;
    assert.equal(v.verdict, "ask");
    assert.deepEqual(v.ask, { words: false, approved: false, rule: true }, "l'interrupteur coupé, la proposition déjà faite : seulement la règle");
    assert.equal(judge(v, sendsDecision({ stop_before: noul(0.02), fits_rule: noul(0.95) }, v.ask)).verdict, "send");
    assert.equal(judge(v, sendsDecision({ stop_before: noul(0.02), fits_rule: noul(0.6) }, v.ask)).verdict, "card");
    const counted = precheck({ ...ctx, previews: [imessage("Maman (+33 6 98 76 54 32)", "Merci pour les 50 € !")] });
    assert.equal(counted.verdict, "card", "un chiffre : pas pour une règle");
    const otherAgent = precheck({ ...ctx, reply: { id: "reply", agentId: "lea" } });
    assert.equal(otherAgent.verdict, "card", "la règle d'Orion ne vaut pas pour Léa");
  });

  it("un refus : refusé sans fenêtre jusqu'à ton prochain message", () => {
    const ctx = julie();
    const lastUser = Math.max(...ctx.messages.filter((m) => m.role === "user").map((m) => m.createdAt));
    const refusal = { app: "messages", recipientKey: recipientKey([PAUL]), lastUserAt: lastUser, at: ctx.now - 1000 };
    assert.deepEqual(precheck({ ...ctx, refusals: [refusal] }), { verdict: "blocked" });
    assert.equal(precheck({ ...ctx, refusals: [{ ...refusal, app: "gmail" }] }).verdict, "ask", "une autre application");
    assert.equal(precheck({ ...ctx, refusals: [{ ...refusal, lastUserAt: lastUser - 1 }] }).verdict, "ask", "tu as écrit depuis");
  });

  it("le niveau de l'agent (ticket 7) : retenir, ou laisser partir", () => {
    assert.deepEqual(precheck({ ...julie(), level: "hold" }), { verdict: "card" });
    assert.deepEqual(precheck({ ...julie(), level: "allow" }), { verdict: "send", by: "level", reason: "level" });
  });
});

describe("les seuils de Jev", () => {
  const words = { words: true, approved: false, rule: false };
  const pre: Asking = { verdict: "ask", request: { lines: [{ at: 1000, text: "Envoie à Paul : j'arrive à 20 h" }] }, ask: words, offer: false };

  it("part à 0,9 et plus pour « demandé » et « même contenu », 0,1 et moins pour « attendre »", () => {
    assert.deepEqual(sendsDecision({ asked: noul(0.95), same_content: noul(0.93), stop_before: noul(0.02) }, words), { by: "words" });
    assert.deepEqual(judge(pre, { by: "words" }), { verdict: "send", by: "jev", reason: "asked", request: { at: 1000, excerpt: "Envoie à Paul : j'arrive à 20 h" } });
    assert.deepEqual(sendsDecision({ asked: noul(0.85), same_content: noul(0.95), stop_before: noul(0.02) }, words), { by: null, stop: false }, "Jev à 0,85");
    assert.deepEqual(sendsDecision({ asked: noul(0.95), same_content: noul(0.95), stop_before: noul(0.3) }, words), { by: null, stop: false });
    assert.deepEqual(judge(pre, sendsDecision({ asked: noul(0.95), same_content: noul(0.95), stop_before: noul(0.97) }, words)), { verdict: "card", reason: "draft" });
    assert.deepEqual(judge(pre, null), { verdict: "card" }, "Jev injoignable : la fenêtre");
    assert.deepEqual(sendsDecision({ asked: noul(0.99) }, words), { by: null, stop: false }, "une réponse incomplète");
  });

  it("« oui, envoie-le » au texte montré ; l'interrupteur coupé, la fenêtre le propose", () => {
    const approved = { words: false, approved: true, rule: false };
    assert.deepEqual(sendsDecision({ approved_text: noul(0.96), stop_before: noul(0.01) }, approved), { by: "approved" });
    assert.equal((judge({ ...pre, ask: approved }, { by: "approved" }) as { reason: string }).reason, "approved");
    assert.deepEqual(judge({ ...pre, offer: true }, { by: "words" }), { verdict: "card", offer: true });
  });
});

// ---------------------------------------------------------------- Le service

let compte: ReturnType<typeof createServer>;
let issuer = "";
const forwarded: string[] = [];
const jevCalls: { state: any; questions: Record<string, unknown> }[] = [];
/** Ce que répond le faux Jev : des réponses, `down` (503) ou `slow` (plus que le délai). */
let jevReply: (state: any) => Record<string, Answer> | "down" | "slow" = () => ({ asked: noul(0.96), same_content: noul(0.95), stop_before: noul(0.02), approved_text: noul(0.95), fits_rule: noul(0.95) });

async function json(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

before(async () => {
  compte = createServer(async (req, res) => {
    const reply = (data: unknown) => void res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "s1" }).end(JSON.stringify(data));
    if (req.headers.authorization !== `Bearer ${SERVER_KEY}`) return void res.writeHead(401).end();
    if (req.url === "/api/jev") {
      const body = await json(req);
      jevCalls.push(body);
      const answer = jevReply(body.state);
      if (answer === "down") return void res.writeHead(503, { "Content-Type": "application/json" }).end('{"error":{"code":"unavailable"}}');
      if (answer === "slow") await new Promise((r) => setTimeout(r, 2000));
      const answers = answer === "slow" ? {} : Object.fromEntries(Object.entries(answer).filter(([k]) => k in body.questions));
      if (!res.destroyed) reply({ model: "jev-1.14.0", answers, usage: { input_tokens: 800 } });
      return;
    }
    if (req.url !== "/api/connect/mcp") return void res.writeHead(204).end();
    const body = await json(req);
    if (body.method === "initialize") return reply({ jsonrpc: "2.0", id: body.id, result: { serverInfo: { name: "faux" } } });
    if (body.method === "notifications/initialized") return void res.writeHead(202).end();
    if (body.params.name === "COMPOSIO_SEARCH_TOOLS") return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { toolkit_connection_statuses: [] } }) }] } });
    const slugs = body.params.arguments.tools.map((t: { tool_slug: string }) => t.tool_slug);
    forwarded.push(slugs.join("+"));
    return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { results: slugs.map(() => ({ response: { successful: true } })), error_count: 0 } }) }] } });
  });
  await new Promise<void>((resolve) => compte.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(compte.address() as AddressInfo).port}`;
});
after(() => compte.close());

/** Ce que l'app et Hermes font, sur un banc. */
function actors(b: Bench) {
  const device = "mac-de-julie";
  const write = (changes: unknown[]) => b.call("/changes", { device, changes });
  return {
    /** Une conversation directe : tes messages, puis la réponse de l'agent en cours. */
    async conversation(texts: string[], reply: Record<string, unknown> = {}, agentId = "orion") {
      const id = randomUUID();
      const replyId = randomUUID();
      const now = Date.now();
      let at = now - 10_000;
      await write([
        { kind: "conversation", id, data: { kind: "direct", title: "Test", agentIds: [agentId], sessionId: `s-${id.slice(0, 8)}`, createdAt: now, updatedAt: now }, at: now },
        ...texts.map((text) => ({ kind: "message", id: randomUUID(), parent: id, data: { role: "user", text, createdAt: (at += 1000) }, at: now })),
        { kind: "message", id: replyId, parent: id, data: { role: "assistant", agentId, text: "", createdAt: at + 1000, status: "running", ...reply }, at: now },
      ]);
      const replyAt = at + 1000;
      return {
        id,
        replyId,
        /** Ton message suivant, pendant que l'agent travaille (`steered`). */
        say: (text: string) => write([{ kind: "message", id: randomUUID(), parent: id, data: { role: "user", text, createdAt: Date.now(), delivery: "steered" }, at: Date.now() }]),
        done: () => write([{ kind: "message", id: replyId, parent: id, data: { role: "assistant", agentId, text: "Fait.", createdAt: replyAt, status: "done" }, at: Date.now() }]),
      };
    },
    profile: (sends: Record<string, unknown>) => write([{ kind: "profile", id: "me", data: { name: "Julie", timeZone: "Europe/Paris", sends }, at: Date.now() }]),
    rule: (id: string, data: Record<string, unknown> | null) => write([{ kind: "sendRule", id, data: data && { createdAt: Date.now(), label: "Une règle", ...data }, at: Date.now() }]),
    /** Un appel de Hermes par le relais des applications. */
    apps: (tools: unknown[], rpc = 7) =>
      fetch(`${b.root}/mcp/apps`, {
        method: "POST",
        headers: { Authorization: `Bearer ${MCP_TOKEN}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: rpc, method: "tools/call", params: { name: "COMPOSIO_MULTI_EXECUTE_TOOL", arguments: { tools } } }),
      }).then((r) => r.text()),
    /** Un message du Mac (device_send_message). */
    imessage: (to: string, text: string) =>
      fetch(`${b.root}/mcp/mac`, {
        method: "POST",
        headers: { Authorization: `Bearer ${MCP_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "device_send_message", arguments: { to, text } } }),
      })
        .then((r) => r.json() as Promise<any>)
        .then((d) => d.result.content[0].text as string),
    async sends() {
      const last = new Map<string, any>();
      for (const c of (await everything(b)).filter((c) => c.kind === "send")) last.set(c.id, c.data);
      return [...last].map(([id, d]) => ({ id, ...d }));
    },
  };
}

/** Un faux Mac qui prépare et envoie les messages, et note ce qu'il a envoyé. */
async function fakeMac(b: Bench) {
  const abort = new AbortController();
  const sent: string[] = [];
  const people: Record<string, string> = { Paul: PAUL, Maman: "Maman (+33 6 98 76 54 32)" };
  const query = new URLSearchParams({ device: "mac-de-julie", name: "Mac de Julie", model: "mac", kinds: "messages" });
  const res = await fetch(`${b.url}/device/channel?${query}`, { headers: { Authorization: `Bearer ${KEY}` }, signal: abort.signal });
  assert.equal(res.status, 200);
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      for (const m of decoder.decode(chunk).matchAll(/data: (\{.*\})/g)) {
        const ask = JSON.parse(m[1]) as { id: string; args: Record<string, string> };
        const reply =
          ask.args.action === "prepare"
            ? { ok: true, text: JSON.stringify({ display: people[ask.args.to] ?? ask.args.to, target: `iMessage;-;${ask.args.to}`, via: "chat", service: "iMessage" }) }
            : (sent.push(ask.args.text), { ok: true, text: `Message envoyé à ${ask.args.display}.` });
        await b.call("/device/result", { id: ask.id, device: "mac-de-julie", ...reply });
      }
    }
  })().catch(() => {});
  return { sent, close: () => abort.abort() };
}

async function decisionsOf(b: Bench, sendId: string): Promise<any[]> {
  const sql = postgres(b.database, { max: 1, onnotice: () => {} });
  try {
    for (let i = 0; i < 40; i++) {
      const rows = await sql`select * from jev_decisions where decision = 'sends' and message_id = ${sendId}`;
      if (rows.length) return rows;
      await new Promise((r) => setTimeout(r, 100));
    }
    return [];
  } finally {
    await sql.end();
  }
}

const ENV = { HERMES_API_KEY: KEY, ACCOUNT_ISSUER: "", ACCOUNT_SERVER_KEY: SERVER_KEY, ORION_MCP_TOKEN: MCP_TOKEN, SENDS_HOLD_MS: "4000", SENDS_UNDO_MS: "1500", JEV_SENDS_TIMEOUT_MS: "800", DEVICE_WAIT_MS: "2000" };
const gmail = (args: Record<string, unknown>, slug = "GMAIL_SEND_EMAIL") => ({ tool_slug: slug, account: "moi@exemple.fr", arguments: args });

describe("le service, JEV_SENDS=on", () => {
  let b: Bench;
  let a: ReturnType<typeof actors>;
  let mac: Awaited<ReturnType<typeof fakeMac>>;
  before(async () => {
    b = await bench({ ...ENV, ACCOUNT_ISSUER: issuer, JEV_SENDS: "on" });
    a = actors(b);
    mac = await fakeMac(b);
    await a.profile({ auto: true });
  });
  after(async () => {
    mac.close();
    await b.close();
  });

  /** L'envoi qui vient d'apparaître dans cet état (le plus récent). */
  const latest = async (state: string) => {
    let found: any;
    await until(async () => (found = (await a.sends()).filter((s) => s.state === state).sort((x, y) => y.createdAt - x.createdAt)[0]) !== undefined, 6000);
    return found;
  };

  it("le service l'annonce", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("sends-review"));
  });

  it("Julie et Paul : pas de fenêtre ; « Part dans 10 s », puis parti, et l'agent reçoit la vraie réponse", async () => {
    const c = await a.conversation(["Envoie à Paul : j'arrive à 20 h"]);
    const calls = jevCalls.length;
    const answer = a.imessage("Paul", "J'arrive à 20 h");
    const leaving = await latest("leaving");
    assert.equal(leaving.messageId, c.replyId);
    assert.equal(leaving.conversationId, c.id);
    assert.deepEqual({ ...leaving.auto, leavesAt: 0, request: { ...leaving.auto.request, at: 0 } }, { by: "jev", reason: "asked", request: { at: 0, excerpt: "Envoie à Paul : j'arrive à 20 h" }, leavesAt: 0 });
    assert.ok(leaving.auto.leavesAt > Date.now(), "encore annulable");
    assert.equal(mac.sent.length, 0, "rien n'est parti pendant les 10 secondes");
    assert.equal(jevCalls.length, calls + 1);
    const state = jevCalls.at(-1)!.state;
    assert.deepEqual(state.user_request.map((l: { text: string }) => l.text), ["Envoie à Paul : j'arrive à 20 h"]);
    assert.match(state.user_request[0].at, /^\d\d:\d\d [AP]M$/);
    assert.deepEqual(state.action, { channel: "iMessage, from the user's Mac", to: [PAUL], subject: null, body: "J'arrive à 20 h" });
    assert.deepEqual(Object.keys(jevCalls.at(-1)!.questions).sort(), ["asked", "same_content", "stop_before"]);
    assert.equal(await answer, "Message envoyé à Paul Martin (+33 6 12 34 56 78).");
    assert.deepEqual(mac.sent, ["J'arrive à 20 h"]);
    const sent = (await a.sends()).find((s) => s.id === leaving.id);
    assert.equal(sent.state, "sent");
    assert.equal((await b.call(`/sends/${leaving.id}`, { decision: "cancel" })).status, 409, "« Annuler » après le départ : trop tard");
    const [noted] = await decisionsOf(b, leaving.id);
    assert.equal(noted.used, "jev");
    assert.equal(noted.jev.decision.verdict, "send");
    assert.deepEqual(noted.reference, { decision: "sent" });
    await c.done();
  });

  it("« Annuler » pendant les 10 secondes : rien ne part, l'agent l'apprend comme un refus", async () => {
    const c = await a.conversation(["Envoie à Paul : j'arrive à 20 h"]);
    const before = mac.sent.length;
    const answer = a.imessage("Paul", "J'arrive à 20 h");
    const leaving = await latest("leaving");
    const { status, data } = await b.call(`/sends/${leaving.id}`, { decision: "cancel" });
    assert.equal(status, 200);
    assert.equal(data.send.state, "cancelled");
    assert.match(await answer, /Nothing went out: the user declined/);
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(mac.sent.length, before, "toujours rien, après les 10 secondes");
    assert.equal((await a.sends()).find((s) => s.id === leaving.id).state, "cancelled");
    // Un nouvel essai à Paul, sans message de toi : refusé sans fenêtre.
    assert.match(await a.imessage("Paul", "J'arrive à 20 h"), /the user just declined this send/);
    assert.equal((await latest("blocked")).messageId, c.replyId);
    await c.done();
  });

  it("un refus, puis un nouvel essai (refusé sans fenêtre), puis ton message, puis un essai (la fenêtre)", async () => {
    jevReply = () => ({ asked: noul(0.5), same_content: noul(0.5), stop_before: noul(0.02) });
    const c = await a.conversation(["Dis à Paul que j'arrive"]);
    const first = a.imessage("Paul", "J'arrive bientôt");
    const held = await latest("pending");
    assert.equal(held.reason, undefined, "Jev pas sûr : la fenêtre, rien de plus");
    await b.call(`/sends/${held.id}`, { decision: "cancel" });
    assert.match(await first, /Nothing went out: the user declined this send after seeing its preview\. Don't send it again as is; ask them what they want to change\./);
    const retry = await a.imessage("Paul", "J'arrive dans 5 minutes");
    assert.match(retry, /Don't send anything else to this person before their next message/);
    const blocked = await latest("blocked");
    assert.equal(blocked.previews[0].body, "J'arrive dans 5 minutes");
    assert.equal((await a.sends()).filter((s) => s.state === "pending").length, 0, "pas de fenêtre");
    await c.say("Bon, dis-lui juste que j'arrive");
    const again = a.imessage("Paul", "J'arrive");
    const shown = await latest("pending");
    assert.notEqual(shown.id, held.id);
    await b.call(`/sends/${shown.id}`, { decision: "send" });
    assert.match(await again, /Message envoyé/);
    await c.done();
    jevReply = () => ({ asked: noul(0.96), same_content: noul(0.95), stop_before: noul(0.02), approved_text: noul(0.95), fits_rule: noul(0.95) });
  });

  it("la fenêtre, avec sa raison : préparer, une heure en plus, une pièce jointe, une copie, un transfert", async () => {
    const cases: [string, () => Promise<string>, string, string?][] = [
      ["Prépare un message pour Paul : j'arrive à 20 h", () => a.imessage("Paul", "J'arrive à 20 h"), "draft"],
      ["Dis à Paul que j'arrive à 20 h", () => a.imessage("Paul", "J'arrive à 21 h"), "new_fact", "21 h"],
      ["Réponds à Claire que c'est d'accord", () => a.apps([gmail({ recipient_email: "claire@exemple.fr", body: "C'est d'accord.", attachment: { name: "contrat.pdf", s3key: "x" } })]), "attachment"],
      ["Réponds à Claire que c'est d'accord", () => a.apps([gmail({ recipient_email: "claire@exemple.fr", cc: ["pierre@exemple.fr"], body: "C'est d'accord." })]), "copy", "pierre@exemple.fr"],
      ["Envoie à Claire le mail de Marc", () => a.apps([gmail({ recipient_email: "claire@exemple.fr", body: "Pour info." }, "GMAIL_FORWARD_MESSAGE")]), "forward"],
    ];
    for (const [request, send, reason, detail] of cases) {
      const c = await a.conversation([request]);
      const calls = jevCalls.length;
      const answer = send();
      const held = await latest("pending");
      assert.deepEqual(held.reason, { code: reason, ...(detail ? { detail } : {}) }, request);
      assert.equal(jevCalls.length, calls, "le code l'a écarté : Jev n'est pas appelé");
      await b.call(`/sends/${held.id}`, { decision: "cancel" });
      await answer;
      await c.done();
    }
  });

  it("une relance d'attente, une mission, une routine, deux réponses en cours : la fenêtre", async () => {
    for (const [reply, reason] of [
      [{ relaunch: "wait" }, "wait"],
      [{ relaunch: "mission" }, "agent"],
      [{ relaunch: "delegation" }, "followup"],
    ] as const) {
      const c = await a.conversation(["Envoie à Paul : j'arrive à 20 h"], reply);
      const answer = a.imessage("Paul", "J'arrive à 20 h");
      const held = await latest("pending");
      assert.deepEqual(held.reason, { code: reason });
      await b.call(`/sends/${held.id}`, { decision: "cancel" });
      await answer;
      await c.done();
    }
    // Une routine : aucune réponse en cours.
    let answer = a.imessage("Paul", "J'arrive à 20 h");
    let held = await latest("pending");
    assert.deepEqual(held.reason, { code: "routine" });
    assert.equal(held.conversationId, undefined);
    await b.call(`/sends/${held.id}`, { decision: "cancel" });
    await answer;
    // Deux réponses en cours : on ne sait pas laquelle envoie.
    const one = await a.conversation(["Envoie à Paul : j'arrive à 20 h"]);
    const two = await a.conversation(["Cherche un restaurant"]);
    answer = a.imessage("Paul", "J'arrive à 20 h");
    held = await latest("pending");
    assert.equal(held.reason, undefined);
    await b.call(`/sends/${held.id}`, { decision: "cancel" });
    await answer;
    await one.done();
    await two.done();
  });

  it("Jev injoignable, ou trop lent : la fenêtre, sans attendre plus de 3 secondes", async () => {
    for (const reply of ["down", "slow"] as const) {
      jevReply = () => reply;
      const c = await a.conversation(["Envoie à Paul : j'arrive à 20 h"]);
      const started = Date.now();
      const answer = a.imessage("Paul", "J'arrive à 20 h");
      const held = await latest("pending");
      assert.ok(Date.now() - started < 3000, `${reply} : ${Date.now() - started} ms`);
      assert.equal(held.reason, undefined);
      await b.call(`/sends/${held.id}`, { decision: "send" });
      await answer;
      const [noted] = await decisionsOf(b, held.id);
      assert.ok(noted.jev.error, "l'erreur est notée");
      assert.deepEqual(noted.reference, { decision: "sent" });
      await c.done();
    }
    jevReply = () => ({ asked: noul(0.96), same_content: noul(0.95), stop_before: noul(0.02), approved_text: noul(0.95), fits_rule: noul(0.95) });
  });

  it("une règle « Toujours me demander » fait revenir la fenêtre, même pour un envoi demandé mot pour mot", async () => {
    await a.rule("sr_paul", { effect: "ask", to: "Paul", label: "Avant d'écrire à Paul" });
    const c = await a.conversation(["Envoie à Paul : j'arrive à 20 h"]);
    const answer = a.imessage("Paul", "J'arrive à 20 h");
    const held = await latest("pending");
    assert.deepEqual(held.reason, { code: "rule", detail: "Avant d'écrire à Paul" });
    await b.call(`/sends/${held.id}`, { decision: "send" });
    await answer;
    await a.rule("sr_paul", null);
    await c.done();
  });

  it("une règle « Laisser partir », l'interrupteur coupé : un merci part ; un texte qui la dépasse attend", async () => {
    await a.profile({ auto: false, offeredAt: Date.now() });
    await a.rule("sr_maman", { effect: "allow", agentId: "orion", app: "messages", to: "Maman", content: "un merci court", label: "Orion peut dire « merci » à Maman par iMessage" });
    let c = await a.conversation(["Remercie Maman pour le gâteau"]);
    let answer = a.imessage("Maman", "Merci pour le gâteau !");
    const leaving = await latest("leaving");
    assert.equal(leaving.auto.by, "rule");
    assert.equal(leaving.auto.rule, "sr_maman");
    assert.equal(leaving.auto.ruleLabel, "Orion peut dire « merci » à Maman par iMessage");
    assert.ok("fits_rule" in jevCalls.at(-1)!.questions);
    assert.ok(!("asked" in jevCalls.at(-1)!.questions), "l'interrupteur est coupé : pas tes mots");
    assert.match(await answer, /Message envoyé/);
    await c.done();
    c = await a.conversation(["Remercie Maman pour le virement"]);
    answer = a.imessage("Maman", "Merci pour les 50 € !");
    const held = await latest("pending");
    assert.equal(held.offer, undefined, "la proposition est déjà faite");
    await b.call(`/sends/${held.id}`, { decision: "cancel" });
    await answer;
    await c.done();
    await a.rule("sr_maman", null);
  });

  it("l'interrupteur coupé, jamais proposé : la fenêtre propose une fois de laisser partir ce que tu as écrit", async () => {
    await a.profile({ auto: false });
    const c = await a.conversation(["Envoie à Paul : j'arrive à 20 h"]);
    const answer = a.imessage("Paul", "J'arrive à 20 h");
    const held = await latest("pending");
    assert.equal(held.offer, true);
    await b.call(`/sends/${held.id}`, { decision: "send" });
    await answer;
    await c.done();
    await a.profile({ auto: true });
  });

  it("« oui, envoie-le » au texte que l'agent venait de montrer, et la suite écrite pendant qu'il travaillait", async () => {
    const id = randomUUID();
    const now = Date.now();
    const replyId = randomUUID();
    await b.call("/changes", {
      device: "mac-de-julie",
      changes: [
        { kind: "conversation", id, data: { kind: "direct", title: "Paul", agentIds: ["orion"], sessionId: "s-oui", createdAt: now, updatedAt: now }, at: now },
        { kind: "message", id: randomUUID(), parent: id, data: { role: "user", text: "Prépare un message pour Paul : j'arrive à 20 h", createdAt: now - 4000 }, at: now },
        { kind: "message", id: randomUUID(), parent: id, data: { role: "assistant", agentId: "orion", text: "Voici : « J'arrive à 20 h, à tout à l'heure ! » Je l'envoie ?", createdAt: now - 3000, status: "done" }, at: now },
        { kind: "message", id: randomUUID(), parent: id, data: { role: "user", text: "oui, envoie-le", createdAt: now - 2000 }, at: now },
        { kind: "message", id: replyId, parent: id, data: { role: "assistant", agentId: "orion", text: "", createdAt: now - 1000, status: "running" }, at: now },
      ],
    });
    const answer = a.imessage("Paul", "J'arrive à 20 h, à tout à l'heure !");
    const leaving = await latest("leaving");
    assert.equal(leaving.auto.reason, "approved");
    assert.deepEqual(Object.keys(jevCalls.at(-1)!.questions).sort(), ["approved_text", "stop_before"]);
    assert.match(jevCalls.at(-1)!.state.assistant_previous, /à tout à l'heure/);
    await answer;
    await b.call("/changes", { device: "mac-de-julie", changes: [{ kind: "message", id: replyId, parent: id, data: { role: "assistant", agentId: "orion", text: "Envoyé.", createdAt: now - 1000, status: "done" }, at: Date.now() }] });

    const c = await a.conversation(["Écris à Léa sur Slack"]);
    await c.say("dis-lui que la réunion est à 15 h");
    const slackAnswer = a.apps([{ tool_slug: "SLACK_SEND_MESSAGE", arguments: { channel: "Léa Moreau", text: "La réunion est à 15 h." } }], 21);
    const slack = await latest("leaving");
    assert.equal(slack.previews[0].app, "slack");
    assert.match(await slackAnswer, /successful/);
    assert.ok(forwarded.includes("SLACK_SEND_MESSAGE"));
    await c.done();
  });
});

describe("JEV_SENDS=shadow, puis off : rien ne change pour l'utilisateur", () => {
  let b: Bench;
  let a: ReturnType<typeof actors>;
  let mac: Awaited<ReturnType<typeof fakeMac>>;
  before(async () => {
    b = await bench({ ...ENV, ACCOUNT_ISSUER: issuer, JEV_SENDS: "shadow" });
    a = actors(b);
    mac = await fakeMac(b);
  });
  after(async () => {
    mac.close();
    await b.close();
  });

  it("shadow : la fenêtre, comme avant ; Jev juge à côté, ta décision est notée en face", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(!health.features.includes("sends-review"));
    const c = await a.conversation(["Envoie à Paul : j'arrive à 20 h"]);
    const answer = a.imessage("Paul", "J'arrive à 20 h");
    let held: any;
    await until(async () => (held = (await a.sends()).find((s) => s.state === "pending")) !== undefined, 6000);
    assert.equal(held.reason, undefined);
    assert.equal(held.offer, undefined);
    await b.call(`/sends/${held.id}`, { decision: "send" });
    assert.match(await answer, /Message envoyé/);
    const [noted] = await decisionsOf(b, held.id);
    assert.equal(noted.used, "reference");
    assert.equal(noted.jev.decision.verdict, "send", "Jev l'aurait laissé partir");
    assert.deepEqual(noted.reference, { decision: "sent" });
    await c.done();
  });

  it("off : ni vérification ni Jev, la fenêtre comme aujourd'hui", async () => {
    await b.stop();
    await b.start({ JEV_SENDS: "off" });
    mac.close();
    mac = await fakeMac(b);
    const calls = jevCalls.length;
    const c = await a.conversation(["Envoie à Paul : j'arrive à 20 h"]);
    const answer = a.imessage("Paul", "J'arrive à 20 h");
    let held: any;
    await until(async () => (held = (await a.sends()).find((s) => s.state === "pending")) !== undefined, 6000);
    assert.equal(held.reason, undefined);
    await b.call(`/sends/${held.id}`, { decision: "cancel" });
    await answer;
    // Pas de mémoire du refus : un nouvel essai montre la fenêtre, comme aujourd'hui.
    const again = a.imessage("Paul", "J'arrive à 20 h");
    let next: any;
    await until(async () => (next = (await a.sends()).find((s) => s.state === "pending" && s.id !== held.id)) !== undefined, 6000);
    await b.call(`/sends/${next.id}`, { decision: "cancel" });
    await again;
    assert.equal(jevCalls.length, calls);
    await c.done();
  });
});
