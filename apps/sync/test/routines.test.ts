/**
 * Les routines (`src/routines.ts`) : le miroir des tâches planifiées de Hermes en fiches `routine`, les actions des apps
 * (créer, modifier, mettre en pause, reprendre, lancer, supprimer), le fuseau de l'utilisateur mis dans Hermes, et les
 * passages manqués. Un faux tableau de bord de Hermes sert les tâches, comme `hermes serve`.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { missedText, occurrences, offsetAt, REMINDER, revisionOf, routineOf, scheduleText } from "../src/routines.ts";
import { bench, KEY, until, type Bench } from "./bench.ts";

const SERVE_TOKEN = "jeton-du-tableau-de-bord";
type Job = Record<string, any> & { id: string };
/** Les tâches du faux tableau de bord, par profil ('' : par défaut). */
const jobs = new Map<string, Job>();
const zones = new Map<string, string>();
/** Les profils dont le gateway fait tourner quelque chose (une réponse, une tâche…). */
const busy = new Set<string>();
const calls: string[] = [];
let serve: Server;
let b: Bench;
let n = 0;

async function json(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

function job(fields: Partial<Job> & { name: string }): Job {
  const j: Job = {
    id: `j${++n}`,
    prompt: "Fais le point sur mes mails.",
    schedule: { kind: "cron", expr: "0 8 * * 1", display: "0 8 * * 1" },
    enabled: true,
    state: "scheduled",
    next_run_at: new Date(Date.now() + 86_400_000).toISOString(),
    last_run_at: null,
    last_status: null,
    created_at: new Date().toISOString(),
    profile_name: "default",
    is_default_profile: true,
    ...fields,
  };
  jobs.set(j.id, j);
  return j;
}

before(async () => {
  serve = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.headers.authorization !== `Bearer ${SERVE_TOKEN}`) return void res.writeHead(401).end();
    const reply = (data: unknown, status = 200) => void res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    const profile = url.searchParams.get("profile") ?? "";
    calls.push(`${req.method} ${url.pathname}${profile ? `?profile=${profile}` : ""}`);
    if (url.pathname === "/api/profiles") {
      return reply({ profiles: [{ name: "default", path: "/home/agent/.hermes", is_default: true }, { name: "lea", path: "/home/agent/.hermes/profiles/lea", is_default: false }] });
    }
    if (url.pathname === "/api/config" && req.method === "GET") return reply({ timezone: zones.get(profile) ?? "" });
    if (url.pathname === "/api/config" && req.method === "PUT") {
      zones.set(profile, (await json(req)).config.timezone);
      return reply({ ok: true });
    }
    if (url.pathname === "/api/status" && req.method === "GET") return reply({ gateway_running: true, gateway_busy: busy.has(profile) });
    if (url.pathname === "/api/gateway/restart" && req.method === "POST") return reply({ ok: true, name: "gateway-restart" });
    if (url.pathname === "/api/cron/jobs" && req.method === "GET") return reply([...jobs.values()]);
    if (url.pathname === "/api/cron/jobs" && req.method === "POST") {
      const body = await json(req);
      const schedule = /^every (\d+)m$/.test(body.schedule)
        ? { kind: "interval", minutes: Number(body.schedule.slice(6, -1)) }
        : body.schedule.includes("T")
          ? { kind: "once", run_at: body.schedule }
          : { kind: "cron", expr: body.schedule };
      const created = job({ name: body.name, prompt: body.prompt, schedule, deliver: body.deliver, profile_name: profile || "default", is_default_profile: !profile });
      return reply({ job: created });
    }
    const m = /^\/api\/cron\/jobs\/([^/]+)(?:\/(pause|resume|trigger|runs))?$/.exec(url.pathname);
    const j = m && jobs.get(m[1]);
    if (!m || !j) return reply({ detail: "Not found" }, 404);
    if (req.method === "GET" && m[2] === "runs") return reply({ runs: [{ id: "s1", source: "cron", started_at: Date.now() / 1000 - 60, preview: "Trois factures à payer" }], limit: 10 });
    if (req.method === "GET") return reply(j);
    if (req.method === "PUT") {
      const { updates } = await json(req);
      if (updates.schedule) {
        updates.schedule = /^every (\d+)m$/.test(updates.schedule) ? { kind: "interval", minutes: Number(updates.schedule.slice(6, -1)) } : { kind: "cron", expr: updates.schedule };
      }
      Object.assign(j, updates);
      return reply({ job: j });
    }
    if (req.method === "DELETE") {
      jobs.delete(j.id);
      return reply({ ok: true });
    }
    if (m[2] === "pause") Object.assign(j, { enabled: false, state: "paused" });
    if (m[2] === "resume") Object.assign(j, { enabled: true, state: "scheduled" });
    return reply({ ok: true, job: j });
  });
  await new Promise<void>((resolve) => serve.listen(0, "127.0.0.1", resolve));
  b = await bench({
    HERMES_API_KEY: KEY,
    HERMES_SERVE_URL: `http://127.0.0.1:${(serve.address() as AddressInfo).port}`,
    HERMES_SERVE_TOKEN: SERVE_TOKEN,
    ROUTINES_POLL_MS: "300",
    // Les messages du Mac : de quoi passer une routine à « Quand un message arrive » (triggers.ts).
    ORION_MCP_TOKEN: "jeton-mcp-de-test-0123456789abcdef",
  });
});

after(async () => {
  await b.close();
  serve.close();
});

beforeEach(() => {
  calls.length = 0;
});

/** Les fiches `routine` que les appareils reçoivent, par clé (sans celles supprimées). */
async function routines(): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  let since = 0;
  for (;;) {
    const { data } = await b.call<{ changes: { kind: string; id: string; data: any; rev: number }[]; more: boolean }>(`/changes?since=${since}`);
    for (const c of data.changes) {
      if (c.kind !== "routine") continue;
      if (c.data) out.set(c.id, c.data);
      else out.delete(c.id);
    }
    if (!data.more) return out;
    since = Math.max(...data.changes.map((c) => c.rev));
  }
}

async function conversation(id: string): Promise<void> {
  const now = Date.now();
  const r = await b.call("/changes", {
    device: "mac",
    changes: [{ kind: "conversation", id, data: { kind: "direct", title: "Factures", agentIds: ["orion"], sessionId: `orion-${id}`, createdAt: now, updatedAt: now }, at: now }],
  });
  assert.equal(r.status, 200);
}

describe("la fiche d'une routine", () => {
  it("une tâche de Hermes, ce que l'app montre", () => {
    const r = routineOf(
      { id: "a1", name: " Point du lundi ", prompt: "Fais le point.", schedule: { kind: "cron", expr: "0 8 * * 1" }, enabled: true, state: "scheduled", next_run_at: "2026-11-02T08:00:00+01:00", last_status: "error" },
      "Europe/Paris",
      { conversationId: "c1", agentId: "lea", agentName: "Léa" },
      undefined,
    );
    assert.equal(r.name, "Point du lundi");
    assert.equal(r.prompt, "Fais le point.");
    assert.deepEqual(r.schedule, { kind: "cron", expr: "0 8 * * 1" });
    assert.equal(r.state, "scheduled");
    assert.equal(r.lastOutcome, "failed");
    assert.equal(r.nextRunAt, Date.parse("2026-11-02T08:00:00+01:00"));
    assert.equal(r.conversationId, "c1");
    assert.equal(r.timeZone, "Europe/Paris");
  });

  it("un rappel simple : son message, pas sa consigne ; une tâche technique : ni l'un ni l'autre", () => {
    const reminder = routineOf({ id: "a2", name: "Garage", prompt: `${REMINDER}\n\nAppeler le garage`, schedule: { kind: "once", run_at: "2026-11-01T09:00:00+01:00" } }, null, undefined, undefined);
    assert.equal(reminder.reminder, "Appeler le garage");
    assert.equal(reminder.prompt, undefined);
    const technical = routineOf({ id: "a3", name: "Script", script: "check.py", prompt: "x" }, null, undefined, undefined);
    assert.equal(technical.technical, true);
    assert.equal(technical.prompt, undefined);
  });

  it("en pause, ou terminée", () => {
    assert.equal(routineOf({ id: "a4", name: "x", enabled: false, state: "paused" }, null, undefined, undefined).state, "paused");
    assert.equal(routineOf({ id: "a5", name: "x", state: "completed", next_run_at: null }, null, undefined, undefined).state, "completed");
  });

  it("l'empreinte change avec la consigne, pas avec le prochain passage", () => {
    const base = { name: "x", prompt: "a", schedule: { kind: "cron", expr: "0 8 * * *" }, enabled: true };
    assert.equal(revisionOf(base), revisionOf({ ...base }));
    assert.notEqual(revisionOf(base), revisionOf({ ...base, prompt: "b" }));
  });
});

describe("les horaires", () => {
  it("dans la forme que Hermes lit, ou refusés en mots simples", () => {
    assert.equal(scheduleText({ kind: "cron", expr: "0  8 * * 1-5" }), "0 8 * * 1-5");
    assert.equal(scheduleText({ kind: "interval", minutes: 90 }), "every 90m");
    assert.equal(scheduleText({ kind: "once", at: "2026-11-01T09:00" }), "2026-11-01T09:00");
    assert.throws(() => scheduleText({ kind: "cron", expr: "0 8 * *" }), /This schedule isn't valid\./);
    assert.throws(() => scheduleText({ kind: "cron", expr: "99 8 * * *" }), /This schedule isn't valid\./);
    assert.throws(() => scheduleText({ kind: "interval", minutes: 2 }), /5 minutes/);
  });

  it("une date part avec le décalage du fuseau de l'utilisateur, changement d'heure compris", () => {
    assert.equal(offsetAt("2026-10-31T10:23", "Europe/Paris"), "+01:00");
    assert.equal(offsetAt("2026-07-01T10:00", "Europe/Paris"), "+02:00");
    assert.equal(offsetAt("2026-11-01T09:00", "America/New_York"), "-05:00");
    assert.equal(offsetAt("2026-10-31T09:00", "America/New_York"), "-04:00");
    assert.equal(offsetAt("2026-11-01T09:00", "Asia/Kolkata"), "+05:30");
    assert.equal(offsetAt("2026-11-01T09:00", "UTC"), "+00:00");
    assert.equal(scheduleText({ kind: "once", at: "2026-11-01T09:00" }, "Europe/Paris"), "2026-11-01T09:00+01:00");
    assert.equal(scheduleText({ kind: "once", at: "2026-11-01T09:00-05:00" }, "Europe/Paris"), "2026-11-01T09:00-05:00");
    assert.equal(scheduleText({ kind: "cron", expr: "0 8 * * *" }, "Europe/Paris"), "0 8 * * *");
  });

  it("les passages manqués, et leur phrase", () => {
    const from = Date.parse("2026-10-27T08:00:00+01:00");
    const times = occurrences({ kind: "cron", expr: "0 8 * * *" }, "Europe/Paris", from, Date.parse("2026-10-28T10:00:00+01:00"));
    assert.equal(times.length, 2);
    assert.equal(missedText("Point du matin", times, "Europe/Paris"), "“Point du matin” didn't run Tuesday, Oct 27 and Wednesday, Oct 28 (your agent was stopped).");
    assert.equal(occurrences({ kind: "interval", minutes: 60 }, null, 0, 3 * 3_600_000).length, 4);
  });
});

describe("les routines, par le service", () => {
  it("le service l'annonce", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("routines"));
  });

  it("le miroir : une fiche par tâche, sauf celles d'orion-veille ; une tâche supprimée disparaît", async () => {
    const lundi = job({ name: "Point du lundi" });
    job({ name: "Brief du matin", profile_name: "orion-veille", is_default_profile: false });
    const lea = job({ name: "Budget", profile_name: "lea", is_default_profile: false });
    await until(async () => (await routines()).has(`default:${lundi.id}`) && (await routines()).has(`lea:${lea.id}`), 5000);
    const list = await routines();
    assert.ok(![...list.values()].some((r) => r.name === "Brief du matin"));
    assert.equal(list.get(`default:${lundi.id}`).name, "Point du lundi");
    jobs.delete(lundi.id);
    await until(async () => !(await routines()).has(`default:${lundi.id}`), 5000);
  });

  it("créer une routine depuis l'app : elle est reliée à la conversation, et part en « local »", async () => {
    await conversation("c-creer");
    const r = await b.call<{ routine: any }>("/routines", { name: "Garage", reminder: "Appeler le garage", schedule: { kind: "cron", expr: "0 9 * * 2" }, conversationId: "c-creer" });
    assert.equal(r.status, 201);
    assert.equal(r.data.routine.reminder, "Appeler le garage");
    assert.equal(r.data.routine.conversationId, "c-creer");
    const created = [...jobs.values()].find((j) => j.name === "Garage")!;
    assert.equal(created.deliver, "local");
    assert.ok(created.prompt.startsWith(REMINDER));
  });

  it("refusée en mots simples : sans nom, sans horaire, ou un horaire impossible", async () => {
    await conversation("c-refus");
    assert.equal((await b.call("/routines", { name: "", prompt: "x", schedule: { kind: "cron", expr: "0 9 * * *" }, conversationId: "c-refus" })).status, 400);
    const bad = await b.call<{ error: { message: string } }>("/routines", { name: "x", prompt: "x", schedule: { kind: "cron", expr: "0 25 * * *" }, conversationId: "c-refus" });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error.message, /This schedule isn't valid\./);
  });

  it("modifier, mettre en pause, reprendre, lancer maintenant (une fois par minute), supprimer", async () => {
    const j = job({ name: "Factures" });
    const key = encodeURIComponent(`default:${j.id}`);
    const patched = await b.request<{ routine: any }>("PATCH", `/orion/v1/routines/${key}`, { name: "Factures du mois", schedule: { kind: "interval", minutes: 120 } });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.routine.name, "Factures du mois");
    assert.deepEqual(patched.data.routine.schedule, { kind: "interval", minutes: 120 });
    assert.equal((await b.call<{ routine: any }>(`/routines/${key}/pause`, {})).data.routine.state, "paused");
    assert.equal((await b.call<{ routine: any }>(`/routines/${key}/resume`, {})).data.routine.state, "scheduled");
    assert.equal((await b.call(`/routines/${key}/run`, {})).status, 202);
    assert.equal((await b.call(`/routines/${key}/run`, {})).status, 409);
    assert.ok(calls.includes(`POST /api/cron/jobs/${j.id}/trigger`));
    const runs = await b.call<{ runs: any[] }>(`/routines/${key}/runs`);
    assert.equal(runs.data.runs[0].excerpt, "Trois factures à payer");
    assert.equal((await b.request("DELETE", `/orion/v1/routines/${key}`)).status, 204);
    assert.ok(!jobs.has(j.id));
    assert.equal((await b.call(`/routines/${key}/pause`, {})).status, 404);
  });

  it("passer d'« À heure fixe » à « Quand quelque chose arrive », puis revenir : les mêmes nom, consigne et conversation", async () => {
    await conversation("c-bascule");
    const r = await b.call<{ routine: any }>("/routines", { name: "Maison", prompt: "Note les dates.", schedule: { kind: "cron", expr: "0 9 * * 1" }, conversationId: "c-bascule" });
    const job = [...jobs.values()].find((j) => j.name === "Maison")!;
    const fixed = `default:${job.id}`;
    assert.equal(r.data.routine.key, fixed);
    const trigger = { kind: "message", message: { from: { name: "Karim", handles: ["+33612345678"] } } };
    const switched = await b.request<{ routine: any }>("PATCH", `/orion/v1/routines/${encodeURIComponent(fixed)}`, { trigger });
    assert.equal(switched.status, 200, JSON.stringify(switched.data));
    const key = switched.data.routine.key as string;
    assert.match(key, /^@trigger:t_/);
    assert.equal(switched.data.routine.name, "Maison");
    assert.equal(switched.data.routine.prompt, "Note les dates.");
    assert.equal(switched.data.routine.conversationId, "c-bascule");
    assert.equal(switched.data.routine.schedule, null);
    assert.equal(switched.data.routine.trigger.text, "When Karim writes to you on iMessage");
    assert.ok(!jobs.has(job.id), "la tâche de Hermes est supprimée");
    await until(async () => (await routines()).has(key) && !(await routines()).has(fixed), 5000);
    const back = await b.request<{ routine: any }>("PATCH", `/orion/v1/routines/${encodeURIComponent(key)}`, { schedule: { kind: "cron", expr: "0 8 * * *" } });
    assert.equal(back.status, 200, JSON.stringify(back.data));
    assert.match(back.data.routine.key, /^default:/);
    const again = [...jobs.values()].find((j) => j.name === "Maison")!;
    assert.equal(again.prompt, "Note les dates.");
    await until(async () => !(await routines()).has(key), 5000);
  });

  it("le fuseau de l'utilisateur (sa fiche « me ») va dans Hermes, pour chaque profil sauf orion-veille", async () => {
    const now = Date.now();
    // L'agent par défaut est en train de répondre : son redémarrage le couperait.
    busy.add("");
    await b.call("/changes", { device: "mac", changes: [{ kind: "profile", id: "me", data: { name: "Camille", timeZone: "Europe/Paris" }, at: now }] });
    await until(async () => zones.get("") === "Europe/Paris" && zones.get("lea") === "Europe/Paris", 5000);
    assert.equal(zones.get("orion-veille"), undefined);
    // Hermes ne lit son fuseau qu'au démarrage : chaque gateway changé redémarre, mais seulement quand il ne fait rien.
    await until(async () => calls.includes("POST /api/gateway/restart?profile=lea"), 5000);
    assert.ok(!calls.includes("POST /api/gateway/restart?profile=orion-veille"));
    await new Promise((resolve) => setTimeout(resolve, 1000)); // plus de trois tours du miroir
    assert.ok(calls.includes("GET /api/status"));
    assert.ok(!calls.includes("POST /api/gateway/restart"));
    // La réponse est finie : il redémarre au tour suivant, une seule fois.
    busy.delete("");
    await until(async () => calls.includes("POST /api/gateway/restart"), 5000);
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(calls.filter((c) => c === "POST /api/gateway/restart").length, 1);
    // Une date choisie dans l'app part avec le décalage de ce fuseau.
    await conversation("c-fuseau");
    await b.call("/routines", { name: "Cadeaux", reminder: "Emballer les cadeaux", schedule: { kind: "once", at: "2026-12-24T18:00" }, conversationId: "c-fuseau" });
    const created = [...jobs.values()].find((j) => j.name === "Cadeaux")!;
    assert.deepEqual(created.schedule, { kind: "once", run_at: "2026-12-24T18:00+01:00" });
  });

  it("un passage manqué écrit une seule ligne dans la conversation, sans notification", async () => {
    await conversation("c-manque");
    const r = await b.call<{ routine: any }>("/routines", { name: "Point du matin", prompt: "Fais le point.", schedule: { kind: "cron", expr: "0 8 * * *" }, conversationId: "c-manque" });
    const j = jobs.get(r.data.routine.jobId)!;
    j.next_run_at = new Date(Date.now() - 3 * 3_600_000).toISOString();
    const missed = async () => {
      const { data } = await b.call<{ changes: { kind: string; parent?: string; data: any }[] }>("/changes?since=0");
      return data.changes.filter((c) => c.kind === "message" && c.parent === "c-manque" && c.data?.reminder?.outcome === "missed");
    };
    await until(async () => (await missed()).length === 1, 5000);
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal((await missed()).length, 1);
    assert.match((await missed())[0].data.text, /“Point du matin” didn't run .* \(your agent was stopped\)\./);
    await until(async () => (await routines()).get(`default:${j.id}`)?.missed?.count >= 1, 5000);
  });
});

describe("le rêve de nuit : des idées de routines, « Oui » et « Non merci »", () => {
  const ideas = async () => {
    const { data } = await b.call<{ changes: { kind: string; id: string; data: any }[] }>("/changes?since=0");
    const last = new Map<string, any>();
    for (const c of data.changes.filter((c) => c.kind === "routineIdea")) last.set(c.id, c.data);
    return [...last].filter(([, d]) => d).map(([id, d]) => ({ id, ...d }));
  };

  it("la nuit, une idée appuyée sur de vrais messages ; l'idée sans preuve est écartée", async () => {
    await conversation("c-reve");
    const now = Date.now();
    const said = (id: string, daysAgo: number, text: string) => ({
      kind: "message", id, parent: "c-reve", data: { id, role: "user", text, createdAt: now - daysAgo * 86_400_000, status: "done" }, at: now,
    });
    const orion = { kind: "agent", id: "orion", data: { id: "orion", name: "Orion", role: "", master: true }, at: now };
    // Pour le carnet d'erreurs : une réponse d'Orion, que l'utilisateur corrige juste après.
    const replied = { kind: "message", id: "r5", parent: "c-reve", data: { id: "r5", role: "assistant", agentId: "orion", text: "Le devis fait 1 200 € TTC.", createdAt: now - 43_200_000, status: "done" }, at: now };
    const corrected = said("r6", 0.49, "Non, je facture en HT !");
    assert.equal((await b.call("/changes", { device: "mac", changes: [orion, said("r1", 8, "Fais-moi le point sur mes factures"), said("r2", 1, "Le point sur mes factures stp"), said("r3", 1, "Merci"), said("r4", 3, "Quel temps demain à Lyon ?"), replied, corrected] })).status, 200);
    await b.stop();
    await b.start({ IDEAS: "on", IDEAS_NIGHT: "0-24", IDEAS_CHECK_MS: "300" });
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("ideas"));
    await until(async () => (await ideas()).length > 0, 10_000);
    const [idea] = await ideas();
    assert.equal(idea.name, "Point des factures");
    assert.equal(idea.conversationId, "c-reve");
    assert.deepEqual(idea.seen, { messages: 2, days: 2 });
    assert.equal((await ideas()).length, 1, "l'idée inventée n'est pas gardée");
  });

  it("« Oui » crée la routine dans sa conversation et retire l'idée", async () => {
    const [idea] = await ideas();
    const r = await b.call<{ routine: any }>(`/ideas/${idea.id}/accept`, {});
    assert.equal(r.status, 201);
    assert.equal(r.data.routine.name, "Point des factures");
    assert.equal(r.data.routine.conversationId, "c-reve");
    assert.ok([...jobs.values()].some((j) => j.name === "Point des factures"));
    await until(async () => (await ideas()).length === 0, 5000);
    assert.equal((await b.call(`/ideas/${idea.id}/accept`, {})).status, 404, "plus proposée");
  });

  const lessons = async () => {
    const { data } = await b.call<{ changes: { kind: string; id: string; data: any }[] }>("/changes?since=0");
    const last = new Map<string, any>();
    for (const c of data.changes.filter((c) => c.kind === "lesson")) last.set(c.id, c.data);
    return [...last].filter(([, d]) => d).map(([id, d]) => ({ id, ...d }));
  };

  it("la même nuit, le carnet d'erreurs propose une leçon pour la correction ; la leçon inventée est écartée", async () => {
    await until(async () => (await lessons()).length > 0, 10_000);
    const list = await lessons();
    assert.equal(list.length, 1);
    const [lesson] = list;
    assert.equal(lesson.agentId, "orion");
    assert.equal(lesson.conversationId, "c-reve");
    assert.equal(lesson.state, "proposed");
    assert.equal(lesson.rule, "Pour un devis, je donne d'abord le HT.");
    assert.ok(b.hermes.runs.some((r: any) => r.session.startsWith("orion-carnet-") && /User: Non, je facture en HT !/.test(r.input)));
  });

  it("« Oui » la range dans le carnet de l'agent", async () => {
    const [lesson] = await lessons();
    const r = await b.call<{ lesson: any }>(`/lessons/${lesson.id}/keep`, {});
    assert.equal(r.status, 200);
    assert.equal(r.data.lesson.state, "kept");
    await until(async () => (await lessons())[0]?.state === "kept", 5000);
  });
});

