/**
 * Jev pour le triage des groupes (`src/jev.ts`) : les questions, la décision qu'on en tire, et le service avec un faux
 * compte.orionspace.app (`/api/jev`) dans chacun des modes : `on` (Jev décide, la tâche habituelle en repli), `shadow`
 * (la tâche habituelle décide, Jev à côté) ; les deux décisions sont notées dans `jev_decisions`.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import postgres from "postgres";
import { ackDecision, ackQuestions, asideQuestions, routeHint, triageDecision, triageQuestions, type Answer, type TriageMember } from "../src/jev.ts";
import { bench, group, MEMBERS, replies, turn, userMessage, waitMessages, type Bench } from "./bench.ts";

const SERVER_KEY = "ors_cle_du_serveur_de_test_0123456789";
const noul = (p: number): Answer => ({ type: "noul", noul: p });
const choice = (label: string, confidence: number): Answer => ({ type: "choice", choice: label, confidence, probabilities: { [label]: 0.5 + confidence / 2 } });

const members: TriageMember[] = [
  { id: "orion", name: "Orion", role: "", master: true },
  { id: "lea", name: "Léa", role: "Budget" },
  { id: "marc", name: "Marc", role: "Voyages" },
];

describe("les questions et la décision", () => {
  it("une option par membre (son nom), une question « participe » par membre, et le message tel quel", () => {
    const { state, questions } = triageQuestions(
      [...members, { id: "lea2", name: "Léa", role: "Santé" }],
      [{ from: "Utilisateur", text: "Bonjour" }],
      "Quel budget ?",
    );
    assert.deepEqual(Object.keys((questions.lead as { criteria: object }).criteria), ["Orion", "Léa", "Marc", "Léa (2)"]);
    assert.deepEqual(Object.keys(questions).sort(), ["join_1", "join_2", "join_3", "lead", "reply"], "pas de renfort pour l'agent maître");
    assert.equal((state as { last_speaker: string | null }).last_speaker, null, "seul l'utilisateur a parlé");
    assert.equal((triageQuestions(members, [{ from: "Marc", text: "Le train coûte 35 €." }], "Et le retour ?").state as { last_speaker: string }).last_speaker, "Marc");
    assert.match((questions.join_3 as { instructions: string }).instructions, /Léa \(2\) \(role: Santé\)/);
    assert.deepEqual((state as { new_message: string }).new_message, "Quel budget ?");
  });

  it("personne quand le message n'appelle pas de réponse ; null quand Jev n'est pas sûr", () => {
    assert.deepEqual(triageDecision({ reply: noul(0.05), lead: choice("Léa", 0.9) }, members, 4), { ids: [] });
    assert.equal(triageDecision({ reply: noul(0.3), lead: choice("Léa", 0.9) }, members, 4), null, "entre les deux seuils");
    assert.equal(triageDecision({ reply: noul(0.9), lead: choice("Léa", 0.55) }, members, 4), null, "pas de mieux placé net");
    assert.equal(triageDecision({ reply: noul(0.9), lead: choice("Inconnu", 0.9) }, members, 4), null);
    assert.equal(triageDecision({ reply: noul(0.9) }, members, 4), null, "réponse incomplète");
  });

  it("le mieux placé d'abord, puis ceux qui apportent quelque chose de propre, au plus `cap`", () => {
    const answers = { reply: noul(0.95), lead: choice("Léa", 0.8), join_0: noul(0.7), join_1: noul(0.9), join_2: noul(0.8) };
    assert.deepEqual(triageDecision(answers, members, 4), { ids: ["lea", "marc"], lead: "lea" }, "l'agent maître ne se joint pas");
    assert.deepEqual(triageDecision({ ...answers, join_1: noul(0.9) }, members, 1), { ids: ["lea"] });
    assert.deepEqual(triageDecision({ ...answers, join_0: noul(0.2), join_2: noul(0.4) }, members, 4), { ids: ["lea"] });
  });
});

describe("le bon agent et la question à côté", () => {
  it("propose un autre agent seulement s'il est net, jamais celui de la conversation ni l'agent maître", () => {
    const net = { reply: noul(0.9), owner: choice("Léa", 0.85), continues: noul(0.1) };
    assert.equal(routeHint(net, members, "orion"), "lea");
    assert.equal(routeHint(net, members, "lea"), null, "c'est déjà elle");
    assert.equal(routeHint({ ...net, owner: choice("Orion", 0.95) }, members, "lea"), null, "l'agent maître");
    assert.equal(routeHint({ ...net, owner: choice("Léa", 0.7) }, members, "orion"), null, "pas assez sûr");
    assert.equal(routeHint({ ...net, reply: noul(0.1) }, members, "orion"), null, "un « merci »");
    assert.equal(routeHint({ ...net, continues: noul(0.8) }, members, "orion"), null, "« Go » : une suite de ce que fait Orion");
    assert.equal(routeHint({ reply: noul(0.9), owner: choice("Léa", 0.85) }, members, "orion"), null, "réponse incomplète");
  });

  it("un « ok » : non seulement quand Jev en est sûr, rien quand il hésite", () => {
    assert.equal(ackDecision({ reply: noul(0.05) }), false);
    assert.equal(ackDecision({ reply: noul(0.3) }), null, "entre les deux seuils");
    assert.equal(ackDecision({ reply: noul(0.9) }), true);
    assert.equal(ackDecision({}), null, "réponse incomplète");
    const { state, questions } = ackQuestions([{ from: "Orion", text: "Voilà les horaires." }], "x".repeat(900));
    assert.deepEqual(Object.keys(questions), ["reply"]);
    assert.equal((state as { new_message: string }).new_message.length, 500);
    assert.match((questions.reply as { instructions: string }).instructions, /yes to something the assistant offered/);
  });

  it("la question à côté : une seule question, la question coupée à ce que Jev lit", () => {
    const { state, questions } = asideQuestions([{ from: "Utilisateur", text: "Bonjour" }], "x".repeat(3000));
    assert.deepEqual(Object.keys(questions), ["acts"]);
    assert.equal((state as { side_question: string }).side_question.length, 1500);
  });
});

// ---------------------------------------------------------------- Le service

type Asked = { auth: string | undefined; body: { state: { new_message: string; group: { name: string }[] }; questions: Record<string, unknown> } };
let asked: Asked[] = [];
let relay: ReturnType<typeof createServer>;
let issuer = "";

async function json(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
}

/** Le faux Jev décide d'après le message : « Lyon » → Léa puis Marc ; « hésite » → pas sûr ; « panne » → 503. */
function jevAnswers(message: string, labels: string[]): Record<string, Answer> | null {
  if (/panne/i.test(message)) return null;
  const answers: Record<string, Answer> = { reply: noul(/merci|^ok\b/i.test(message) ? 0.04 : /^bof\b/i.test(message) ? 0.3 : 0.96) };
  answers.lead = choice("Léa", /hésite/i.test(message) ? 0.1 : 0.8);
  labels.forEach((label, i) => (answers[`join_${i}`] = noul(label === "Marc" && /Lyon/i.test(message) ? 0.85 : 0.2)));
  return answers;
}

before(async () => {
  relay = createServer(async (req, res) => {
    if (req.url === "/api/jev" && req.method === "POST") {
      const body = await json(req);
      asked.push({ auth: req.headers.authorization, body });
      const route = "owner" in body.questions;
      const answers = body.state.side_question
        ? /panne/i.test(body.state.side_question)
          ? null
          : { acts: noul(/cherche|réserve/i.test(body.state.side_question) ? 0.95 : 0.1) }
        : jevAnswers(body.state.new_message, (body.state.group ?? []).map((g: { name: string }) => g.name));
      if (answers && route) {
        answers.owner = answers.lead;
        answers.continues = noul(/^go\b/i.test(body.state.new_message) ? 0.9 : 0.1);
      }
      if (!answers) return void res.writeHead(503, { "Content-Type": "application/json" }).end('{"error":{"code":"unavailable"}}');
      return void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ model: "jev-1.14.0", answers, usage: { input_tokens: 420 } }));
    }
    // Le rapport du serveur et le reste : rien à faire ici.
    res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
});
after(() => relay.close());

const done = (list: any[]) => replies(list).length > 0;
const triageRuns = (b: Bench) => b.hermes.runs.filter((r) => r.session.startsWith("orion-tri-")).length;

async function decisions(b: Bench, messageId: string) {
  const sql = postgres(b.database, { max: 1, onnotice: () => {} });
  try {
    for (let i = 0; i < 40; i++) {
      const rows = await sql`select * from jev_decisions where message_id = ${messageId}`;
      if (rows.length) return rows;
      await new Promise((r) => setTimeout(r, 100));
    }
    return [];
  } finally {
    await sql.end();
  }
}

describe("JEV_TRIAGE=on : Jev décide, la tâche habituelle en repli", () => {
  let b: Bench;
  before(async () => (b = await bench({ ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY, JEV_TRIAGE: "on" })));
  after(() => b.close());

  it("Jev choisit, sans tâche de triage chez Hermes ; sa décision est notée", async () => {
    asked = [];
    const before = triageRuns(b);
    const c = group();
    const u = userMessage("Un week-end à Lyon, on part ?");
    await turn(b, c, u);
    const [mine, reply] = await waitMessages(b, c.id, done);
    assert.deepEqual(mine.triage, { state: "done", agentIds: ["lea", "marc"], lead: "lea" });
    assert.equal(reply.agentId, "lea");
    assert.equal(triageRuns(b), before, "pas de tâche de triage");
    assert.equal(asked[0].auth, `Bearer ${SERVER_KEY}`);
    assert.deepEqual(asked[0].body.state.group.map((g) => g.name), MEMBERS.map((m) => m.name));
    const [row] = await decisions(b, u.id);
    assert.equal(row.used, "jev");
    assert.deepEqual(row.jev.decision, { ids: ["lea", "marc"], lead: "lea" });
    assert.equal(row.reference, null);
    assert.equal(row.input_tokens, 420);
  });

  it("« merci » : personne ne répond, sans tâche de triage", async () => {
    const before = triageRuns(b);
    const c = group();
    await turn(b, c, userMessage("Merci, parfait"));
    const [mine] = await waitMessages(b, c.id, (l) => l[0]?.triage?.state === "done");
    assert.deepEqual(mine.triage.agentIds, []);
    assert.equal(triageRuns(b), before);
  });

  it("Jev pas sûr, ou en panne : la tâche habituelle décide, comme avant", async () => {
    for (const text of ["J'hésite, un budget pour Lyon ?", "Panne : quel budget pour un voyage ?"]) {
      const before = triageRuns(b);
      const c = group();
      const u = userMessage(text);
      await turn(b, c, u);
      const [mine] = await waitMessages(b, c.id, done);
      assert.deepEqual(mine.triage, { state: "done", agentIds: ["lea", "marc"], lead: "lea", why: "Deux rôles concernés." });
      assert.equal(triageRuns(b), before + 1, "la tâche habituelle a tourné");
      const [row] = await decisions(b, u.id);
      assert.equal(row.used, "reference");
      assert.deepEqual(row.reference.decision.ids, ["lea", "marc"]);
    }
  });
});

describe("JEV_TRIAGE=shadow : la tâche habituelle décide, Jev à côté", () => {
  let b: Bench;
  before(async () => (b = await bench({ ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY, JEV_TRIAGE: "shadow" })));
  after(() => b.close());

  it("les deux décisions sont notées, celle de la tâche habituelle s'applique", async () => {
    const before = triageRuns(b);
    const c = group();
    const u = userMessage("Tu as un conseil pour Lyon ?");
    await turn(b, c, u);
    const [mine] = await waitMessages(b, c.id, done);
    assert.deepEqual(mine.triage, { state: "done", agentIds: ["lea"], why: "Un seul rôle concerné." });
    assert.equal(triageRuns(b), before + 1);
    const [row] = await decisions(b, u.id);
    assert.equal(row.used, "reference");
    assert.deepEqual(row.jev.decision, { ids: ["lea", "marc"], lead: "lea" });
    assert.deepEqual(row.reference.decision, { ids: ["lea"], lead: "lea", why: "Un seul rôle concerné." });
    assert.ok(row.jev_ms >= 0 && row.reference_ms >= 0);
  });
});

describe("JEV_ROUTE et JEV_ASIDE : les décisions des apps", () => {
  let b: Bench;
  before(async () => (b = await bench({ ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY, JEV_ROUTE: "on", JEV_ASIDE: "on" })));
  after(() => b.close());

  const team = MEMBERS.map(({ id, name, role, master }) => ({ id, name, role, master }));

  it("le service les annonce", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("jev-route") && health.features.includes("jev-aside"));
  });

  it("le bon agent : Léa proposée dans une conversation avec Orion, rien dans la sienne", async () => {
    const ask = (agentId: string, text: string) => b.call<{ suggest: { agentId: string } | null }>("/jev/route", { agentId, members: team, recent: [], text, conversationId: "c1", messageId: "m1" });
    const fromOrion = await ask("orion", "Quel budget pour Lyon ?");
    assert.equal(fromOrion.status, 200);
    assert.deepEqual(fromOrion.data.suggest, { agentId: "lea" });
    assert.equal((await ask("lea", "Quel budget pour Lyon ?")).data.suggest, null);
    assert.equal((await ask("orion", "J'hésite, quel budget ?")).data.suggest, null, "pas assez sûr");
    assert.equal((await ask("orion", "Panne : quel budget ?")).data.suggest, null, "Jev ne répond pas : rien");
    const sent = asked.filter((a) => a.body.state.new_message === "Quel budget pour Lyon ?").at(-1)!;
    assert.deepEqual(Object.keys(sent.body.questions).sort(), ["continues", "owner", "reply"]);
    assert.equal((await ask("orion", "Go, le budget de Lyon")).data.suggest, null, "une suite de ce que fait Orion");
  });

  it("la question à côté : « agit » seulement quand Jev en est sûr, rien quand il ne répond pas", async () => {
    const ask = (question: string) => b.call<{ acts: true | null }>("/jev/aside", { recent: [{ from: "Utilisateur", text: "Bonjour" }], question, conversationId: "c1" });
    assert.equal((await ask("Cherche le prix du train de demain")).data.acts, true);
    assert.equal((await ask("Explique-moi ce mot")).data.acts, null);
    assert.equal((await ask("Panne : cherche le prix")).data.acts, null);
    assert.equal((await b.call("/jev/aside", { recent: [], question: "" })).status, 400);
  });

  it("coupées sur un serveur qui ne les confie pas à Jev : 404", async () => {
    const off = await bench({ ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY });
    try {
      assert.equal((await off.call("/jev/aside", { recent: [], question: "Cherche" })).status, 404);
    } finally {
      await off.close();
    }
  });
});


describe("JEV_ACK : un « ok » qui n'appelle pas de réponse, en conversation directe", () => {
  let b: Bench;
  before(async () => (b = await bench({ ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY, JEV_ACK: "on" })));
  after(() => b.close());

  const ask = (bench: Bench, text: string, messageId = `m-${Math.random().toString(36).slice(2)}`) =>
    bench.call<{ reply: false | null }>("/jev/ack", { recent: [{ from: "Orion", text: "Voilà les horaires." }], text, conversationId: "c1", messageId });

  it("le service l'annonce ; « non » seulement quand Jev en est sûr, et la décision est notée", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("jev-ack"));
    asked = [];
    const ok = await ask(b, "ok super", "m-ok");
    assert.equal(ok.status, 200);
    assert.equal(ok.data.reply, false);
    assert.deepEqual(Object.keys(asked[0].body.questions), ["reply"]);
    assert.equal((await ask(b, "Envoie-le")).data.reply, null, "un feu vert appelle une réponse");
    assert.equal((await ask(b, "bof, je sais pas")).data.reply, null, "pas sûr");
    assert.equal((await ask(b, "Panne ok")).data.reply, null, "Jev ne répond pas");
    assert.equal((await b.call("/jev/ack", { recent: [], text: "" })).status, 400);
    const [row] = await decisions(b, "m-ok");
    assert.equal(row.decision, "ack");
    assert.equal(row.used, "jev");
    assert.equal(row.jev.decision, false);
  });

  it("à l'essai (shadow), noté sans jamais dire « non » ; coupé, 404", async () => {
    const shadow = await bench({ ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY, JEV_ACK: "shadow" });
    try {
      const health = (await (await fetch(`${shadow.url}/health`)).json()) as { features: string[] };
      assert.ok(!health.features.includes("jev-ack"), "pas annoncé : les apps ne le demandent pas");
      assert.equal((await ask(shadow, "ok", "m-shadow")).data.reply, null);
      const [row] = await decisions(shadow, "m-shadow");
      assert.equal(row.used, "reference");
      assert.equal(row.jev.decision, false);
    } finally {
      await shadow.close();
    }
    const off = await bench({ ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY });
    try {
      assert.equal((await ask(off, "ok")).status, 404);
    } finally {
      await off.close();
    }
  });
});
