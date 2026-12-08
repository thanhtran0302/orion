/**
 * Les attentes (`src/waits.ts`) : l'expéditeur et la date limite lus comme il faut, puis le service avec un faux
 * compte.orionspace.app (une boîte Gmail par le serveur MCP des applications, et Jev) : un mail de l'expéditeur attendu
 * relance l'agent dans sa conversation ; un accusé de réception automatique ne compte pas ; la date limite le relance
 * aussi ; « Annuler » arrête tout. Une attente reposée remplace l'ancienne ; la liste de ce qui est en cours va à la
 * fin de la consigne de chaque run ; une promesse proposée la nuit (promises.ts) devient une attente avec « Le suivre ».
 * Dans un groupe mené par le service, c'est le service qui pose l'attente du membre, et l'arrivée le relance dans le groupe.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import postgres from "postgres";
import type { WaitRow } from "../src/db.ts";
import { fromSender, ongoingNote, sameWait, senderKey, senderOf, untilOf, waitBlocks, wakeText, type WaitRequest } from "../src/waits.ts";
import { bench, group, KEY, replies, turn, until, userMessage, waitMessages, type Bench } from "./bench.ts";

const SERVER_KEY = "ors_cle_du_serveur_de_test_0123456789";
const now = Date.parse("2026-10-29T10:00:00+01:00");

describe("ce que l'agent écrit", () => {
  it("l'expéditeur : un domaine ou une adresse, sans « @ » devant", () => {
    assert.equal(senderOf("@Hexa.com"), "hexa.com");
    assert.equal(senderOf("Jean Martin <jean@hexa.com>"), "jean@hexa.com");
    assert.equal(senderOf("pas une adresse"), undefined);
  });

  it("la date limite : à 9 h à l'heure de l'utilisateur, ou à l'heure dite ; refusée si passée ou trop lointaine", () => {
    assert.equal(untilOf("2026-11-26", "Europe/Paris", now), Date.parse("2026-11-26T09:00:00+01:00"));
    assert.equal(untilOf("2026-11-02T14:30", "America/New_York", now), Date.parse("2026-11-02T14:30:00-05:00"));
    assert.equal(untilOf(undefined, "Europe/Paris", now), now + 21 * 86_400_000);
    assert.throws(() => untilOf("2026-10-01", "Europe/Paris", now), /The deadline has already passed\./);
    assert.throws(() => untilOf("2027-06-01", "Europe/Paris", now), /A wait lasts 90 days at most\./);
  });

  it("le mail vient de l'expéditeur attendu, après l'attente", () => {
    const mail = (from: string, at = now + 3600_000) => ({ id: "x", from, subject: "", preview: "", at, account: "moi" });
    assert.ok(fromSender(mail("Hexa RH <rh@hexa.com>"), "hexa.com", now));
    assert.ok(fromSender(mail("rh@jobs.hexa.com"), "hexa.com", now));
    assert.ok(!fromSender(mail("rh@nothexa.com"), "hexa.com", now));
    assert.ok(!fromSender(mail("rh@hexa.com", now - 86_400_000), "hexa.com", now), "arrivé avant");
    assert.ok(!fromSender(mail("paul@hexa.com"), "jean@hexa.com", now));
  });

  it("la même chose attendue : la même organisation, ou les mêmes mots ; deux personnes d'une boîte publique restent deux", () => {
    assert.equal(senderKey("basikon.com"), "basikon");
    assert.equal(senderKey("rh@basikon.io"), "basikon");
    assert.equal(senderKey("jobs.hexa.co.uk"), "hexa");
    assert.equal(senderKey("rh.ibm.com"), "ibm");
    assert.equal(senderKey("jean@gmail.com"), "jean@gmail.com");
    assert.ok(sameWait({ what: "la réponse de Basikon", from: "basikon.com", then: "" }, { what: "leur retour après l'entretien", from: "basikon.io", then: "" }));
    assert.ok(sameWait({ what: "Relancer Mistral", then: "" }, { what: "relancer  mistral", then: "" }));
    assert.ok(!sameWait({ what: "la réponse de Jean", from: "jean@gmail.com", then: "" }, { what: "la réponse de Paul", from: "paul@gmail.com", then: "" }));
    assert.ok(!sameWait({ what: "relancer Mistral", then: "" }, { what: "relancer Spiko", then: "" }));
  });

  it("ce qui est en cours, à la fin de la consigne : les plus proches d'abord, avec l'agent et la conversation", () => {
    const row = (id: string, agent: string, wait: WaitRequest["wait"], untilAt: number): WaitRow => ({
      id,
      conversationId: `c-${id}`,
      messageId: `m-${id}`,
      request: { agent: { name: agent }, wait },
      state: "open",
      createdAt: now,
      untilAt,
      seen: [],
      endedAt: null,
      mail: null,
    });
    const note = ongoingNote(
      [
        row("a", "Samuel", { what: "la réponse de Basikon", from: "basikon.io", then: "…" }, Date.parse("2026-11-30T09:00:00+01:00")),
        row("b", "Marceau", { what: "relancer Mistral", then: "…" }, Date.parse("2026-11-10T09:00:00+01:00")),
      ],
      new Map([["c-a", "Entretien Basikon"]]),
      "Europe/Paris",
    );
    const lines = note.split("\n");
    assert.match(lines[0], /^What's ongoing for the user/);
    assert.match(note, /Don't write an orion-wait block again/);
    assert.equal(lines[2], "- Marceau resumes on Nov 10: relancer Mistral");
    assert.equal(lines[3], "- Samuel is waiting for la réponse de Basikon · an email from basikon.io · until Nov 30 · conversation “Entretien Basikon”");
    assert.equal(ongoingNote([], new Map(), "Europe/Paris"), "");
  });

  it("les blocs d'une réponse que le service écrit lui-même : lus comme dans l'app, un bloc incomplet ou mal formé écarté", () => {
    const text = [
      "Je relance la mairie lundi.",
      "```orion-wait",
      '{"what": "la réponse de la mairie", "from": "@paris.fr", "until": "2026-11-26", "then": "Relance-la."}',
      "```",
      "```orion-wait",
      '{"what": "sans suite"}',
      "```",
      "```orion-wait",
      "{pas du JSON",
      "```",
      "```orion-wait",
      '{"what": "relancer le propriétaire", "until": "2026-11-02T09:00", "then": "Relance-le."}',
      "```",
    ].join("\n");
    assert.deepEqual(waitBlocks(text), [
      { what: "la réponse de la mairie", then: "Relance-la.", from: "@paris.fr", until: "2026-11-26" },
      { what: "relancer le propriétaire", then: "Relance-le.", until: "2026-11-02T09:00" },
    ]);
    assert.deepEqual(waitBlocks("Pas d'attente ici."), []);
  });

  it("ce que l'agent reçoit pour reprendre", () => {
    const req = { wait: { what: "la réponse d'Hexa", from: "hexa.com", then: "Prépare l'entretien." } } as WaitRequest;
    const arrived = wakeText(req, "arrived", now, "Europe/Paris", { id: "x", from: "rh@hexa.com", subject: "Entretien", preview: "Bonjour, …", at: now, account: "moi@exemple.fr" });
    assert.match(arrived, /^\[Orion\] What you were waiting for arrived: la réponse d'Hexa\./);
    assert.match(arrived, /“Entretien”/);
    assert.match(arrived, /What you had planned: Prépare l'entretien\./);
    assert.match(wakeText(req, "expired", now, "Europe/Paris"), /^\[Orion\] Deadline reached: la réponse d'Hexa didn't arrive/);
    assert.match(wakeText({ wait: { what: "relancer le propriétaire", then: "Relance-le." } } as WaitRequest, "expired", now, "Europe/Paris"), /^\[Orion\] It's the planned time/);
  });
});

// ---------------------------------------------------------------- Le service

type Inbox = { messageId: string; sender: string; subject: string; preview: { body: string; subject: string }; messageTimestamp: string };
const inbox: Inbox[] = [];
const queries: string[] = [];
let compte: ReturnType<typeof createServer>;
let issuer = "";

async function json(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

before(async () => {
  compte = createServer(async (req, res) => {
    const reply = (data: unknown, headers: Record<string, string> = {}) => void res.writeHead(200, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(data));
    if (req.headers.authorization !== `Bearer ${SERVER_KEY}`) return void res.writeHead(401).end();
    if (req.url === "/api/connect/accounts") return reply({ accounts: [{ id: "ca_1", toolkit: "gmail", alias: "moi@exemple.fr", status: "active" }] });
    if (req.url === "/api/jev") {
      const body = await json(req);
      return reply({ model: "jev-1.14.0", answers: { answer: { type: "noul", noul: /bien reçu/i.test(body.state.email.subject) ? 0.05 : 0.95 } }, usage: { input_tokens: 100 } });
    }
    if (req.url === "/api/connect/mcp") {
      const body = await json(req);
      if (body.method === "initialize") return reply({ jsonrpc: "2.0", id: body.id, result: { serverInfo: { name: "faux" } } }, { "Mcp-Session-Id": "s1" });
      if (body.method === "notifications/initialized") return void res.writeHead(202).end();
      const call = body.params.arguments.tools[0];
      queries.push(call.arguments.query);
      return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { results: [{ response: { successful: true, data: { messages: inbox } } }] } }) }] } });
    }
    res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => compte.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(compte.address() as AddressInfo).port}`;
});
after(() => compte.close());

describe("les attentes, par le service", () => {
  let b: Bench;
  before(async () => (b = await bench({ HERMES_API_KEY: KEY, ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY, JEV_WAITS: "on", WAITS_CHECK_MS: "300", WAITS_TICK_MS: "200", MAIL_TICK_MS: "200" })));
  after(() => b.close());

  const conversation = async (id: string) => {
    const at = Date.now();
    const changes = [
      { kind: "conversation", id, data: { kind: "direct", title: "Candidatures", agentIds: ["marceau"], sessionId: `orion-${id}`, createdAt: at, updatedAt: at }, at },
      { kind: "message", id: `${id}-r`, parent: id, data: { id: `${id}-r`, role: "assistant", agentId: "marceau", text: "C'est envoyé.", createdAt: at, status: "done" }, at },
    ];
    assert.equal((await b.call("/changes", { device: "mac", changes })).status, 200);
  };
  const wait = (id: string, w: Record<string, unknown>) =>
    b.call<{ waits: any[] }>("/waits", { id: `${id}-r:0`, conversationId: id, messageId: `${id}-r`, kind: "direct", title: "Candidatures", sessionId: `orion-${id}`, agent: { id: "marceau", name: "Marceau", instructions: "Tu es Marceau." }, wait: w });
  const messages = async (id: string) => {
    const { data } = await b.call<{ changes: { kind: string; id: string; parent?: string; data: any }[] }>("/changes?since=0");
    const last = new Map<string, any>();
    for (const c of data.changes.filter((c) => c.kind === "message" && c.parent === id)) last.set(c.id, c.data);
    return [...last.values()].filter(Boolean);
  };
  const mail = (sender: string, subject: string) => ({ messageId: randomUUID(), sender, subject, preview: { body: "Bonjour Thanh, …", subject }, messageTimestamp: new Date().toISOString() });

  it("le service l'annonce", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("waits"));
    assert.ok(health.features.includes("promises"));
  });

  it("un accusé de réception ne compte pas ; la vraie réponse relance l'agent dans sa conversation", async () => {
    await conversation("c-hexa");
    const r = await wait("c-hexa", { what: "la réponse d'Hexa à ta candidature", from: "@hexa.com", until: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10), then: "Prépare l'entretien avec lui." });
    assert.equal(r.status, 201);
    assert.equal(r.data.waits[0].state, "open");
    assert.equal(r.data.waits[0].from, "hexa.com");
    inbox.push(mail("Hexa <no-reply@hexa.com>", "Nous avons bien reçu ta candidature"), mail("Pub <promo@ailleurs.fr>", "Soldes"));
    await until(async () => queries.length >= 2, 5000);
    // La lecture commune avec les routines (mail.ts, `watchMail`) : les nouveaux mails des autres, d'un des expéditeurs.
    assert.match(queries.at(-1)!, /^after:\d+ -from:me \{from:hexa\.com\}$/);
    assert.equal((await messages("c-hexa")).find((m) => m.id === "c-hexa-r").waits[0].state, "open", "l'accusé de réception est écarté");
    inbox.push(mail("Claire (Hexa) <claire@hexa.com>", "Entretien mardi ?"));
    await until(async () => (await messages("c-hexa")).some((m) => m.role === "assistant" && m.id !== "c-hexa-r" && m.status === "done"), 10_000);
    const list = await messages("c-hexa");
    const first = list.find((m) => m.id === "c-hexa-r");
    assert.equal(first.waits[0].state, "arrived");
    assert.equal(first.waits[0].mail.subject, "Entretien mardi ?");
    const run = b.hermes.runs.find((x) => x.session === "orion-c-hexa")!;
    assert.match(run.input, /\[Orion\] What you were waiting for arrived: la réponse d'Hexa à ta candidature\./);
    assert.match(run.input, /“Entretien mardi \?”/);
    assert.equal(run.instructions, "Tu es Marceau.");
  });

  it("« Annuler » : l'attente s'arrête, et la redemander ne la rouvre pas", async () => {
    await conversation("c-annule");
    await wait("c-annule", { what: "la réponse du syndic", from: "syndic.fr", then: "Dis-le-lui." });
    // Comme l'app l'envoie : l'identifiant encodé (`:` → `%3A`).
    const cancelled = await b.call<{ waits: any[] }>(`/waits/${encodeURIComponent("c-annule-r:0")}/cancel`, {});
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.data.waits[0].state, "cancelled");
    assert.equal((await b.call("/waits/c-annule-r:0/cancel", {})).status, 200, "et tel quel, comme avant");
    assert.equal((await b.call("/waits/c-annule-r%ZZ/cancel", {})).status, 404, "mal encodé : inconnu");
    assert.equal((await wait("c-annule", { what: "la réponse du syndic", from: "syndic.fr", then: "Dis-le-lui." })).data.waits[0].state, "cancelled");
  });

  it("refusée en mots simples : sans expéditeur ni date, ou un expéditeur illisible", async () => {
    await conversation("c-refus");
    assert.equal((await wait("c-refus", { what: "quelque chose", then: "…" })).status, 400);
    assert.equal((await wait("c-refus", { what: "quelque chose", from: "pas une adresse", then: "…" })).status, 400);
  });

  it("une attente reposée par le même agent dans la même conversation remplace l'ancienne", async () => {
    await conversation("c-double");
    const at = Date.now();
    const second = { kind: "message", id: "c-double-r2", parent: "c-double", data: { id: "c-double-r2", role: "assistant", agentId: "marceau", text: "Je surveille.", createdAt: at + 1, status: "done" }, at };
    assert.equal((await b.call("/changes", { device: "mac", changes: [second] })).status, 200);
    await wait("c-double", { what: "la réponse de Basikon", from: "basikon.com", then: "Prépare la suite." });
    const again = await b.call<{ waits: any[] }>("/waits", {
      id: "c-double-r2:0",
      conversationId: "c-double",
      messageId: "c-double-r2",
      kind: "direct",
      title: "Candidatures",
      sessionId: "orion-c-double",
      agent: { id: "marceau", name: "Marceau", instructions: "Tu es Marceau." },
      wait: { what: "leur retour après l'entretien avec le CTO", from: "basikon.io", until: new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10), then: "Prépare la suite." },
    });
    assert.equal(again.data.waits[0].state, "open");
    const list = await messages("c-double");
    assert.equal(list.find((m) => m.id === "c-double-r").waits[0].state, "replaced");
    assert.equal(list.find((m) => m.id === "c-double-r2").waits[0].state, "open");
  });

  it("ce qui est en cours arrive à la fin de la consigne de chaque run, sans toucher à celle de l'app", async () => {
    await until(async () => {
      await b.request("POST", "/v1/runs", { input: "Où en sont mes candidatures ?", session_id: "s-en-cours", instructions: "Tu es Orion." });
      const run = b.hermes.runs.filter((x) => x.session === "s-en-cours").at(-1);
      return Boolean(run?.ongoing.includes("leur retour après l'entretien avec le CTO"));
    }, 5000);
    const run = b.hermes.runs.filter((x) => x.session === "s-en-cours").at(-1)!;
    assert.ok(run.guarded);
    assert.equal(run.instructions, "Tu es Orion.");
    assert.match(run.ongoing, /^What's ongoing for the user/);
    assert.match(run.ongoing, /- Marceau is waiting for leur retour après l'entretien avec le CTO · an email from basikon\.io · until .* · conversation “Candidatures”/);
    assert.ok(!run.ongoing.includes("la réponse de Basikon"), "l'attente remplacée n'y est plus");
    assert.ok(!run.ongoing.includes("syndic"), "ni celle qu'on a annulée");
  });

  it("une promesse proposée la nuit : « Le suivre » en fait une attente, « Non merci » l'écarte", async () => {
    await conversation("c-promesse");
    const sql = postgres(b.database, { max: 1, onnotice: () => {} });
    const proposed = (id: string, what: string) =>
      sql`insert into promises (id, conversation_id, message_id, data, state, created_at)
          values (${id}, 'c-promesse', 'c-promesse-r', ${sql.json({ agentId: "marceau", agentName: "Marceau", what, until: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10), then: "Relance-le et dis-le à l'utilisateur." })}, 'proposed', ${Date.now()})`;
    await proposed("11111111-aaaa-4aaa-8aaa-000000000001", "relancer Mistral");
    await proposed("11111111-aaaa-4aaa-8aaa-000000000002", "reprendre le dossier de l'épaule");
    const context = { kind: "direct", title: "Candidatures", sessionId: "orion-c-promesse", agent: { id: "marceau", name: "Marceau", instructions: "Tu es Marceau." }, names: [] };
    const followed = await b.call<{ brief: any }>("/brief/promises/11111111-aaaa-4aaa-8aaa-000000000001/follow", context);
    assert.equal(followed.status, 200);
    assert.deepEqual(followed.data.brief.promises.map((p: any) => p.what), ["reprendre le dossier de l'épaule"]);
    assert.ok(followed.data.brief.ongoing.some((w: any) => w.what === "relancer Mistral" && w.agent === "Marceau" && w.conversationId === "c-promesse"));
    const reply = (await messages("c-promesse")).find((m) => m.id === "c-promesse-r");
    assert.equal(reply.waits[0].what, "relancer Mistral");
    assert.equal(reply.waits[0].state, "open");
    assert.equal((await b.call("/brief/promises/11111111-aaaa-4aaa-8aaa-000000000001/follow", context)).status, 404, "déjà suivie");

    const declined = await b.call<{ brief: any }>("/brief/promises/11111111-aaaa-4aaa-8aaa-000000000002/decline", {});
    assert.equal(declined.status, 200);
    assert.deepEqual(declined.data.brief.promises, []);
    const [row] = await sql`select state from promises where id = '11111111-aaaa-4aaa-8aaa-000000000002'`;
    assert.equal(row.state, "declined");
    assert.equal((await b.call("/brief/promises/11111111-aaaa-4aaa-8aaa-000000000003/follow", { ...context, agent: { name: "" } })).status, 400, "un agent sans nom");
    await sql.end();
  });

  it("la date venue sans réponse : l'agent reprend pour le dire", async () => {
    await conversation("c-date");
    const r = await wait("c-date", { what: "relancer le propriétaire", until: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10), then: "Relance-le poliment." });
    assert.equal(r.data.waits[0].state, "open");
    // Le temps passe : la date limite est maintenant derrière nous.
    const sql = postgres(b.database, { max: 1, onnotice: () => {} });
    await sql`update waits set until_at = ${Date.now() - 1000} where id = 'c-date-r:0'`;
    await sql.end();
    await until(async () => (await messages("c-date")).some((m) => m.role === "assistant" && m.id !== "c-date-r" && m.status === "done"), 10_000);
    assert.equal((await messages("c-date")).find((m) => m.id === "c-date-r").waits[0].state, "expired");
    const run = b.hermes.runs.filter((x) => x.session === "orion-c-date").at(-1)!;
    assert.match(run.input, /^\[Orion\] It's the planned time: relancer le propriétaire\.\nWhat you had planned: Relance-le poliment\./);
  });

  it("dans un groupe mené par le service : le service pose l'attente du membre, et la date venue le relance dans le groupe", async () => {
    const c = group();
    assert.equal((await turn(b, c, userMessage("@Marc préviens-moi quand la mairie aura répondu, sinon relance-la"), ["marc"])).status, 202);
    const list = await waitMessages(b, c.id, (l) => replies(l).some((m) => m.waits?.[0]?.state === "open"));
    const [posed] = replies(list);
    assert.equal(posed.agentId, "marc");
    assert.equal(posed.waits[0].id, `${posed.id}:0`);
    assert.equal(posed.waits[0].what, "relancer la mairie");
    // Ce que le service garde pour relancer Marc : la consigne du tour, sa session dans le groupe, les noms.
    const sql = postgres(b.database, { max: 1, onnotice: () => {} });
    const [row] = await sql`select request from waits where id = ${`${posed.id}:0`}`;
    assert.equal(row.request.kind, "group");
    assert.equal(row.request.title, "Week-end");
    assert.equal(row.request.sessionId, `${c.sessionId}-marc`);
    assert.deepEqual(row.request.agent, { id: "marc", name: "Marc", instructions: "Tu es Marc." });
    assert.ok(row.request.names.some((n: any) => n.id === "lea" && n.name === "Léa"));
    // La date arrive : Marc reprend dans le groupe ; sa relance attend de nouveau, et le service la pose aussi.
    await sql`update waits set until_at = ${Date.now() - 1000} where id = ${`${posed.id}:0`}`;
    await sql.end();
    const after = await waitMessages(b, c.id, (l) => replies(l).length === 2 && replies(l)[1].waits?.[0]?.state === "open");
    const [first, woken] = replies(after);
    assert.equal(first.waits[0].state, "expired");
    assert.equal(woken.agentId, "marc");
    assert.equal(woken.relaunch, "wait");
    assert.equal(woken.onServer, true);
    assert.equal(woken.waits[0].id, `${woken.id}:0`);
    const run = b.hermes.runs.filter((x) => x.session === `${c.sessionId}-marc`).at(-1)!;
    assert.match(run.input, /^\[Group “Week-end”\]\n\n\[Orion\] It's the planned time: relancer la mairie\.\nWhat you had planned: Relance-la et dis-le au groupe\./);
    assert.equal(run.instructions, "Tu es Marc.");
  });

  it("le service annonce qu'il pose lui-même les attentes de ses réponses", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("waits-led"));
  });
});
