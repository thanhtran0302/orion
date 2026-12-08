/**
 * « Fait » et « Plus tard » sur un rappel qui arrive (reminders.ts, tickets 31 et 8) : la notification d'un passage porte
 * la catégorie `ORION_REMINDER` et l'id de son message ; l'iPhone y répond avec sa clé d'appareil (`/push/action`), une
 * seule fois ; l'app passe par `/routines/:clé/done` et `/later`, depuis le message ou la vue Rappels. Le message garde ce
 * qu'on en a fait, la fiche `doneAt`. Un faux tableau de bord de Hermes sert les tâches et leurs comptes rendus.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, describe, it } from "node:test";
import postgres from "postgres";
import { laterText, onceAt } from "../src/reminders.ts";
import { offsetAt, REMINDER, routineOf } from "../src/routines.ts";
import { bench, KEY, messages, until, waitMessages, type Bench } from "./bench.ts";
import { startFakeApns, type FakeApns, type Pushed } from "./fake-apns.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));
const SERVE_TOKEN = "jeton-du-tableau-de-bord";
const HOME = "/home/agent/.hermes";
const PARIS = "Europe/Paris";
const IPHONE = "sync-iphone-de-marc";
const IPAD = "sync-ipad-de-marc";
const TOKEN = "c3".repeat(32);
const IPAD_TOKEN = "d4".repeat(32);

type Job = Record<string, any> & { id: string };
/** Les comptes rendus des passages, par chemin (cron/output/<tâche>/<date>.md). */
const docs = new Map<string, string>();
const created: { name: string; prompt: string; schedule: string }[] = [];
const updated: { id: string; updates: Record<string, unknown> }[] = [];
let serve: Server;
let apns: FakeApns;
let b: Bench;
let iphone: { id: string; key: string };
let n = 0;

async function json(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

/** Un horaire tel que Hermes le rend : une date (une fois) ou une expression. */
const scheduleOf = (text: string) => (text.includes("T") ? { kind: "once", run_at: text } : { kind: "cron", expr: text });

/** Les tâches : les mêmes pour le tableau de bord (routines.ts) et l'API de Hermes (crons.ts). */
const jobs = () => b.hermes.jobs as unknown as Job[];

before(async () => {
  serve = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.headers.authorization !== `Bearer ${SERVE_TOKEN}`) return void res.writeHead(401).end();
    const reply = (data: unknown, status = 200) => void res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    if (url.pathname === "/api/profiles") return reply({ profiles: [{ name: "default", path: HOME, is_default: true }] });
    if (url.pathname === "/api/config") return reply(req.method === "GET" ? { timezone: PARIS } : { ok: true });
    if (url.pathname === "/api/status") return reply({ gateway_running: true, gateway_busy: false });
    if (url.pathname === "/api/gateway/restart") return reply({ ok: true });
    if (url.pathname === "/api/fs/list") {
      const dir = `${url.searchParams.get("path")}/`;
      const entries = [...docs.keys()].filter((p) => p.startsWith(dir)).map((p) => ({ name: p.slice(dir.length), path: p, isDirectory: false }));
      return reply({ entries });
    }
    if (url.pathname === "/api/fs/download") {
      const doc = docs.get(url.searchParams.get("path") ?? "");
      return void (doc ? res.writeHead(200, { "Content-Type": "text/markdown" }).end(doc) : res.writeHead(404).end());
    }
    if (url.pathname === "/api/cron/jobs" && req.method === "GET") return reply(jobs());
    if (url.pathname === "/api/cron/jobs" && req.method === "POST") {
      const body = await json(req);
      created.push(body);
      const once = body.schedule.includes("T");
      const j = job({ name: body.name, prompt: body.prompt, schedule: scheduleOf(body.schedule), next_run_at: once ? new Date(Date.parse(body.schedule)).toISOString() : tomorrow() });
      return reply({ job: j });
    }
    const m = /^\/api\/cron\/jobs\/([^/]+)$/.exec(url.pathname);
    const j = m && jobs().find((x) => x.id === m[1]);
    if (!j) return reply({ detail: "Not found" }, 404);
    if (req.method === "GET") return reply(j);
    if (req.method === "PUT") {
      const { updates } = await json(req);
      updated.push({ id: j.id, updates: { ...updates } });
      if (updates.schedule) {
        updates.schedule = scheduleOf(updates.schedule);
        if (updates.schedule.kind === "once") j.next_run_at = new Date(Date.parse(updates.schedule.run_at)).toISOString();
      }
      Object.assign(j, updates);
      return reply({ job: j });
    }
    if (req.method === "DELETE") {
      b.hermes.jobs.splice(b.hermes.jobs.indexOf(j as never), 1);
      return reply({ ok: true });
    }
    reply({ detail: "Not found" }, 404);
  });
  await new Promise<void>((resolve) => serve.listen(0, "127.0.0.1", resolve));

  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const file = join(tmpdir(), `orion-apns-${randomUUID()}.p8`);
  writeFileSync(file, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  apns = await startFakeApns();
  b = await bench({
    HERMES_API_KEY: KEY,
    HERMES_SERVE_URL: `http://127.0.0.1:${(serve.address() as AddressInfo).port}`,
    HERMES_SERVE_TOKEN: SERVE_TOKEN,
    CRONS_POLL_MS: "300",
    ROUTINES_POLL_MS: "300",
    DEVICE_KNOWN_MS: "500",
    APNS_KEY_FILE: file,
    APNS_KEY_ID: "ABC123DEFG",
    APNS_TEAM_ID: "ZZFMM59KZH",
    APNS_URL: apns.urls.production,
    APNS_SANDBOX_URL: apns.urls.sandbox,
  });
  // L'iPhone a sa clé d'appareil (ses boutons répondent avec elle) ; l'iPad reçoit aussi les notifications.
  const out = execFileSync(process.execPath, ["scripts/device-key.ts", "add", "iPhone de Marc"], { cwd: APP, env: { ...process.env, DATABASE_URL: b.database }, encoding: "utf8" });
  iphone = { id: /\((dev_[^)]+)\)/.exec(out)![1], key: out.trim().split("\n").pop()! };
  const sql = postgres(b.database, { max: 1, onnotice: () => {} });
  await sql`update devices set platform = 'ios' where id = ${iphone.id}`;
  await sql.end();
  assert.equal((await b.call("/push/register", { device: IPHONE, token: TOKEN, platform: "ios", caps: ["actions"] }, iphone.key)).status, 200);
  assert.equal((await b.call("/push/register", { device: IPAD, token: IPAD_TOKEN, platform: "ios" })).status, 200);
  const now = Date.now();
  await b.call("/changes", {
    device: "mac",
    changes: [
      { kind: "profile", id: "me", data: { name: "Marc", timeZone: PARIS }, at: now },
      { kind: "agent", id: "nina", data: { name: "Nina" }, at: now },
    ],
  });
  await sleep(600);
});

after(async () => {
  await b.close();
  await apns.close();
  serve.close();
});

beforeEach(async () => {
  apns.pushed.length = 0;
  await b.call("/presence", { device: "mac", foreground: false });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** L'heure unique que Hermes reçoit pour `at` : murale à Paris, avec son décalage. */
const hermesAt = (at: number) => {
  const wall = (onceAt(at, PARIS) as { at: string }).at;
  return `${wall}${offsetAt(wall, PARIS)}`;
};
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();
/** L'heure murale d'un rappel unique, à Paris, dans `days` jours (« 2027-03-15T09:00 »). Jamais une date en dur : un rappel dont l'heure est passée n'arrive plus, et le test tombe le jour venu. */
const upcoming = (days: number, time: string) => {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: PARIS, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + days * 86_400_000));
  return `${day}T${time}`;
};
const act = (body: Record<string, unknown>, key = iphone.key) => b.call("/push/action", { device: IPHONE, ...body }, key);

function job(fields: Partial<Job> & { name: string; prompt: string; schedule: Record<string, unknown> }): Job {
  const j: Job = {
    id: `r${++n}${randomUUID().slice(0, 6)}`,
    deliver: "local",
    enabled: true,
    state: "scheduled",
    next_run_at: tomorrow(),
    last_run_at: null,
    last_status: null,
    created_at: new Date().toISOString(),
    profile_name: "default",
    is_default_profile: true,
    ...fields,
  };
  b.hermes.jobs.push(j as never);
  return j;
}

/** Une conversation avec Nina. */
async function conversation(): Promise<string> {
  const id = randomUUID();
  const now = Date.now();
  await b.call("/changes", {
    device: "mac",
    changes: [{ kind: "conversation", id, data: { kind: "direct", title: "Nina", agentIds: ["nina"], sessionId: `orion-${id}`, createdAt: now, updatedAt: now }, at: now }],
  });
  return id;
}

/** Un rappel créé depuis l'app (la page Routines), dans cette conversation : sa clé et sa tâche. */
async function reminder(conversationId: string, text: string, schedule: Record<string, unknown>): Promise<{ key: string; job: Job }> {
  const r = await b.call("/routines", { name: text, reminder: text, schedule, conversationId, agentId: "nina" });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return { key: r.data.routine.key, job: jobs().find((j) => j.id === r.data.routine.jobId)! };
}

/** Un passage : son compte rendu (ce que Nina dit), puis Hermes note qu'elle a tourné (à l'instant, en UTC). */
function fire(j: Job, said: string, { last = false } = {}): void {
  const at = new Date();
  const name = at.toISOString().slice(0, 19).replace("T", "_").replace(/:/g, "-");
  docs.set(`${HOME}/cron/output/${j.id}/${name}.md`, `# Cron Job: ${j.name}\n\n**Mode:** no_agent (script)\n\n---\n\n${said}\n`);
  j.last_run_at = at.toISOString();
  j.last_status = "ok";
  if (last) Object.assign(j, { state: "completed", enabled: false, next_run_at: null });
}

/** Le message du passage (le dernier de ce rappel), une fois arrivé. */
async function arrived(conversationId: string, count = 1): Promise<any> {
  const list = await waitMessages(b, conversationId, (l) => l.filter((m) => m.reminder).length >= count);
  return list.filter((m) => m.reminder).at(-1);
}

/** La notification de ce message. */
async function pushedFor(messageId: string, token = TOKEN): Promise<Pushed> {
  let found: Pushed | undefined;
  await until(() => Boolean((found = apns.pushed.find((p) => p.token === token && p.headers["apns-collapse-id"] === messageId.slice(0, 64)))), 10_000, () => apns.pushed.map((p) => p.payload));
  return found!;
}

/** Le message tel qu'il est maintenant. */
async function current(conversationId: string, id: string): Promise<any> {
  return (await messages(b, conversationId)).find((m) => m.id === id);
}

/** La fiche d'une routine, telle que les appareils la reçoivent. */
async function fiche(key: string): Promise<any> {
  let found: any;
  let since = 0;
  for (;;) {
    const { data } = await b.call<{ changes: { kind: string; id: string; data: any; rev: number }[]; more: boolean }>(`/changes?since=${since}`);
    for (const c of data.changes) if (c.kind === "routine" && c.id === key) found = c.data;
    if (!data.more || data.changes.length === 0) return found;
    since = data.changes.at(-1)!.rev;
  }
}

describe("annoncer « Fait » et « Plus tard »", () => {
  it("le service annonce reminder-actions", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("reminder-actions"));
  });
});

describe("depuis la notification", () => {
  it("un rappel arrive avec ses boutons ; « Fait » le coche, sur le message et la fiche, une seule fois", async () => {
    const c = await conversation();
    const { key, job: j } = await reminder(c, "Appeler la CAF", { kind: "once", at: upcoming(2, "09:00") });
    fire(j, "Appeler la CAF", { last: true });
    const m = await arrived(c);
    assert.equal(m.reminder.key, key);
    const p = await pushedFor(m.id);
    assert.equal(p.payload.aps.category, "ORION_REMINDER");
    assert.deepEqual(p.payload.action, { kind: "reminder", ref: m.id });
    assert.equal(p.payload.aps.alert.title, "Nina");
    assert.equal(p.payload.aps.sound, "default");

    const done = await act({ ref: m.id, action: "done" });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.deepEqual(done.data, { state: "done", text: "C'est noté" });
    const after = await current(c, m.id);
    assert.ok(after.reminder.done >= m.createdAt);
    assert.equal(after.reminder.later, undefined);
    assert.equal(after.device, "orion-sync");
    await until(async () => (await fiche(key))?.doneAt === after.reminder.done);

    // L'iPad, qui l'avait reçue aussi, la voit remplacée sans son ; l'iPhone remplace la sienne lui-même.
    await until(() => apns.pushed.some((p) => p.token === IPAD_TOKEN && p.payload.aps["interruption-level"] === "passive"));
    const replaced = apns.pushed.filter((p) => p.payload.aps["interruption-level"] === "passive");
    assert.deepEqual(
      replaced.map((p) => [p.token, p.headers["apns-collapse-id"], p.payload.aps.alert.body, p.payload.aps.category]),
      [[IPAD_TOKEN, m.id.slice(0, 64), "C'est noté", undefined]],
    );

    const again = await act({ ref: m.id, action: "later", at: Date.now() + 3_600_000 });
    assert.equal(again.status, 409);
    assert.equal(again.data.error.code, "settled");
    assert.equal(again.data.error.message, "C'est déjà noté.");
  });

  it("« Dans 1 h » : un rappel unique de plus, à l'heure de l'utilisateur ; le message dit quand il revient", async () => {
    const c = await conversation();
    const { key, job: j } = await reminder(c, "Prendre mes médicaments", { kind: "cron", expr: "0 9 * * *" });
    fire(j, "Prendre mes médicaments");
    const m = await arrived(c);
    assert.equal((await pushedFor(m.id)).payload.aps.category, "ORION_REMINDER");
    created.length = 0;

    const at = Date.now() + 3_600_000;
    const later = await act({ ref: m.id, action: "later", at });
    assert.equal(later.status, 200, JSON.stringify(later.data));
    const when = Math.floor(at / 60_000) * 60_000;
    assert.equal(later.data.text, laterText(when, PARIS));
    assert.match(later.data.text, /^Je te le rappelle (à|demain à) \d{1,2} h( \d\d)?$/);

    // Le même rappel, une fois, à l'heure murale de Paris avec son décalage ; la tâche qui revient ne bouge pas.
    assert.equal(created.length, 1);
    assert.equal(created[0].name, "Prendre mes médicaments");
    assert.match(created[0].prompt, /Prendre mes médicaments$/);
    assert.equal(created[0].schedule, hermesAt(when));
    assert.equal(j.schedule.expr, "0 9 * * *");

    const after = await current(c, m.id);
    const copy = jobs().find((x) => x.name === "Prendre mes médicaments" && x.id !== j.id)!;
    assert.deepEqual(after.reminder.later, { at: when, key: `default:${copy.id}` });
    // Il revient dans la même conversation, par Nina.
    const copied = await fiche(`default:${copy.id}`);
    assert.equal(copied.conversationId, c);
    assert.equal(copied.agentId, "nina");
    assert.equal(copied.reminder, "Prendre mes médicaments");
    assert.equal((await fiche(key)).doneAt, undefined, "pas coché : il reviendra");

    const again = await act({ ref: m.id, action: "done" });
    assert.equal(again.status, 409);
    assert.equal(again.data.error.message, `Déjà reporté : ${laterText(when, PARIS).replace(/^J/, "j")}.`);
  });

  it("un passage plus récent est arrivé : le bouton de l'ancien ne fait rien", async () => {
    const c = await conversation();
    const { key, job: j } = await reminder(c, "Arroser les plantes", { kind: "cron", expr: "0 18 * * *" });
    fire(j, "Arroser les plantes");
    const first = await arrived(c);
    await sleep(1100);
    fire(j, "Arroser les plantes");
    await arrived(c, 2);
    await until(async () => (await fiche(key))?.lastRunAt === Date.parse(j.last_run_at));
    const old = await act({ ref: first.id, action: "done" });
    assert.equal(old.status, 410);
    assert.equal(old.data.error.message, "Ce rappel est déjà revenu depuis.");
    assert.equal((await fiche(key)).doneAt, undefined);
  });

  it("refusé sans la clé de l'appareil, ou pour un message qui n'est pas un rappel", async () => {
    const c = await conversation();
    const { job: j } = await reminder(c, "Sortir les poubelles", { kind: "once", at: upcoming(3, "19:00") });
    fire(j, "Sortir les poubelles", { last: true });
    const m = await arrived(c);
    assert.equal((await act({ ref: m.id, action: "done" }, KEY)).status, 403);
    assert.equal((await act({ ref: "inconnu", action: "done" })).status, 410);
    assert.equal((await act({ ref: m.id, action: "later" })).status, 400, "« Plus tard » sans heure");
    assert.equal((await act({ ref: m.id, action: "later", at: Date.now() - 3_600_000 })).status, 400, "une heure passée");
  });

  it("une tâche qui n'est pas un rappel : sa notification n'a pas de boutons", async () => {
    const c = await conversation();
    const r = await b.call("/routines", { name: "Point du lundi", prompt: "Fais le point sur mes mails.", schedule: { kind: "cron", expr: "0 8 * * 1" }, conversationId: c, agentId: "nina" });
    assert.equal(r.status, 201);
    const j = jobs().find((x) => x.id === r.data.routine.jobId)!;
    fire(j, "Trois factures à payer.");
    const m = await arrived(c);
    const p = await pushedFor(m.id);
    assert.equal(p.payload.aps.category, undefined);
    assert.equal(p.payload.action, undefined);
  });
});

describe("depuis l'app", () => {
  it("« Fait » sur le message, puis décoché dans la vue : la fiche et le message suivent", async () => {
    const c = await conversation();
    const { key, job: j } = await reminder(c, "Faire du sport", { kind: "cron", expr: "0 7 * * *" });
    fire(j, "Faire du sport");
    const m = await arrived(c);
    const path = `/routines/${encodeURIComponent(key)}`;

    const done = await b.call(`${path}/done`, { messageId: m.id });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    assert.ok(done.data.routine.doneAt >= m.createdAt);
    assert.equal((await current(c, m.id)).reminder.done, done.data.routine.doneAt);
    // Deux fois : rien de plus.
    assert.equal((await b.call(`${path}/done`, { messageId: m.id })).status, 200);

    // La vue Rappels ne connaît pas le message : c'est celui du dernier passage qui suit.
    const undone = await b.call(`${path}/done`, { done: false });
    assert.equal(undone.status, 200);
    assert.equal(undone.data.routine.doneAt, undefined);
    assert.equal((await current(c, m.id)).reminder.done, undefined);
    const again = await b.call(`${path}/done`, {});
    assert.ok(again.data.routine.doneAt > 0);
    assert.ok((await current(c, m.id)).reminder.done > 0);
  });

  it("« Plus tard » sur un rappel unique pas encore passé : il est déplacé, pas copié", async () => {
    const c = await conversation();
    const { key, job: j } = await reminder(c, "Rendre les livres", { kind: "once", at: upcoming(6, "10:00") });
    created.length = 0;
    updated.length = 0;
    const at = Date.now() + 15 * 60_000;
    const r = await b.call(`/routines/${encodeURIComponent(key)}/later`, { at });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.at, Math.floor(at / 60_000) * 60_000);
    assert.equal(r.data.routine.key, key);
    assert.equal(created.length, 0);
    assert.deepEqual(updated, [{ id: j.id, updates: { schedule: hermesAt(r.data.at) } }]);
    assert.equal(r.data.routine.nextRunAt, r.data.at);
  });

  it("« Plus tard » sur le message, deux fois : la seconde est refusée", async () => {
    const c = await conversation();
    const { key, job: j } = await reminder(c, "Appeler maman", { kind: "once", at: upcoming(7, "18:00") });
    fire(j, "Appeler maman", { last: true });
    const m = await arrived(c);
    const path = `/routines/${encodeURIComponent(key)}/later`;
    const first = await b.call(path, { at: Date.now() + 3_600_000, messageId: m.id });
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.notEqual(first.data.routine.key, key, "un rappel de plus : le premier est passé");
    assert.equal((await current(c, m.id)).reminder.later.key, first.data.routine.key);
    const second = await b.call(path, { at: Date.now() + 7_200_000, messageId: m.id });
    assert.equal(second.status, 409);
    assert.equal(jobs().filter((x) => x.name === "Appeler maman").length, 2);
  });
});

describe("les mots et les heures", () => {
  // Dimanche 8 novembre 2026, 14 h 55 à Paris.
  const NOW = Date.parse("2026-11-08T14:55:00+01:00");
  it("quand il revient", () => {
    assert.equal(laterText(Date.parse("2026-11-08T15:10:00+01:00"), PARIS, NOW), "Je te le rappelle à 15 h 10");
    assert.equal(laterText(Date.parse("2026-11-09T09:00:00+01:00"), PARIS, NOW), "Je te le rappelle demain à 9 h");
    assert.equal(laterText(Date.parse("2026-11-12T09:00:00+01:00"), PARIS, NOW), "Je te le rappelle jeudi à 9 h");
  });

  it("un rappel qu'un agent crée se reconnaît, même avec des apostrophes typographiques", () => {
    const typed = routineOf({ id: "a1", name: "CAF", prompt: `${REMINDER.replace(/'/g, "’")}\n\nAppeler la CAF`, schedule: { kind: "cron", expr: "0 9 5 * *" } }, PARIS, undefined, undefined);
    assert.equal(typed.reminder, "Appeler la CAF");
    assert.equal(typed.prompt, undefined);
  });

  it("l'heure unique que Hermes reçoit : murale dans le fuseau, ou en UTC", () => {
    assert.deepEqual(onceAt(Date.parse("2026-11-08T15:10:00+01:00"), PARIS), { kind: "once", at: "2026-11-08T15:10" });
    assert.deepEqual(onceAt(Date.parse("2026-11-08T00:05:00+01:00"), PARIS), { kind: "once", at: "2026-11-08T00:05" });
    assert.deepEqual(onceAt(Date.parse("2026-11-08T15:10:00+01:00"), null), { kind: "once", at: "2026-11-08T14:10+00:00" });
  });
});
