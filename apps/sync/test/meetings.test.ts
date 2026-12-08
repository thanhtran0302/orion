/**
 * Les rendez-vous du brief (`src/meetings.ts`, ticket 10) : la préparation d'un rendez-vous proche et le rappel
 * 10 minutes avant. D'abord sans horloge ni service (le temps est donné) ; puis le service, avec un faux
 * compte.orionspace.app (Gmail, Google Agenda, Jev) et un faux APNs : un rappel une seule fois, même redémarré ; un
 * rendez-vous annulé ne sonne pas, un rendez-vous déplacé sonne à sa nouvelle heure ; rien quand le brief est coupé.
 */
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { meetingsFrom, notesOf, type Meeting } from "../src/agenda.ts";
import type { BriefMail } from "../src/brief.ts";
import { wallClock } from "../src/brief.ts";
import { meetingsShown, prepOf, reminderBody, reminderKey, remindersDue, reminderTitle } from "../src/meetings.ts";
import { offsetAt } from "../src/routines.ts";
import { bench, everything, KEY, until, type Bench } from "./bench.ts";
import { startFakeApns, type FakeApns } from "./fake-apns.ts";

const PARIS = "Europe/Paris";
const at = (time: string) => Date.parse(`2026-11-07T${time}:00+01:00`);
const NOW = at("09:00");
const MIN = 60_000;

const meeting = (over: Partial<Meeting> = {}): Meeting => ({
  id: "ev:moi@exemple.fr:abc123",
  account: "moi@exemple.fr",
  start: at("10:00"),
  end: at("10:30"),
  allDay: false,
  title: "Appel avec Martin Dupont",
  ...over,
});
const mail = (over: Partial<BriefMail> = {}): BriefMail => ({
  id: "gm:moi@exemple.fr:1",
  account: "moi@exemple.fr",
  messageId: "1",
  from: "Martin Dupont",
  address: "martin@exemple.fr",
  subject: "Devis cuisine",
  why: "Une question ou une demande qui attend une réponse.",
  at: at("08:12"),
  ...over,
});

describe("l'invitation et les invités", () => {
  it("le texte de l'invitation : sans HTML, sans liens ni pied de visio, en une ligne", () => {
    assert.equal(notesOf("Ordre du jour :<br>- devis cuisine<br>- planning &amp; acompte"), "Ordre du jour : - devis cuisine - planning & acompte");
    assert.equal(
      notesOf("On fait le point.\n\nJoin Zoom: https://zoom.us/j/123?pwd=secret\n-::~:~::~:~:~:~::~:~::-\nJoin with Google Meet: https://meet.google.com/abc"),
      "On fait le point. Join Zoom:",
    );
    assert.equal(notesOf("Réunion Teams\n________________________________________________\nMicrosoft Teams meeting"), "Réunion Teams");
    assert.equal(notesOf("https://meet.google.com/abc-defg-hij"), undefined, "rien qu'un lien : rien à lire");
    assert.equal(notesOf("<b> </b>"), undefined);
    assert.equal(notesOf(undefined), undefined);
    const long = notesOf("mot ".repeat(200))!;
    assert.ok(long.length <= 240 && long.endsWith("…"));
  });

  it("les invités et leurs réponses, sans soi ni les salles ; l'invitation gardée pour la préparation", () => {
    const [m] = meetingsFrom(
      {
        items: [
          {
            id: "abc",
            summary: "Chantier",
            description: "Voir les plans <b>avant</b>",
            start: { dateTime: "2026-11-07T10:00:00+01:00" },
            end: { dateTime: "2026-11-07T10:30:00+01:00" },
            attendees: [
              { email: "moi@exemple.fr", self: true, responseStatus: "accepted" },
              { email: "Martin@Exemple.fr", displayName: "Martin Dupont", responseStatus: "accepted" },
              { email: "lea@exemple.fr", responseStatus: "declined" },
              { email: "salle@resource.calendar.google.com", resource: true },
              { email: "paul@exemple.fr", displayName: "Paul", responseStatus: "bizarre" },
            ],
          },
        ],
      },
      "moi@exemple.fr",
      (day) => offsetAt(`${day}T00:00`, PARIS),
    );
    assert.deepEqual(m.guests, [
      { name: "Martin Dupont", email: "martin@exemple.fr", response: "accepted" },
      { name: "lea@exemple.fr", email: "lea@exemple.fr", response: "declined" },
      { name: "Paul", email: "paul@exemple.fr" },
    ]);
    assert.equal(m.notes, "Voir les plans avant");
    assert.equal(m.people, "Martin Dupont et 2 autres");
  });
});

describe("la préparation", () => {
  const guests = [
    { name: "Martin Dupont", email: "martin@exemple.fr", response: "accepted" as const },
    { name: "Paul Durand", email: "paul@exemple.fr", response: "needsAction" as const },
    { name: "Léa Petit", email: "lea@exemple.fr", response: "declined" as const },
  ];

  it("avec qui, qui ne viendra pas, l'invitation, les derniers mails importants de ces invités", () => {
    const lines = prepOf(meeting({ guests, notes: "Ordre du jour : devis cuisine" }), [
      mail(),
      mail({ id: "gm:x:2", from: "Martin Dupont", subject: "Relance", at: at("08:30") - 86_400_000 }),
      mail({ id: "gm:x:3", from: "Paul Durand", address: "paul@exemple.fr", subject: "Plus vieux", at: at("08:00") - 3 * 86_400_000 }),
      mail({ id: "gm:x:4", from: "Inconnu", address: "autre@exemple.fr", subject: "Rien à voir" }),
    ], NOW, PARIS);
    assert.deepEqual(lines, [
      "Avec Martin Dupont et Paul Durand.",
      "Léa Petit ne viendra pas.",
      "Dans l'invitation : Ordre du jour : devis cuisine",
      "Martin Dupont t'a écrit aujourd'hui à\u00a08\u00a0h\u00a012 : « Devis cuisine ». Une question ou une demande qui attend une réponse.",
      "Martin Dupont t'a écrit hier : « Relance ». Une question ou une demande qui attend une réponse.",
    ]);
    const older = prepOf(meeting({ guests: [guests[1]] }), [mail({ address: "paul@exemple.fr", from: "Paul Durand", at: at("08:00") - 3 * 86_400_000 })], NOW, PARIS);
    assert.deepEqual(older, ["Paul Durand t'a écrit le 4 nov. : « Devis cuisine ». Une question ou une demande qui attend une réponse."], "un seul invité : la ligne du rendez-vous le nomme déjà");
  });

  it("beaucoup d'invités : quatre noms, puis « et 3 autres »", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ name: `Invité ${i + 1}` }));
    assert.deepEqual(prepOf(meeting({ guests: many }), [], NOW, PARIS), ["Avec Invité 1, Invité 2, Invité 3, Invité 4 et 3 autres."]);
  });

  it("rien à dire : pas de préparation", () => {
    assert.equal(prepOf(meeting(), [mail()], NOW, PARIS), undefined);
    assert.equal(prepOf(meeting({ guests: [{ name: "Martin Dupont", email: "martin@exemple.fr" }] }), [], NOW, PARIS), undefined);
  });

  it("dans la fiche : seulement à moins de 4 heures et jusqu'à la fin ; jamais les invités ni l'invitation tels quels", () => {
    const withPrep = { guests, notes: "Plans" };
    const shown = meetingsShown(
      [
        meeting({ id: "ev:a:soon", start: at("12:59"), end: at("13:30"), ...withPrep }),
        meeting({ id: "ev:a:later", start: at("13:01"), end: at("13:30"), ...withPrep }),
        meeting({ id: "ev:a:now", start: at("08:30"), end: at("09:30"), ...withPrep }),
        meeting({ id: "ev:a:day", start: at("00:00"), end: at("23:59"), allDay: true, ...withPrep }),
      ],
      [],
      new Map([["now@" + at("08:30"), at("08:20")]]),
      NOW,
      PARIS,
    );
    assert.deepEqual(
      shown.map((m) => [m.id.slice(5), Boolean(m.prep), m.remindedAt ?? null]),
      [
        ["soon", true, null],
        ["later", false, null],
        ["now", true, at("08:20")],
        ["day", false, null],
      ],
    );
    for (const m of shown) {
      assert.ok(!("account" in m) && !("guests" in m) && !("notes" in m));
    }
  });
});

describe("le rappel", () => {
  it("la clé : le même rendez-vous dans deux agendas n'en fait qu'une ; déplacé, une autre", () => {
    assert.equal(reminderKey(meeting({ id: "ev:moi@exemple.fr:abc123" })), reminderKey(meeting({ id: "ev:pro:abc123" })));
    assert.notEqual(reminderKey(meeting()), reminderKey(meeting({ start: at("11:00") })));
  });

  it("dans les 10 minutes, pas encore commencé, pas une journée entière, une seule fois", () => {
    const list = [
      meeting({ id: "ev:a:in10", start: NOW + 10 * MIN }),
      meeting({ id: "ev:b:in10", start: NOW + 10 * MIN, title: "Le même, dans l'agenda pro" }),
      meeting({ id: "ev:a:in11", start: NOW + 11 * MIN }),
      meeting({ id: "ev:a:started", start: NOW - MIN }),
      meeting({ id: "ev:a:now", start: NOW }),
      meeting({ id: "ev:a:day", start: NOW + 5 * MIN, allDay: true }),
      meeting({ id: "ev:a:sent", start: NOW + 3 * MIN }),
    ];
    const due = remindersDue(list, new Set([reminderKey(list[6])]), NOW);
    assert.deepEqual(
      due.map((m) => m.id),
      ["ev:a:in10"],
    );
  });

  it("le texte : les minutes qui restent vraiment, l'heure, le lieu ou la visio, jamais les invités", () => {
    assert.equal(reminderTitle(meeting({ start: NOW + 10 * MIN }), NOW), "Dans 10\u00a0min : Appel avec Martin Dupont");
    assert.equal(reminderTitle(meeting({ start: NOW + 3 * MIN + 20_000 }), NOW), "Dans 3\u00a0min : Appel avec Martin Dupont");
    assert.equal(reminderTitle(meeting({ start: NOW + 10_000 }), NOW), "Dans 1\u00a0min : Appel avec Martin Dupont");
    assert.equal(reminderBody(meeting({ start: at("09:30"), end: at("10:00"), join: "https://meet.google.com/abc", people: "Martin Dupont" }), PARIS), "9\u00a0h\u00a030 – 10\u00a0h · en visio");
    assert.equal(reminderBody(meeting({ start: at("14:00"), end: at("14:30"), where: "12 rue des Lilas" }), PARIS), "14\u00a0h – 14\u00a0h\u00a030 · 12 rue des Lilas");
  });
});

// ---------------------------------------------------------------- Le service

const SERVER_KEY = "ors_cle_du_serveur_de_test_0123456789";
const TOKEN = "b2".repeat(32);
const events: Record<string, unknown>[] = [];
let calendarReads = 0;
let compte: ReturnType<typeof createServer>;
let issuer = "";

async function json(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

const inbox = [
  {
    messageId: "m1",
    threadId: "t1",
    sender: "Martin Dupont <martin@exemple.fr>",
    subject: "Devis cuisine : il manque deux justificatifs",
    preview: { body: "Bonjour, …", subject: "Devis cuisine" },
    messageTimestamp: new Date(Date.now() - 5 * MIN).toISOString(),
  },
];

before(async () => {
  compte = createServer(async (req, res) => {
    const reply = (data: unknown, headers: Record<string, string> = {}) => void res.writeHead(200, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(data));
    if (req.headers.authorization !== `Bearer ${SERVER_KEY}`) return void res.writeHead(401).end();
    if (req.url === "/api/connect/accounts") {
      return reply({
        accounts: [
          { id: "ca_1", toolkit: "gmail", alias: "moi@exemple.fr", status: "active" },
          { id: "ca_2", toolkit: "googlecalendar", alias: "moi@exemple.fr", status: "active" },
        ],
      });
    }
    if (req.url === "/api/jev") {
      const body = await json(req);
      const important = /justificatifs/i.test(body.state.email.subject);
      return reply({
        model: "jev-1.14.0",
        answers: { important: { type: "noul", noul: important ? 0.92 : 0.04 }, reason: { type: "choice", choice: "deadline", confidence: 0.8, probabilities: {} } },
        usage: { input_tokens: 100 },
      });
    }
    if (req.url === "/api/connect/mcp") {
      const body = await json(req);
      if (body.method === "initialize") return reply({ jsonrpc: "2.0", id: body.id, result: { serverInfo: { name: "faux" } } }, { "Mcp-Session-Id": "s1" });
      if (body.method === "notifications/initialized") return void res.writeHead(202).end();
      const call = body.params.arguments.tools[0];
      if (call.tool_slug === "GOOGLECALENDAR_EVENTS_LIST") calendarReads++;
      const data = call.tool_slug === "GOOGLECALENDAR_EVENTS_LIST" ? { items: events } : { messages: inbox };
      return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { results: [{ response: { successful: true, data } }] } }) }] } });
    }
    res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => compte.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(compte.address() as AddressInfo).port}`;
});
after(() => compte.close());

describe("les rendez-vous, par le service", () => {
  let b: Bench;
  let apns: FakeApns;
  before(async () => {
    const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const file = join(tmpdir(), `orion-apns-${randomUUID()}.p8`);
    writeFileSync(file, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    apns = await startFakeApns();
    b = await bench({
      HERMES_API_KEY: KEY,
      ACCOUNT_ISSUER: issuer,
      ACCOUNT_SERVER_KEY: SERVER_KEY,
      APNS_KEY_FILE: file,
      APNS_KEY_ID: "ABC123DEFG",
      APNS_TEAM_ID: "ZZFMM59KZH",
      APNS_URL: apns.urls.production,
      APNS_SANDBOX_URL: apns.urls.sandbox,
      // Une seule lecture au départ : ensuite, seules les relectures d'avant un rappel lisent l'agenda.
      BRIEF_CHECK_MS: "600000",
      BRIEF_RECHECK_MS: "500",
      BRIEF_TICK_MS: "200",
      WAITS: "off",
    });
    assert.equal((await b.call("/push/register", { device: "iphone", token: TOKEN, platform: "ios" })).status, 200);
  });
  after(async () => {
    await b.close();
    await apns.close();
  });

  const today = () => wallClock(Date.now(), PARIS).day;
  const brief = async () => (await everything(b)).filter((c) => c.kind === "brief" && c.id === today()).at(-1)?.data ?? null;
  const me = (brief: Record<string, unknown>) => b.call("/changes", { device: "mac", changes: [{ kind: "profile", id: "me", data: { name: "Thanh", timeZone: PARIS, brief }, at: Date.now() }] });
  const event = (id: string, summary: string, start: number, extra: Record<string, unknown> = {}) => ({
    id,
    summary,
    start: { dateTime: new Date(start).toISOString() },
    end: { dateTime: new Date(start + 30 * MIN).toISOString() },
    ...extra,
  });
  const titles = () => apns.pushed.map((p) => p.payload.aps.alert.title as string);

  it("le service l'annonce", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("brief-meetings"));
  });

  it("préparation d'un rendez-vous proche ; un rappel 10 minutes avant, une fois ; annulé, pas de rappel ; déplacé, à sa nouvelle heure", async () => {
    const t0 = Date.now();
    events.push(
      event("chantier", "Chantier avec Martin", t0 + 40 * MIN, {
        description: "Voir les plans de la cuisine<br>https://zoom.us/j/1?pwd=secret",
        attendees: [
          { email: "moi@exemple.fr", self: true },
          { email: "martin@exemple.fr", displayName: "Martin Dupont", responseStatus: "accepted" },
          { email: "paul@exemple.fr", displayName: "Paul Durand", responseStatus: "needsAction" },
          { email: "lea@exemple.fr", displayName: "Léa Petit", responseStatus: "declined" },
        ],
        hangoutLink: "https://meet.google.com/abc-defg-hij",
      }),
      event("annule", "Annulé tout à l'heure", t0 + 10 * MIN + 7_000),
      event("deplace", "Déplacé", t0 + 10 * MIN + 8_000),
      event("point", "Point rapide", t0 + 10 * MIN + 9_000, { location: "12 rue des Lilas" }),
    );
    await me({ enabled: true, at: "08:00" });
    let first: any = null;
    await until(async () => (first = await brief())?.meetings?.length === 4 && first.mail.length === 1, 10_000, () => first);
    // Les invités et l'invitation ne partent jamais tels quels ; la préparation, si.
    const chantier = first.meetings.find((m: any) => m.title === "Chantier avec Martin");
    assert.equal(chantier.guests, undefined);
    assert.equal(chantier.notes, undefined);
    assert.equal(chantier.join, "https://meet.google.com/abc-defg-hij");
    assert.deepEqual(chantier.prep.slice(0, 3), ["Avec Martin Dupont et Paul Durand.", "Léa Petit ne viendra pas.", "Dans l'invitation : Voir les plans de la cuisine"]);
    assert.match(chantier.prep[3], /^Martin Dupont t'a écrit (aujourd'hui à\s.+|hier) : « Devis cuisine : il manque deux justificatifs »\. Une échéance, ou des pièces à envoyer\.$/);
    assert.equal(first.meetings.find((m: any) => m.title === "Point rapide").prep, undefined, "rien à préparer");

    // Annulé, et l'autre déplacé de 5 secondes, après la lecture : la relecture d'avant le rappel le voit.
    const readsBefore = calendarReads;
    events.splice(events.findIndex((e) => e.id === "annule"), 1);
    const moved = events.find((e) => e.id === "deplace")!;
    Object.assign(moved, event("deplace", "Déplacé", t0 + 10 * MIN + 13_000));

    await until(() => titles().length >= 2, 20_000, () => ({ pushed: titles(), logs: b.logs().slice(-2000) }));
    assert.ok(calendarReads > readsBefore, "l'agenda a été relu avant de prévenir");
    assert.deepEqual(titles().sort(), ["Dans 10\u00a0min : Déplacé", "Dans 10\u00a0min : Point rapide"]);
    const point = apns.pushed.find((p) => p.payload.aps.alert.title.endsWith("Point rapide"))!;
    assert.equal(point.payload.open, "brief");
    assert.equal(point.payload.conversationId, undefined);
    assert.match(point.payload.aps.alert.body, /^\d+\u00a0h(\u00a0\d\d)? – \d+\u00a0h(\u00a0\d\d)? · 12 rue des Lilas$/);
    assert.match(String(point.headers["apns-collapse-id"]), /^rdv:[0-9a-f]{24}$/);

    // La fiche dit quel rappel est parti : le Mac prévient à son tour.
    let after: any = null;
    await until(async () => (after = await brief())?.meetings?.filter((m: any) => m.remindedAt).length === 2, 5000, () => after);
    assert.deepEqual(after.meetings.filter((m: any) => m.remindedAt).map((m: any) => m.title).sort(), ["Déplacé", "Point rapide"]);
    assert.ok(!after.meetings.some((m: any) => m.title === "Annulé tout à l'heure"));
  });

  it("redémarré, le service ne prévient pas deux fois", async () => {
    const count = apns.pushed.length;
    await b.stop();
    // Relancé avec une lecture toutes les 300 ms : les rendez-vous déjà rappelés sont relus, sans nouveau rappel.
    await b.start({ BRIEF_CHECK_MS: "300" });
    const reads = calendarReads;
    await until(() => calendarReads >= reads + 3, 10_000);
    assert.equal(apns.pushed.length, count);
  });

  it("le brief coupé : plus de rappel, même pour un rendez-vous déjà lu", async () => {
    const count = apns.pushed.length;
    const due = Date.now() + 6_000;
    events.push(event("coupe", "Pendant que c'est coupé", due + 10 * MIN));
    await until(async () => Boolean((await brief())?.meetings?.some((m: any) => m.title === "Pendant que c'est coupé")), 4000);
    await me({ enabled: false, at: "08:00" });
    assert.ok(Date.now() < due, "coupé avant l'heure du rappel");
    await new Promise((r) => setTimeout(r, due - Date.now() + 2000));
    assert.equal(apns.pushed.length, count);
  });
});
