/**
 * La vraie semaine de Google Agenda dans la vue Agenda (src/agendaView.ts, ticket 30) : un faux Mac la demande avec sa
 * clé d'appareil, le service lit deux faux agendas (GOOGLECALENDAR_EVENTS_LIST) et rend les rendez-vous à l'heure de
 * l'utilisateur, comme l'agent les écrit dans ses blocs.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { bench, KEY, type Bench } from "./bench.ts";
import { weekEvents } from "../src/agendaView.ts";
import type { Meeting } from "../src/agenda.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));
const SERVER_KEY = "ors_cle_du_serveur_de_test_0123456789";

const calendars: Record<string, unknown[] | string> = {};
const calls: { account: string; args: Record<string, unknown> }[] = [];
let compte: ReturnType<typeof createServer>;
let b: Bench;
let macKey = "";

async function json(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

before(async () => {
  compte = createServer(async (req, res) => {
    const reply = (data: unknown, headers: Record<string, string> = {}) => void res.writeHead(200, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(data));
    if (req.url === "/api/connect/accounts") {
      return reply({
        accounts: [
          { id: "ca_1", toolkit: "googlecalendar", alias: "Perso", status: "active" },
          { id: "ca_2", toolkit: "googlecalendar", alias: "Travail", status: "active" },
          { id: "ca_3", toolkit: "googlecalendar", alias: "Ancien", status: "expired" },
          { id: "ca_4", toolkit: "gmail", alias: "Perso", status: "active" },
        ],
      });
    }
    if (req.url === "/api/connect/mcp") {
      const body = await json(req);
      if (body.method === "initialize") return reply({ jsonrpc: "2.0", id: body.id, result: {} }, { "Mcp-Session-Id": "s1" });
      if (body.method === "notifications/initialized") return void res.writeHead(202).end();
      const tool = body.params.arguments.tools[0];
      calls.push({ account: tool.account, args: tool.arguments });
      const items = calendars[tool.account];
      const result = typeof items === "string" ? { error: items } : { response: { successful: true, data: { items: items ?? [] } } };
      return reply({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ successful: true, data: { results: [result] } }) }] } });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => compte.listen(0, "127.0.0.1", resolve));
  b = await bench({ ACCOUNT_ISSUER: `http://127.0.0.1:${(compte.address() as AddressInfo).port}`, ACCOUNT_SERVER_KEY: SERVER_KEY });
  const out = execFileSync(process.execPath, ["scripts/device-key.ts", "add", "Mac de test"], { cwd: APP, env: { ...process.env, DATABASE_URL: b.database }, encoding: "utf8" });
  macKey = out.trim().split("\n").pop()!;
});
after(async () => {
  await b?.close();
  compte.close();
});

const meeting = (title: string, start: string, end: string, extra: Partial<Meeting> = {}): Meeting => ({ id: `ev:${title}`, account: "Perso", start: Date.parse(start), end: Date.parse(end), allDay: false, title, ...extra });

describe("la vue Agenda : la vraie semaine", () => {
  it("à l'heure de l'utilisateur, comme l'agent l'écrit ; une journée entière sur chaque jour ; une seule fois", () => {
    const events = weekEvents(
      [
        meeting("Point équipe", "2026-11-10T13:00:00Z", "2026-11-10T14:00:00Z", { where: "Salle 2", people: "Martin et 2 autres" }),
        meeting("Point équipe", "2026-11-10T13:00:00Z", "2026-11-10T14:00:00Z", { account: "Travail" }),
        meeting("Congés", "2026-11-11T23:00:00Z", "2026-11-14T23:00:00Z", { allDay: true }),
        meeting("Dîner", "2026-11-12T20:30:00Z", "2026-11-13T00:30:00Z"),
        meeting("Avant", "2026-11-08T09:00:00Z", "2026-11-08T10:00:00Z"),
      ],
      "2026-11-09",
      "2026-11-13",
      "Europe/Paris",
    );
    assert.deepEqual(events, [
      { start: "2026-11-10T14:00", end: "2026-11-10T15:00", title: "Point équipe", where: "Salle 2", people: "Martin et 2 autres", account: "Perso", allDay: false },
      { start: "2026-11-12", allDay: true, title: "Congés", account: "Perso" },
      { start: "2026-11-13", allDay: true, title: "Congés", account: "Perso" },
      { start: "2026-11-12T21:30", end: "2026-11-12T23:59", title: "Dîner", account: "Perso", allDay: false },
    ]);
  });

  it("la route : la clé d'un appareil, des jours dans l'ordre, 14 au plus", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("agenda-week"));
    assert.equal((await b.call("/agenda/week?from=2026-11-09&to=2026-11-15", undefined, KEY)).status, 403);
    assert.equal((await b.call("/agenda/week?from=2026-11-15&to=2026-11-09", undefined, macKey)).status, 400);
    assert.equal((await b.call("/agenda/week?from=2026-11-01&to=2026-11-20", undefined, macKey)).status, 400);
    assert.equal((await b.call("/agenda/week?from=hier&to=demain", undefined, macKey)).status, 400);
    assert.equal(calls.length, 0);
  });

  it("deux agendas lus, un en panne et un à reconnecter dits par leur nom ; la même semaine relue vient de la mémoire", async () => {
    calendars.Perso = [
      { id: "e1", summary: "Dentiste", location: "12 rue des Lilas", start: { dateTime: "2026-11-10T09:00:00+01:00" }, end: { dateTime: "2026-11-10T09:30:00+01:00" }, description: "Code d'accès 1234" },
      { id: "e2", summary: "Annulé", status: "cancelled", start: { dateTime: "2026-11-10T10:00:00+01:00" }, end: { dateTime: "2026-11-10T11:00:00+01:00" } },
    ];
    calendars.Travail = "500 Backend Error";
    const first = await b.call("/agenda/week?from=2026-11-09&to=2026-11-15", undefined, macKey);
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.deepEqual(first.data, {
      events: [{ start: "2026-11-10T09:00", end: "2026-11-10T09:30", title: "Dentiste", where: "12 rue des Lilas", allDay: false, account: "Perso" }],
      zone: "Europe/Paris",
      calendars: 3,
      trouble: ["Ancien", "Travail"],
    });
    assert.ok(!JSON.stringify(first.data).includes("1234"), "jamais le texte de l'invitation");
    assert.deepEqual(calls.map((c) => c.account), ["Perso", "Travail"]);
    assert.equal(calls[0].args.timeMin, "2026-11-08T23:00:00.000Z");
    assert.equal(calls[0].args.timeMax, "2026-11-15T23:00:00.000Z");
    // Travail n'a pas répondu : relue la fois suivante. Une fois tout lu, la semaine vient de la mémoire.
    calendars.Travail = [];
    await b.call("/agenda/week?from=2026-11-09&to=2026-11-15", undefined, macKey);
    assert.equal(calls.length, 4);
    await b.call("/agenda/week?from=2026-11-09&to=2026-11-15", undefined, macKey);
    assert.equal(calls.length, 4);
  });
});
