/**
 * Les tâches planifiées des agents (`src/crons.ts`) : reliées à la conversation où l'agent les crée (« rappelle-moi »,
 * voir `fake-hermes.ts`), puis leur résultat écrit dans cette conversation à chaque passage, avec une notification.
 * Un faux tableau de bord de Hermes sert la liste des passages et leurs comptes rendus, comme `hermes serve`.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { after, before, beforeEach, describe, it } from "node:test";
import { answerOf, createdIn, sessionOf, withoutOrigin } from "../src/crons.ts";
import { bench, group, KEY, messages, PROFILE_KEY, turn, until, userMessage, waitMessages, type Bench } from "./bench.ts";
import { startFakeApns, type FakeApns } from "./fake-apns.ts";
import type { FakeJob } from "./fake-hermes.ts";

const SERVE_TOKEN = "jeton-du-tableau-de-bord";
const HOME = "/home/agent/.hermes";
const TOKEN = "c3".repeat(32);

/** Les comptes rendus des passages, par chemin, comme Hermes les range (cron/output/<tâche>/<date>.md). */
const docs = new Map<string, string>();
const reads: string[] = [];

let serve: Server;
let apns: FakeApns;
let b: Bench;

before(async () => {
  serve = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.headers.authorization !== `Bearer ${SERVE_TOKEN}`) return void res.writeHead(401).end();
    const json = (data: unknown) => void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    if (url.pathname === "/api/profiles") {
      return json({ profiles: [{ name: "default", path: HOME, is_default: true }, { name: "lea", path: `${HOME}/profiles/lea`, is_default: false }] });
    }
    // Comme Hermes 0.22.5 : les passages avec l'agent sont ses sessions, sans lien vers leur compte rendu.
    const runs = /^\/api\/cron\/jobs\/([^/]+)\/runs$/.exec(url.pathname);
    if (runs) return json({ runs: [{ id: `local-${runs[1]}`, source: "cron", started_at: Date.now() / 1000 }], limit: 5 });
    if (url.pathname === "/api/fs/list") {
      const dir = `${url.searchParams.get("path")}/`;
      const entries = [...docs.keys()].filter((p) => p.startsWith(dir)).map((p) => ({ name: p.slice(dir.length), path: p, isDirectory: false }));
      return json({ entries: entries.sort((x, y) => x.name.localeCompare(y.name)) });
    }
    if (url.pathname === "/api/fs/download") {
      const path = url.searchParams.get("path") ?? "";
      reads.push(`${path}${url.searchParams.get("profile") ? `?profile=${url.searchParams.get("profile")}` : ""}`);
      const doc = docs.get(path);
      return void (doc ? res.writeHead(200, { "Content-Type": "text/markdown" }).end(doc) : res.writeHead(404).end());
    }
    res.writeHead(404).end();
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
    WATCH_POLL_MS: "200",
    WATCH_GRACE_MS: "300",
    APNS_KEY_FILE: file,
    APNS_KEY_ID: "ABC123DEFG",
    APNS_TEAM_ID: "ZZFMM59KZH",
    APNS_URL: apns.urls.production,
    APNS_SANDBOX_URL: apns.urls.sandbox,
  });
  assert.equal((await b.call("/push/register", { device: "iphone", token: TOKEN, platform: "ios" })).status, 200);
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
/** Les notifications des rappels (pas celle de la réponse qui a créé la tâche). */
const pushedFor = (conversationId: string) =>
  apns.pushed.filter((p) => p.payload.conversationId === conversationId && String(p.headers["apns-collapse-id"]).startsWith("cron-"));
const reminders = (list: any[]) => list.filter((m) => m.reminder);

/** La tâche que l'agent vient de créer dans la session. */
async function jobOf(session: string): Promise<FakeJob> {
  let id = "";
  await until(() => Boolean((id = createdIn((b.hermes.sessions.get(session) ?? []) as any, 0).at(-1)?.id ?? "")));
  return b.hermes.jobs.find((j) => j.id === id)!;
}

/**
 * Un passage de la tâche : son compte rendu est rangé, puis Hermes note qu'elle a tourné. Les deux à l'heure de Hermes,
 * ici celle de Paris en hiver : le nom du fichier sans décalage, `last_run_at` avec.
 */
function fire(job: FakeJob, content: string, { last = false } = {}): void {
  const wall = new Date(Date.now() + 3_600_000).toISOString().slice(0, 19);
  const home = job.profile ? `${HOME}/profiles/${job.profile}` : HOME;
  docs.set(`${home}/cron/output/${job.id}/${wall.replace("T", "_").replace(/:/g, "-")}.md`, content);
  job.last_run_at = `${wall}.500000+01:00`;
  job.last_status = "ok";
  if (last) Object.assign(job, { state: "completed", enabled: false, next_run_at: null });
}

/** Hermes note un passage sans en avoir écrit le compte rendu (pas encore, ou jamais). */
function fireWithoutDoc(job: FakeJob): void {
  job.last_run_at = `${new Date(Date.now() + 3_600_000).toISOString().slice(0, 19)}.500000+01:00`;
}

/** Le compte rendu d'une tâche sans agent (un script), comme Hermes l'écrit. */
const scriptDoc = (output: string) =>
  `# Cron Job: Rappel de test\n\n**Job ID:** x\n**Run Time:** 2026-10-27 09:46:49\n**Mode:** no_agent (script)\n\n---\n\n${output}\n`;

/** Le compte rendu d'une tâche avec l'agent : la consigne, puis sa réponse, chacune précédée de sa longueur. */
const agentDoc = (prompt: string, response: string) =>
  `# Cron Job: Résumé\n\n**Job ID:** x\n**Run Time:** 2026-10-27 07:04:12\n**Schedule:** 0 7 * * *\n\n` +
  `**Prompt Characters:** ${prompt.length}\n## Prompt\n\n${prompt}\n\n**Response Characters:** ${response.length}\n## Response\n\n${response}\n`;

describe("dans une conversation directe", () => {
  /** Ce que fait une app : lancer le run sur Hermes, écrire sa réponse en cours, demander au service de la suivre. */
  async function direct(text: string, agent: { id: string; name: string; profile?: string }) {
    const conversationId = randomUUID();
    const messageId = randomUUID();
    const sessionId = `orion-${conversationId}`;
    const res = await fetch(`${b.hermes.url}${agent.profile ? `/p/${agent.profile}` : ""}/v1/runs`, {
      method: "POST",
      headers: { Authorization: `Bearer ${agent.profile ? PROFILE_KEY : KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ input: text, session_id: sessionId }),
    });
    const { run_id: runId } = (await res.json()) as { run_id: string };
    await b.call("/changes", {
      device: "iphone",
      changes: [
        { kind: "agent", id: agent.id, data: { name: agent.name }, at: Date.now() },
        { kind: "conversation", id: conversationId, data: { kind: "direct", agentIds: [agent.id], sessionId, title: agent.name, updatedAt: 1 }, at: Date.now() },
        { kind: "message", id: messageId, parent: conversationId, data: { role: "assistant", agentId: agent.id, text: "", createdAt: Date.now(), status: "running", runId }, at: Date.now() },
      ],
    });
    const watch = { conversationId, messageId, runId, agentName: agent.name, ...(agent.profile ? { profile: agent.profile } : {}) };
    assert.equal((await b.call("/runs/watch", watch)).status, 202);
    return { conversationId, sessionId };
  }

  it("le service annonce qu'il ramène les tâches planifiées", async () => {
    const { data } = await b.call("/health", undefined, null);
    assert.ok(data.features.includes("crons"));
  });

  it("le résultat revient dans la conversation, au nom de l'agent, avec une notification", async () => {
    const { conversationId, sessionId } = await direct("Rappelle-moi d'appeler maman à 9 h", { id: "nina", name: "Nina" });
    const job = await jobOf(sessionId);
    // Reliée : elle ne part plus sur une messagerie, le service la ramène ici.
    await until(() => job.deliver === "local");

    fire(job, scriptDoc("Il est 9 h : appelle maman !"), { last: true });
    const list = await waitMessages(b, conversationId, (l) => reminders(l).length === 1);
    const [reminder] = reminders(list);
    assert.equal(reminder.text, "Il est 9 h : appelle maman !");
    assert.equal(reminder.agentId, "nina");
    assert.equal(reminder.status, "done");
    assert.equal(reminder.device, "orion-sync");
    assert.deepEqual(reminder.reminder, { jobId: job.id, name: "Rappel de test", key: `default:${job.id}` });
    assert.ok(reminder.createdAt > list.find((m) => m.runId).createdAt, "après la réponse qui l'a créée");

    await until(() => pushedFor(conversationId).length === 1);
    assert.deepEqual(pushedFor(conversationId)[0].payload.aps.alert, { title: "Nina", body: "Il est 9 h : appelle maman !" });

    // Un seul passage : rien de plus ensuite.
    await sleep(1000);
    assert.equal(reminders(await messages(b, conversationId)).length, 1);
  });

  it("chaque passage d'une tâche qui revient ; rien pour un passage silencieux", async () => {
    const { conversationId, sessionId } = await direct("Rappelle-moi de boire de l'eau", { id: "nina", name: "Nina" });
    const job = await jobOf(sessionId);
    await until(() => job.deliver === "local");

    fire(job, scriptDoc("Bois un verre d'eau."));
    await waitMessages(b, conversationId, (l) => reminders(l).length === 1);
    await sleep(1100); // une autre seconde : un autre compte rendu
    fire(job, `# Cron Job: Rappel de test\n\n**Job ID:** x\n**Run Time:** …\n**Mode:** no_agent (script)\n**Status:** silent (empty output)\n`);
    await sleep(1000);
    assert.equal(reminders(await messages(b, conversationId)).length, 1);
    await sleep(1100);
    fire(job, agentDoc("Rappelle « ## Response » à l'utilisateur.", "Encore un verre d'eau !"));
    const list = await waitMessages(b, conversationId, (l) => reminders(l).length === 2);
    assert.equal(reminders(list)[1].text, "Encore un verre d'eau !");
  });

  it("un agent à profil dédié : sa tâche, son dossier", async () => {
    assert.equal((await b.request("PUT", "/orion/v1/profiles/lea", { key: PROFILE_KEY })).status, 204);
    const { conversationId, sessionId } = await direct("Rappelle-moi le budget", { id: "lea", name: "Léa", profile: "lea" });
    const job = await jobOf(sessionId);
    assert.equal(job.profile, "lea");
    await until(() => job.deliver === "local");
    fire(job, scriptDoc("Le budget de la semaine : 120 €."), { last: true });
    const [reminder] = reminders(await waitMessages(b, conversationId, (l) => reminders(l).length === 1));
    assert.equal(reminder.profile, "lea");
    assert.ok(reads.some((r) => r.startsWith(`${HOME}/profiles/lea/cron/output/${job.id}/`) && r.endsWith("?profile=lea")));
  });

  it("une conversation supprimée : plus rien n'y revient", async () => {
    const { conversationId, sessionId } = await direct("Rappelle-moi le linge", { id: "nina", name: "Nina" });
    const job = await jobOf(sessionId);
    await until(() => job.deliver === "local");
    await b.call("/changes", { device: "iphone", changes: [{ kind: "conversation", id: conversationId, data: null, at: Date.now() }] });
    await sleep(700);
    fire(job, scriptDoc("Le linge !"));
    await sleep(1000);
    assert.equal(pushedFor(conversationId).length, 0);
  });
});

describe("dans un groupe mené par le service", () => {
  it("le rappel revient dans le groupe, au nom du membre qui l'a créé", async () => {
    const c = group();
    await turn(b, c, userMessage("@Marc rappelle-moi de réserver le train"), ["marc"]);
    const job = await jobOf(`${c.sessionId}-marc`);
    await until(() => job.deliver === "local");
    fire(job, scriptDoc("Pense à réserver le train."), { last: true });
    const [reminder] = reminders(await waitMessages(b, c.id, (l) => reminders(l).length === 1));
    assert.equal(reminder.agentId, "marc");
    await until(() => pushedFor(c.id).length === 1);
    assert.deepEqual(pushedFor(c.id)[0].payload.aps.alert, { title: "Marc", subtitle: "Week-end", body: "Pense à réserver le train." });
  });

  it("le membre reçoit son rappel au tour suivant : sa session ne l'a pas vu", async () => {
    const c = group();
    await turn(b, c, userMessage("@Marc rappelle-moi les billets"), ["marc"]);
    const job = await jobOf(`${c.sessionId}-marc`);
    await until(() => job.deliver === "local");
    fire(job, scriptDoc("Les billets !"), { last: true });
    await waitMessages(b, c.id, (l) => reminders(l).length === 1);
    await turn(b, c, userMessage("@Marc c'est fait"), ["marc"]);
    await until(() => b.hermes.runs.some((r) => r.session === `${c.sessionId}-marc` && r.input.includes("c'est fait")));
    const run = b.hermes.runs.find((r) => r.session === `${c.sessionId}-marc` && r.input.includes("c'est fait"))!;
    assert.match(run.input, /\[Group “Week-end”\]\nMarc \(scheduled reminder “Rappel de test”\): Les billets !\nThe user: @Marc c'est fait\n\nYour turn, Marc: reply to the user\./);
  });
});

describe("relier à la main une tâche d'avant (scripts/cron-link.ts)", () => {
  const APP = fileURLToPath(new URL("..", import.meta.url));
  // Sans bloquer : le faux Hermes, que le script appelle, tourne dans ce processus.
  const script = async (...args: string[]) =>
    (
      await promisify(execFile)(process.execPath, ["scripts/cron-link.ts", ...args], {
        cwd: APP,
        env: { ...process.env, DATABASE_URL: b.database, HERMES_URL: b.hermes.url, HERMES_API_KEY: KEY },
        encoding: "utf8",
      })
    ).stdout;

  it("la tâche revient ensuite dans la conversation, et seulement là avec --only-here", async () => {
    const conversationId = randomUUID();
    await b.call("/changes", {
      device: "mac",
      changes: [
        { kind: "agent", id: "gaby", data: { name: "Gaby" }, at: Date.now() },
        { kind: "conversation", id: conversationId, data: { kind: "direct", agentIds: ["gaby"], sessionId: `orion-${conversationId}`, title: "Gaby", updatedAt: 1 }, at: Date.now() },
      ],
    });
    const job: FakeJob = {
      id: "ancienne0001",
      name: "Message de midi",
      deliver: "all",
      enabled: true,
      state: "scheduled",
      created_at: "2026-10-26T20:00:00+00:00",
      last_run_at: "2026-10-27T08:45:49+00:00",
      last_status: "ok",
      next_run_at: "2026-10-28T08:45:00+00:00",
    };
    b.hermes.jobs.push(job);
    fire(job, scriptDoc("Un passage d'avant, à ne pas reprendre."));
    job.last_run_at = "2026-10-27T08:45:49+00:00";

    assert.match(await script("add", job.id, conversationId, "--only-here"), /“Message de midi” linked to the conversation “Gaby”, on behalf of Gaby\./);
    assert.equal(job.deliver, "local");
    assert.match(await script("list"), /default\/ancienne0001\t“Message de midi”/);
    await assert.rejects(script("add", job.id, conversationId), /already linked/);

    await sleep(700);
    assert.equal(reminders(await messages(b, conversationId)).length, 0, "les passages d'avant ne sont pas repris");
    await sleep(1100);
    fire(job, scriptDoc("Chúc em buổi trưa ngon miệng nhé"));
    const [reminder] = reminders(await waitMessages(b, conversationId, (l) => reminders(l).length === 1));
    assert.equal(reminder.text, "Chúc em buổi trưa ngon miệng nhé");
    assert.equal(reminder.agentId, "gaby");
  });

  it("un passage noté sans compte rendu ne reprend pas celui du passage d'avant", async () => {
    const conversationId = randomUUID();
    await b.call("/changes", {
      device: "mac",
      changes: [
        { kind: "agent", id: "gaby", data: { name: "Gaby" }, at: Date.now() },
        { kind: "conversation", id: conversationId, data: { kind: "direct", agentIds: ["gaby"], sessionId: `orion-${conversationId}`, title: "Gaby", updatedAt: 1 }, at: Date.now() },
      ],
    });
    const job: FakeJob = {
      id: "ancienne0002",
      name: "Veille",
      deliver: "local",
      enabled: true,
      state: "scheduled",
      created_at: "2026-10-30T10:00:00+01:00",
      last_run_at: null,
      last_status: null,
      next_run_at: "2026-11-03T12:00:00+01:00",
    };
    b.hermes.jobs.push(job);
    fire(job, agentDoc("Cherche", "Le passage d'avant, jamais livré."));
    await script("add", job.id, conversationId);

    await sleep(1100);
    fireWithoutDoc(job);
    await sleep(1000);
    assert.equal(reminders(await messages(b, conversationId)).length, 0);

    await sleep(1100);
    fire(job, agentDoc("Cherche", "Trois offres ce midi."));
    const [reminder] = reminders(await waitMessages(b, conversationId, (l) => reminders(l).length === 1));
    assert.equal(reminder.text, "Trois offres ce midi.");
  });
});

describe("lire les sessions et les comptes rendus", () => {
  it("les tâches créées, d'après les résultats de cronjob_manage", () => {
    const row = (tool: string, content: unknown, timestamp = 100) => ({ role: "tool", tool_name: tool, content: JSON.stringify(content), timestamp });
    const rows = [
      row("cronjob_manage", { success: true, job_id: "a1", name: "Matin" }),
      row("cronjob_manage", { success: true, count: 1, jobs: [{ id: "zz" }] }),
      row("cronjob_manage", { success: false, error: "schedule is required" }),
      row("terminal", { success: true, job_id: "pas-une-tache" }),
      row("cronjob_manage", { success: true, job_id: "a1", name: "Matin" }),
      row("cronjob_manage", { success: true, job_id: "b2" }, 10),
    ];
    assert.deepEqual(createdIn(rows, 50_000), [{ id: "a1", name: "Matin" }]);
  });

  it("où la tâche envoie son résultat une fois reliée", () => {
    assert.equal(withoutOrigin("origin"), "local");
    assert.equal(withoutOrigin("origin,all"), "all");
    assert.equal(withoutOrigin(["origin", "discord:123"]), "discord:123");
    assert.equal(withoutOrigin("all"), undefined);
    assert.equal(withoutOrigin("local"), undefined);
    assert.equal(withoutOrigin(null), undefined);
  });

  it("la session de l'agent dans la conversation", () => {
    const direct = { kind: "direct", agentIds: ["nina"], sessionId: "orion-1" };
    assert.equal(sessionOf(direct, "nina"), "orion-1");
    assert.equal(sessionOf(direct, "marc"), "orion-1-marc", "un invité a la sienne");
    assert.equal(sessionOf({ kind: "direct", agentIds: [], sessionId: "orion-2" }, undefined), "orion-2", "conversation libre");
    assert.equal(sessionOf({ kind: "group", agentIds: ["marc"], sessionId: "orion-3", sessions: { marc: "s-marc" } }, "marc"), "s-marc");
  });

  it("ce qu'un passage a produit", () => {
    assert.deepEqual(answerOf(scriptDoc("Bonjour !\n\nLigne 2")), { text: "Bonjour !\n\nLigne 2" });
    assert.deepEqual(answerOf(agentDoc("Dis « ## Response » puis bonjour", "Bonjour 👋")), { text: "Bonjour 👋" });
    assert.deepEqual(answerOf("# Cron Job: X\n\n## Prompt\n\nDis bonjour\n\n## Response\n\nBonjour\n"), { text: "Bonjour" });
    assert.equal(answerOf(agentDoc("Surveille", "[SILENT]")), null);
    assert.equal(answerOf(scriptDoc("")), null);
    assert.equal(answerOf("# Cron Job: X\n\n**Mode:** no_agent (script)\n**Status:** silent (wakeAgent=false)\n"), null);
    assert.deepEqual(answerOf("# Cron Job: X\n\n**Mode:** no_agent (script)\n**Status:** script failed\n\nTraceback…\n"), { failed: "script failed" });
    assert.deepEqual(answerOf("# Cron Job: X\n\nError: model unavailable\n"), { failed: "model unavailable" });
  });
});
