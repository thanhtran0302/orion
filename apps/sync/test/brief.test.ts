/**
 * Le brief du matin (`src/brief.ts`, `src/agenda.ts`) : l'heure de l'utilisateur, les rendez-vous lus comme il faut,
 * puis le service avec un faux compte.orionspace.app (une boîte Gmail et un Google Agenda par le serveur MCP des
 * applications, et Jev) : rien n'est lu tant que le brief n'est pas allumé ; ensuite la fiche du jour montre les mails
 * que Jev retient, les rendez-vous, ce qui attend l'utilisateur ; un mail n'est jugé qu'une fois ; « Ignorer » le retire.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { httpsLink, meetingsFrom } from "../src/agenda.ts";
import { clashes, gmailLink, hour, morningDue, prefsOf, shiftDay, summaryOf, wallClock, wallTime } from "../src/brief.ts";
import { offsetAt } from "../src/routines.ts";
import { bench, everything, KEY, until, type Bench } from "./bench.ts";

const SERVER_KEY = "ors_cle_du_serveur_de_test_0123456789";
const PARIS = "Europe/Paris";

describe("le brief, sans service", () => {
  it("les réglages : coupé tant que l'utilisateur n'a pas dit oui, 8 h par défaut", () => {
    assert.deepEqual(prefsOf(undefined), { enabled: false, at: "08:00", focus: "" });
    assert.deepEqual(prefsOf({ brief: { enabled: true, at: "07:30", focus: " l'école " } }), { enabled: true, at: "07:30", focus: "l'école" });
    assert.equal(prefsOf({ brief: { enabled: "oui", at: "25:00" } }).enabled, false);
    assert.equal(prefsOf({ brief: { at: "25:00" } }).at, "08:00");
  });

  it("l'heure de l'utilisateur, changement d'heure compris", () => {
    const at = Date.parse("2026-10-31T23:30:00Z");
    assert.deepEqual(wallClock(at, PARIS), { day: "2026-11-01", minutes: 30 });
    assert.equal(wallTime("2026-10-24", "18:00", PARIS), Date.parse("2026-10-24T18:00:00+02:00"));
    assert.equal(wallTime("2026-10-26", "18:00", PARIS), Date.parse("2026-10-26T18:00:00+01:00"));
    assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
  });

  it("la notification du matin : une fois, dans les 3 heures après l'heure choisie", () => {
    const at = (time: string) => Date.parse(`2026-10-30T${time}:00+01:00`);
    assert.equal(morningDue("08:00", null, at("07:59"), PARIS), null);
    assert.equal(morningDue("08:00", null, at("08:00"), PARIS), "2026-10-30");
    assert.equal(morningDue("08:00", "2026-10-30", at("08:05"), PARIS), null, "déjà prévenu");
    assert.equal(morningDue("08:00", "2026-10-29", at("10:59"), PARIS), "2026-10-30");
    assert.equal(morningDue("08:00", null, at("11:00"), PARIS), null, "trop tard : un serveur redémarré l'après-midi ne prévient pas");
  });

  it("les rendez-vous de Google Agenda : annulés, refusés et lieux de travail écartés ; un lien de visio seulement en https", () => {
    const offsetOf = (day: string) => offsetAt(`${day}T00:00`, PARIS);
    const list = meetingsFrom(
      {
        items: [
          { id: "a", summary: "Appel avec Martin", start: { dateTime: "2026-10-30T09:30:00+01:00" }, end: { dateTime: "2026-10-30T10:00:00+01:00" }, hangoutLink: "https://meet.google.com/abc-defg-hij", attendees: [{ email: "moi@exemple.fr", self: true }, { displayName: "Martin Dupont" }, { email: "b@x.fr" }, { email: "c@x.fr" }] },
          { id: "b", summary: "Annulé", status: "cancelled", start: { dateTime: "2026-10-30T11:00:00+01:00" }, end: { dateTime: "2026-10-30T12:00:00+01:00" } },
          { id: "c", summary: "Refusé", start: { dateTime: "2026-10-30T11:00:00+01:00" }, end: { dateTime: "2026-10-30T12:00:00+01:00" }, attendees: [{ self: true, responseStatus: "declined" }] },
          { id: "d", summary: "Bureau", eventType: "workingLocation", start: { date: "2026-10-30" }, end: { date: "2026-10-31" } },
          { id: "e", summary: "Anniversaire de Léa", start: { date: "2026-10-30" }, end: { date: "2026-10-31" } },
          { id: "f", summary: "Dentiste", location: "12 rue des Lilas, Paris", start: { dateTime: "2026-10-30T14:00:00+01:00" }, end: { dateTime: "2026-10-30T14:30:00+01:00" } },
          { id: "g", summary: "Piège", location: "javascript:alert(1)", start: { dateTime: "2026-10-30T16:00:00+01:00" }, end: { dateTime: "2026-10-30T16:30:00+01:00" } },
        ],
      },
      "moi@exemple.fr",
      offsetOf,
    );
    assert.deepEqual(
      list.map((m) => m.title),
      ["Anniversaire de Léa", "Appel avec Martin", "Dentiste", "Piège"],
    );
    const call = list.find((m) => m.title === "Appel avec Martin")!;
    assert.equal(call.people, "Martin Dupont et 2 autres");
    assert.equal(call.join, "https://meet.google.com/abc-defg-hij");
    const birthday = list[0];
    assert.equal(birthday.allDay, true);
    assert.equal(birthday.start, Date.parse("2026-10-30T00:00:00+01:00"));
    assert.equal(list.find((m) => m.title === "Dentiste")!.where, "12 rue des Lilas, Paris");
    assert.equal(list.find((m) => m.title === "Piège")!.join, undefined);
    assert.throws(() => meetingsFrom({ nothing: true }, "moi", offsetOf), /réponse inattendue/);
    assert.equal(httpsLink("https://user:pass@exemple.fr"), undefined);
  });

  it("les rendez-vous qui se chevauchent, les journées entières mises à part ; le résumé ne dit que des nombres", () => {
    const m = (id: string, start: number, end: number, allDay = false) => ({ id, title: id, start, end, allDay });
    assert.deepEqual(
      clashes([m("a", 0, 60), m("b", 30, 90), m("c", 90, 120), m("jour", 0, 1000, true)]).map(([x, y]) => `${x.id}+${y.id}`),
      ["a+b"],
    );
    const line = { id: "x", kind: "approval" as const, text: "" };
    const mail = { id: "m", account: "", messageId: "", from: "", address: "", subject: "", why: "", at: 0 };
    assert.equal(summaryOf({ needsYou: [line], mail: [mail, mail], meetings: [m("a", 0, 1)] }), "1 chose à voir, 2 mails importants, 1 rendez-vous aujourd'hui");
    assert.equal(summaryOf({ needsYou: [], mail: [], meetings: [] }), "");
  });

  it("l'heure ne se coupe jamais : « 14 h », « 9 h 30 », en espaces insécables", () => {
    assert.equal(hour(Date.parse("2026-10-30T14:00:00+01:00"), PARIS), "14\u00a0h");
    assert.equal(hour(Date.parse("2026-10-30T09:30:00+01:00"), PARIS), "9\u00a0h\u00a030");
  });

  it("le lien vers Gmail ouvre la bonne boîte", () => {
    assert.equal(gmailLink("moi@exemple.fr", "18c2"), "https://mail.google.com/mail/?authuser=moi%40exemple.fr#all/18c2");
    assert.equal(gmailLink("Perso", "18c2"), "https://mail.google.com/mail/#all/18c2");
  });
});

// ---------------------------------------------------------------- Le service

type Inbox = { messageId: string; threadId: string; sender: string; subject: string; preview: { body: string; subject: string }; messageTimestamp: string };
const inbox: Inbox[] = [];
const events: Record<string, unknown>[] = [];
const queries: string[] = [];
const judged: string[] = [];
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
    if (req.url === "/api/connect/accounts") {
      return reply({
        accounts: [
          { id: "ca_1", toolkit: "gmail", alias: "moi@exemple.fr", status: "active" },
          { id: "ca_2", toolkit: "googlecalendar", alias: "moi@exemple.fr", status: "active" },
          { id: "ca_3", toolkit: "gmail", alias: "ancien@exemple.fr", status: "expired" },
        ],
      });
    }
    if (req.url === "/api/jev") {
      const body = await json(req);
      judged.push(body.state.email.subject);
      const important = /justificatifs|facture/i.test(body.state.email.subject);
      return reply({
        model: "jev-1.14.0",
        answers: {
          important: { type: "noul", noul: important ? 0.92 : 0.04 },
          reason: { type: "choice", choice: /facture/i.test(body.state.email.subject) ? "payment" : "deadline", confidence: 0.8, probabilities: {} },
        },
        usage: { input_tokens: 100 },
      });
    }
    if (req.url === "/api/connect/mcp") {
      const body = await json(req);
      if (body.method === "initialize") return reply({ jsonrpc: "2.0", id: body.id, result: { serverInfo: { name: "faux" } } }, { "Mcp-Session-Id": "s1" });
      if (body.method === "notifications/initialized") return void res.writeHead(202).end();
      const call = body.params.arguments.tools[0];
      const data = call.tool_slug === "GOOGLECALENDAR_EVENTS_LIST" ? { items: events } : { messages: inbox };
      if (call.tool_slug === "GMAIL_FETCH_EMAILS") queries.push(call.arguments.query);
      return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { results: [{ response: { successful: true, data } }] } }) }] } });
    }
    res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => compte.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(compte.address() as AddressInfo).port}`;
});
after(() => compte.close());

describe("le brief, par le service", () => {
  let b: Bench;
  before(async () => (b = await bench({ HERMES_API_KEY: KEY, ACCOUNT_ISSUER: issuer, ACCOUNT_SERVER_KEY: SERVER_KEY, BRIEF_CHECK_MS: "400", BRIEF_TICK_MS: "200", WAITS: "off" })));
  after(() => b.close());

  const today = () => wallClock(Date.now(), PARIS).day;
  const brief = async () => {
    const all = await everything(b);
    return all.filter((c) => c.kind === "brief" && c.id === today()).at(-1)?.data ?? null;
  };
  const mail = (sender: string, subject: string, minutesAgo = 5): Inbox => ({
    messageId: randomUUID().slice(0, 8),
    threadId: randomUUID().slice(0, 8),
    sender,
    subject,
    preview: { body: "Bonjour, …", subject },
    messageTimestamp: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  });
  const me = (brief: Record<string, unknown>) => b.call("/changes", { device: "mac", changes: [{ kind: "profile", id: "me", data: { name: "Thanh", timeZone: PARIS, brief }, at: Date.now() }] });

  it("le service l'annonce", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("brief"));
  });

  it("rien n'est lu tant que le brief n'est pas allumé", async () => {
    inbox.push(mail("Cabinet Leroy <contact@leroy.fr>", "Pièces manquantes : deux justificatifs avant vendredi"), mail("Promo <news@boutique.fr>", "Soldes d'automne"));
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(queries.length, 0);
    assert.equal((await b.call("/brief/refresh", {})).status, 409);
  });

  it("allumé : la fiche du jour montre les mails retenus, les rendez-vous, ce qui attend l'utilisateur", async () => {
    const start = Date.now() + 2 * 60_000;
    events.push(
      { id: "e1", summary: "Appel avec Martin", start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(start + 10 * 60_000).toISOString() }, hangoutLink: "https://meet.google.com/abc" },
      { id: "e2", summary: "Dentiste", start: { dateTime: new Date(start + 5 * 60_000).toISOString() }, end: { dateTime: new Date(start + 15 * 60_000).toISOString() } },
    );
    const at = Date.now();
    await b.call("/changes", {
      device: "mac",
      changes: [
        { kind: "conversation", id: "c-factures", data: { kind: "direct", title: "Factures", agentIds: ["orion"], createdAt: at, updatedAt: at }, at },
        { kind: "message", id: "c-factures-r", parent: "c-factures", data: { id: "c-factures-r", role: "assistant", text: "", createdAt: at, status: "running", approvals: [{ id: "a1", detail: "rm -rf", state: "pending" }] }, at },
      ],
    });
    await me({ enabled: true, at: "08:00" });
    let b1: any = null;
    await until(async () => Boolean((b1 = await brief())?.mail?.length && b1.meetings.length), 10_000, () => b1);
    assert.match(queries[0], /^in:inbox category:primary after:\d+$/);
    assert.deepEqual(
      b1.mail.map((m: any) => [m.from, m.why]),
      [["Cabinet Leroy", "Une échéance, ou des pièces à envoyer."]],
      "la publicité n'est pas retenue",
    );
    assert.match(b1.mail[0].link, /^https:\/\/mail\.google\.com\/mail\/\?authuser=moi%40exemple\.fr#all\//);
    assert.deepEqual(
      b1.meetings.map((m: any) => m.title),
      ["Appel avec Martin", "Dentiste"],
    );
    assert.equal(b1.meetings[0].join, "https://meet.google.com/abc");
    const kinds = b1.needsYou.map((l: any) => l.kind).sort();
    assert.deepEqual(kinds, ["approval", "clash", "reconnect"]);
    assert.equal(b1.needsYou.find((l: any) => l.kind === "approval").detail, "Factures");
    assert.equal(b1.needsYou.find((l: any) => l.kind === "reconnect").detail, "ancien@exemple.fr");
    assert.equal(b1.worth, true);
    assert.equal(b1.summary, "3 choses à voir, 1 mail important, 2 rendez-vous aujourd'hui");
    assert.deepEqual(b1.sources, { gmail: 1, calendar: 1 });
  });

  it("un mail n'est jugé qu'une fois ; un nouveau mail important s'ajoute", async () => {
    const before = judged.length;
    await until(() => queries.length >= 3, 5000);
    assert.equal(judged.length, before, "les mêmes mails ne repartent pas chez Jev");
    inbox.push(mail("EDF <factures@edf.fr>", "Votre facture d'octobre", 1));
    let b2: any = null;
    await until(async () => (b2 = await brief())?.mail?.length === 2, 5000, () => b2);
    assert.equal(b2.mail[0].from, "EDF");
    assert.equal(b2.mail[0].why, "Une facture, un paiement ou un remboursement.");
  });

  it("le feu vert donné : la ligne disparaît", async () => {
    const at = Date.now();
    await b.call("/changes", {
      device: "mac",
      changes: [{ kind: "message", id: "c-factures-r", parent: "c-factures", data: { id: "c-factures-r", role: "assistant", text: "Fait.", createdAt: at - 1000, status: "done", approvals: [{ id: "a1", detail: "rm -rf", state: "answered" }] }, at }],
    });
    await until(async () => !(await brief())?.needsYou.some((l: any) => l.kind === "approval"), 5000);
  });

  it("« Ignorer » retire le mail ; « Mettre à jour » rend la fiche", async () => {
    const current = await brief();
    const edf = current.mail.find((m: any) => m.from === "EDF");
    const r = await b.call<{ brief: any }>("/brief/dismiss", { item: edf.id });
    assert.equal(r.status, 200);
    assert.ok(!r.data.brief.mail.some((m: any) => m.id === edf.id));
    assert.equal((await b.call("/brief/dismiss", { item: edf.id })).status, 200, "déjà ignoré : rien ne change");
    assert.equal((await b.call("/brief/dismiss", { item: "gm:inconnu" })).status, 404);
    const refreshed = await b.call<{ brief: any }>("/brief/refresh", {});
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.data.brief.day, today());
    assert.ok(!refreshed.data.brief.mail.some((m: any) => m.id === edf.id));
  });

  it("une app plus ancienne, qui ne connaît pas le brief, ne l'éteint pas et ne réécrit rien", async () => {
    const before = await everything(b);
    const me = before.filter((c) => c.kind === "profile" && c.id === "me").at(-1)!;
    assert.equal(me.data.brief.enabled, true);
    const r = await b.call<{ applied: boolean[] }>("/changes", { device: "iphone", changes: [{ kind: "profile", id: "me", data: { name: "Thanh", timeZone: PARIS }, at: Date.now() }] });
    assert.deepEqual(r.data.applied, [true]);
    const after = (await everything(b)).filter((c) => c.kind === "profile" && c.id === "me").at(-1)!;
    assert.equal(after.rev, me.rev, "rien n'a été réécrit");
    assert.equal(after.data.brief.enabled, true);
    // Un vrai changement de cette app passe, et garde le brief.
    await b.call("/changes", { device: "iphone", changes: [{ kind: "profile", id: "me", data: { name: "Thanh T.", timeZone: PARIS }, at: Date.now() }] });
    const renamed = (await everything(b)).filter((c) => c.kind === "profile" && c.id === "me").at(-1)!;
    assert.equal(renamed.data.name, "Thanh T.");
    assert.equal(renamed.data.brief.enabled, true);
  });

  it("éteint : plus rien n'est lu", async () => {
    await me({ enabled: false, at: "08:00" });
    await new Promise((r) => setTimeout(r, 500));
    const count = queries.length;
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(queries.length, count);
  });
});
