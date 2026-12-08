/**
 * Les projets de l'agent Dev (projects.ts, projectsApi.ts) : les routes de l'app, le serveur MCP orion-projets avec la
 * carte avant de toucher à un site, et les règles du développeur pour les runs de son profil (guard.ts). Un faux
 * `orion-projets` (fake-projets.ts) remplace ssh et note chaque appel. Le profil des projets est ici `lea`, celui que le
 * faux Hermes connaît.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { GUARD } from "../src/guard.ts";
import { parseSetup } from "../src/projects.ts";
import { bench, everything, group, PROFILE_KEY, replies, turn, until, userMessage, waitMessages, type Bench } from "./bench.ts";
import { CONFIG, fakeProjets, type FakeProjets } from "./fake-projets.ts";

const MCP_TOKEN = "jeton-mcp-de-test-assez-long-0123456789";

let b: Bench;
let fake: FakeProjets;
before(async () => {
  fake = fakeProjets("lea");
  b = await bench({ ...fake.env, ORION_MCP_TOKEN: MCP_TOKEN, ACCESS_HOLD_MS: "4000" });
});
after(async () => {
  await b.close();
  fake.close();
});

const calls = () => fake.calls();
const post = (path: string, body: unknown = {}) => b.call(path, body);
const journal = async () => (await b.call<{ entries: any[] }>("/journal")).data.entries.filter((e) => e.area === "projects");

async function mcp(body: unknown, token: string | null = MCP_TOKEN) {
  const res = await fetch(b.url.replace("/orion/v1", "/mcp/projets"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}
const tool = async (name: string, args: Record<string, unknown> = {}) => (await mcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data.result;
const text = (result: any): string => result.content[0].text;

const latest = async (kind: string) => {
  const last = new Map<string, any>();
  for (const c of (await everything(b)).filter((c) => c.kind === kind)) {
    if (c.data) last.set(c.id, c.data);
    else last.delete(c.id);
  }
  return [...last].map(([id, d]) => ({ id, ...d }));
};
const pendingAccess = async () => {
  let found: any;
  await until(async () => (found = (await latest("access")).find((a) => a.state === "pending")) !== undefined, 5000);
  return found;
};

describe("la configuration", () => {
  it("se vérifie : un profil, des ids sûrs, uniques, des process et des étapes lisibles", () => {
    const setup = parseSetup(CONFIG("dev"));
    assert.equal(setup.profile, "dev");
    assert.deepEqual(setup.projects[0].prod?.processes, ["buy-house"]);
    assert.equal(setup.projects[1].prod, undefined);
    const broken = (change: (c: any) => void) => {
      const c = structuredClone(CONFIG("dev")) as any;
      change(c);
      return () => parseSetup(c);
    };
    assert.throws(broken((c) => delete c.profile), /profile/);
    assert.throws(broken((c) => (c.projects[0].id = "buy house")), /id valide/);
    assert.throws(broken((c) => (c.projects[1].id = "buyhouse")), /même id/);
    assert.throws(broken((c) => (c.projects[0].prod.processes = ["buy-house; rm -rf /"])), /processes/);
    assert.throws(broken((c) => (c.projects[0].prod.deploy = "pnpm build")), /deploy/);
    assert.throws(broken((c) => (c.projects[0].dev.dir = "projets/buyhouse")), /chemin absolu/);
    assert.throws(broken((c) => (c.devUser = "root;")), /comptes Unix/);
  });
});

describe("les projets pour l'app", () => {
  it("/health annonce « projects » ; GET /projects réunit les sites en ligne et les copies", async () => {
    assert.ok((await b.call("/health", undefined, null)).data.features.includes("projects"));
    const before = calls().length;
    const { status, data } = await b.call("/projects");
    assert.equal(status, 200);
    assert.equal(data.profile, "lea");
    assert.equal(data.prodError, undefined);
    assert.equal(data.devError, undefined);
    const [buyhouse, notes] = data.projects;
    assert.deepEqual(
      { ...buyhouse, prod: { ...buyhouse.prod, processes: buyhouse.prod.processes.map(({ since, ...p }: any) => ({ ...p, since: typeof since })) } },
      {
        id: "buyhouse",
        name: "Buy House",
        repo: "exemple/buyhouse",
        url: "https://buyhouse.example.com",
        devPort: 4101,
        prod: { processes: [{ project: "buyhouse", name: "buy-house", status: "online", restarts: 3, since: "number", cpu: 1.5, memory: 123_456_789 }], canDeploy: true },
        dev: { branch: "orion/titre", head: "abc1234 Un titre plus clair", ahead: 1, behind: 0, files: [{ path: "src/a.ts", status: "M", added: 3, removed: 1 }, { path: "src/nouveau.ts", status: "?", added: 10, removed: 0 }] },
      },
    );
    assert.equal(notes.prod, null);
    assert.equal(notes.dev.behind, 2);
    assert.deepEqual(data.devProcesses.map((p: any) => [p.name, p.project, p.status]), [["buyhouse-dev", "buyhouse", "online"], ["autre", null, "stopped"]]);
    // Les deux comptes, demandés ensemble.
    assert.deepEqual(calls().slice(before).map((c) => `${c.mode} ${c.action}`).sort(), ["dev etat", "prod etat"]);
  });

  it("l'un qui échoue n'empêche pas l'autre : les sites gardent leurs noms, en état inconnu", async () => {
    fake.set("fail", "prod", "etat", "PM2 ne répond pas.");
    fake.set("crash", "dev", "etat", "");
    try {
      const { status, data } = await b.call("/projects");
      assert.equal(status, 200);
      assert.equal(data.prodError, "PM2 ne répond pas.");
      assert.equal(data.devError, "Le serveur a répondu sans qu'on le comprenne.");
      assert.deepEqual(data.projects[0].prod.processes.map((p: any) => [p.name, p.status]), [["buy-house", "unknown"]]);
      assert.equal(data.projects[0].dev, null);
      assert.deepEqual(data.devProcesses, []);
    } finally {
      fake.set("fail", "prod", "etat", null);
      fake.set("crash", "dev", "etat", null);
    }
  });

  it("les changements de la copie", async () => {
    const { status, data } = await b.call("/projects/buyhouse/diff");
    assert.equal(status, 200);
    assert.equal(data.truncated, false);
    assert.match(data.files[0].patch, /^--- a\/src\/a\.ts/);
    assert.deepEqual([data.files[1].path, data.files[1].binary], ["public/logo.png", true]);
    assert.deepEqual(calls().at(-1), { mode: "dev", action: "diff", args: ["buyhouse"], input: null });
  });

  it("annuler, committer, pousser : le texte libre part en JSON sur l'entrée standard, et chaque action va au journal", async () => {
    assert.deepEqual((await post("/projects/buyhouse/revert", { path: "src/mon fichier.ts" })).data, { ok: true });
    assert.deepEqual(calls().at(-1), { mode: "dev", action: "annuler", args: ["buyhouse"], input: { path: "src/mon fichier.ts" } });

    const message = "Un titre plus clair\n\nLe titre dit enfin ce que fait la page.";
    assert.deepEqual((await post("/projects/buyhouse/commit", { message })).data, { commit: "fed9876", subject: "Un titre plus clair" });
    assert.deepEqual(calls().at(-1), { mode: "dev", action: "committer", args: ["buyhouse"], input: { message } });

    assert.equal((await post("/projects/buyhouse/push")).data.branch, "orion/titre");
    assert.deepEqual(calls().at(-1), { mode: "dev", action: "pousser", args: ["buyhouse"], input: null });

    // Un échec du script : sa phrase, et une ligne « Échec ».
    fake.set("fail", "dev", "pousser", "Le dépôt refuse la branche.");
    const refused = await post("/projects/buyhouse/push");
    fake.set("fail", "dev", "pousser", null);
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error.message, "Le dépôt refuse la branche.");

    let lines: any[] = [];
    await until(async () => (lines = await journal()).length >= 4, 3000);
    assert.deepEqual(lines.map((l) => [l.summary, l.decision, l.agentId]).reverse().slice(0, 4), [
      ["Tu as annulé les changements de « src/mon fichier.ts » (copie de travail de Buy House)", "changed", undefined],
      ["Tu as enregistré un commit (copie de travail de Buy House)", "changed", undefined],
      ["Tu as poussé la branche (copie de travail de Buy House)", "changed", undefined],
      ["Échec : pousser la branche (copie de travail de Buy House)", "failed", undefined],
    ]);
    assert.equal(lines.find((l) => l.summary.includes("commit")).detail.title, "Un titre plus clair");
  });

  it("un projet, un process ou un chemin inconnus sont refusés avant tout appel", async () => {
    const before = calls().length;
    const refused = async (method: string, path: string, body?: unknown) => (await b.request(method, `/orion/v1${path}`, body)).status;
    assert.equal(await refused("GET", "/projects/inconnu/diff"), 404);
    assert.equal(await refused("POST", "/projects/buy-house/commit", { message: "x" }), 404);
    assert.equal(await refused("POST", "/projects/..%2Fbuyhouse/push"), 404);
    // `autre` tourne sous le compte dev, mais n'est pas un process de Buy House (ni `<id>-dev`).
    assert.equal(await refused("POST", "/projects/buyhouse/processes/autre/restart"), 404);
    assert.equal(await refused("POST", "/projects/notes/processes/buy-house/restart"), 404);
    assert.equal(await refused("POST", `/projects/buyhouse/processes/${encodeURIComponent("buy-house;reboot")}/restart`), 404);
    assert.equal(await refused("POST", "/projects/buyhouse/processes/buy-house/reboot"), 404);
    assert.equal(await refused("POST", "/projects/buyhouse/processes/buy-house/logs"), 405);
    assert.equal(await refused("GET", "/projects/buyhouse/commit"), 405);
    for (const path of ["../.ssh/id_rsa", "/etc/passwd", "src//a.ts", "src/\u0000.ts", ""]) assert.equal(await refused("POST", "/projects/buyhouse/revert", { path }), 400, path);
    assert.equal(await refused("POST", "/projects/buyhouse/commit", { message: "   " }), 400);
    assert.equal(await refused("POST", "/projects/notes/deploy"), 409);
    assert.equal(calls().length, before, "rien n'est parti vers le serveur");
  });

  it("les sites en ligne et les process de la copie : démarrer, arrêter, redémarrer, lire leur journal", async () => {
    const restarted = await post("/projects/buyhouse/processes/buy-house/restart");
    assert.equal(restarted.status, 200);
    assert.deepEqual([restarted.data.process.name, restarted.data.process.status, restarted.data.process.restarts], ["buy-house", "online", 4]);
    assert.deepEqual(calls().at(-1), { mode: "prod", action: "redemarrer", args: ["buy-house"], input: null });

    assert.equal((await post("/projects/buyhouse/processes/buyhouse-dev/stop")).data.process.status, "stopped");
    assert.deepEqual(calls().at(-1), { mode: "dev", action: "arreter", args: ["buyhouse-dev"], input: null });

    const logs = await b.call("/projects/buyhouse/processes/buy-house/logs?lines=50");
    assert.deepEqual(logs.data, { out: "GET / 200\nlignes demandées : 50", err: "Avertissement : lent" });
    await b.call("/projects/buyhouse/processes/buy-house/logs?lines=9999");
    assert.deepEqual(calls().at(-1)?.args, ["buy-house", "500"]);
    await b.call("/projects/buyhouse/processes/buy-house/logs?lines=abc");
    assert.deepEqual(calls().at(-1)?.args, ["buy-house", "200"]);

    await until(async () => (await journal()).some((l) => l.summary === "Tu as arrêté buyhouse-dev (copie de travail de Buy House)"), 3000);
    assert.ok((await journal()).some((l) => l.summary === "Tu as redémarré buy-house (Buy House)"));
  });

  it("la mise en ligne répond tout de suite (202), une seule à la fois, et sa fin se lit dans GET /projects", async () => {
    fake.set("slow", "prod", "mettre-en-ligne", "1000");
    try {
      const started = await post("/projects/buyhouse/deploy");
      assert.equal(started.status, 202);
      assert.deepEqual([started.data.deploy.state, started.data.deploy.by], ["running", "user"]);
      const again = await post("/projects/buyhouse/deploy");
      assert.equal(again.status, 409);
      assert.equal(again.data.error.code, "deploy_running");
      assert.equal((await b.call("/projects")).data.projects[0].deploy.state, "running");
      let deploy: any;
      await until(async () => (deploy = (await b.call("/projects")).data.projects[0].deploy).state !== "running", 5000);
      assert.equal(deploy.state, "done");
      assert.deepEqual(deploy.steps.map((s: any) => [s.command, s.code]), [["git pull --ff-only", 0], ["pnpm install --frozen-lockfile", 0], ["pnpm build", 0]]);
      assert.equal(calls().filter((c) => c.action === "mettre-en-ligne").length, 1);
      assert.deepEqual(calls().find((c) => c.action === "mettre-en-ligne")?.args, ["buyhouse"]);
      await until(async () => (await journal()).some((l) => l.summary === "Tu as mis en ligne Buy House"), 3000);
    } finally {
      fake.set("slow", "prod", "mettre-en-ligne", null);
    }
  });
});

describe("le serveur MCP orion-projets", () => {
  const agentId = "dev";
  let conversationId = "";

  before(async () => {
    const now = Date.now();
    conversationId = randomUUID();
    await b.call("/changes", {
      device: "mac-de-test",
      changes: [
        { kind: "agent", id: agentId, data: { name: "Dev", role: "Développeur", instructions: "", color: "blue", engine: { profile: "lea" }, createdAt: now, updatedAt: now }, at: now },
        { kind: "conversation", id: conversationId, data: { kind: "direct", title: "Le titre de Buy House", agentIds: [agentId], sessionId: `s-${conversationId.slice(0, 8)}`, createdAt: now, updatedAt: now }, at: now },
        { kind: "message", id: randomUUID(), parent: conversationId, data: { role: "user", text: "Redémarre le site", createdAt: now - 2000 }, at: now },
        { kind: "message", id: randomUUID(), parent: conversationId, data: { role: "assistant", agentId, text: "", createdAt: now - 1000, status: "running" }, at: now },
      ],
    });
  });

  it("refusé sans la clé ; quatre outils", async () => {
    assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, null)).status, 401);
    assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "autre-chose")).status, 401);
    const { data } = await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    assert.deepEqual(
      data.result.tools.map((t: any) => t.name),
      ["projets_liste", "projet_journal", "projet_site", "projet_mettre_en_ligne"],
    );
    assert.deepEqual(data.result.tools[2].inputSchema.properties.action.enum, ["demarrer", "arreter", "redemarrer"]);
  });

  it("projets_liste et projet_journal lisent sans rien demander", async () => {
    const list = text(await tool("projets_liste"));
    assert.match(list, /^Buy House \(id buyhouse, dépôt exemple\/buyhouse\) · https:\/\/buyhouse\.example\.com$/m);
    assert.match(list, /- En ligne : buy-house en marche depuis 2 h \(3 redémarrages, 1,5 % de processeur, 118 Mo\)\./);
    assert.match(list, /- Ta copie : \/home\/dev\/projets\/buyhouse, port 4101 · branche orion\/titre, abc1234 Un titre plus clair, 1 commit d'avance, 0 de retard · 2 fichiers changés : M src\/a\.ts \(\+3 −1\), \? src\/nouveau\.ts \(\+10 −0\)\./);
    assert.match(list, /- Mise en ligne : git pull --ff-only → pnpm install --frozen-lockfile → pnpm build\./);
    assert.match(list, /^Notes \(id notes, dépôt exemple\/notes\)\n- Rien en ligne sur ce serveur\./m);
    assert.match(list, /Les process de tes copies \(PM2 du compte dev\) : buyhouse-dev en marche/);

    const logs = await tool("projet_journal", { projet: "buyhouse", process: "buy-house", lignes: 20 });
    assert.equal(logs.isError, undefined);
    assert.match(text(logs), /Le journal de buy-house \(site en ligne de Buy House\)[\s\S]*Sortie :\nGET \/ 200\nlignes demandées : 20[\s\S]*Erreurs :\nAvertissement : lent/);
    assert.match(text(await tool("projet_journal", { projet: "buyhouse", process: "buyhouse-dev" })), /ta copie de Buy House[\s\S]*prêt sur 127\.0\.0\.1:4101/);

    const unknown = await tool("projet_journal", { projet: "inconnu", process: "x" });
    assert.equal(unknown.isError, true);
    assert.equal(text(unknown), "Ce projet n'existe pas sur ce serveur. Les projets : buyhouse, notes.");
    assert.equal((await latest("access")).length, 0, "lire ne montre aucune carte");
  });

  it("projet_site attend la carte ; « Autoriser une fois » redémarre le site", async () => {
    const before = calls().length;
    const pending = tool("projet_site", { projet: "buyhouse", process: "buy-house", action: "redemarrer" });
    const card = await pendingAccess();
    assert.deepEqual(
      { kind: card.kind, app: card.app, appName: card.appName, summary: card.summary, agentName: card.agentName, conversationId: card.conversationId, choices: card.choices },
      { kind: "write", app: "projets", appName: "Buy House", summary: "redémarrer buy-house", agentName: "Dev", conversationId, choices: ["once", "deny"] },
    );
    assert.deepEqual(card.actions, [
      {
        tool: "projet_site",
        kind: "write",
        label: "Redémarrer buy-house",
        fields: [
          { label: "Projet", value: "Buy House" },
          { label: "Process", value: "buy-house" },
          { label: "Action", value: "Redémarrer" },
          { label: "Adresse", value: "https://buyhouse.example.com" },
        ],
      },
    ]);
    assert.equal(calls().length, before, "rien avant l'accord");
    // « Toujours » n'est pas proposé : un site en ligne demande à chaque fois.
    assert.equal((await b.call(`/access/${card.id}`, { decision: "always" })).status, 400);
    assert.equal((await b.call(`/access/${card.id}`, { decision: "once" })).status, 200);
    const result = await pending;
    assert.equal(result.isError, undefined);
    assert.match(text(result), /^C'est fait : buy-house redémarré\. Maintenant : buy-house en marche depuis 2 h \(4 redémarrages/);
    assert.deepEqual(calls().at(-1), { mode: "prod", action: "redemarrer", args: ["buy-house"], input: null });
    let line: any;
    await until(async () => (line = (await journal()).find((l) => l.agentId === agentId)) !== undefined, 3000);
    assert.deepEqual([line.agentName, line.summary, line.decision, line.rule, line.conversationId], ["Dev", "a redémarré buy-house (Buy House)", "approved", "card", conversationId]);
  });

  it("projet_mettre_en_ligne : la carte montre les étapes ; un refus ne fait rien, un accord met en ligne", async () => {
    const before = calls().length;
    const refused = tool("projet_mettre_en_ligne", { projet: "buyhouse" });
    const card = await pendingAccess();
    assert.equal(card.summary, "mettre en ligne Buy House");
    assert.deepEqual(card.actions[0].fields, [
      { label: "Projet", value: "Buy House" },
      { label: "Étape 1", value: "git pull --ff-only" },
      { label: "Étape 2", value: "pnpm install --frozen-lockfile" },
      { label: "Étape 3", value: "pnpm build" },
      { label: "Process", value: "buy-house" },
      { label: "Adresse", value: "https://buyhouse.example.com" },
    ]);
    await b.call(`/access/${card.id}`, { decision: "deny" });
    const no = await refused;
    assert.match(text(no), /^Rien n'a été fait : l'utilisateur a refusé de mettre en ligne Buy House\. Ne réessaie pas/);
    assert.equal(calls().length, before);

    const approved = tool("projet_mettre_en_ligne", { projet: "buyhouse" });
    await b.call(`/access/${(await pendingAccess()).id}`, { decision: "once" });
    const yes = await approved;
    assert.equal(yes.isError, undefined);
    assert.match(text(yes), /^Mise en ligne de Buy House réussie \(\d+ s\)\.\n- \[ok\] git pull --ff-only\n- \[ok\] pnpm install --frozen-lockfile\n- \[ok\] pnpm build$/);
    assert.deepEqual(calls().at(-1), { mode: "prod", action: "mettre-en-ligne", args: ["buyhouse"], input: null });

    // Une étape qui échoue : l'agent le lit, avec la fin de sa sortie.
    fake.set("fail", "prod", "mettre-en-ligne", "La construction a échoué.");
    const broken = tool("projet_mettre_en_ligne", { projet: "buyhouse" });
    await b.call(`/access/${(await pendingAccess()).id}`, { decision: "once" });
    const failed = await broken;
    fake.set("fail", "prod", "mettre-en-ligne", null);
    assert.equal(failed.isError, true);
    assert.match(text(failed), /^La mise en ligne de Buy House a échoué : La construction a échoué\.\n- \[échec, code 1\] pnpm build\n\nLa fin de la sortie de « pnpm build » :\nErreur de type dans src\/a\.ts$/);

    let lines: string[][] = [];
    await until(async () => (lines = (await journal()).filter((l) => l.agentId === agentId).map((l) => [l.summary, l.decision])).length >= 4, 3000);
    assert.deepEqual(lines.slice(0, 3), [
      ["n'a pas pu mettre en ligne Buy House", "failed"],
      ["a mis en ligne Buy House", "approved"],
      ["voulait mettre en ligne Buy House", "denied"],
    ]);
  });

  it("sans réponse à temps, rien n'est fait ; un process de la copie ou une action inconnue : pas de carte", async () => {
    const before = calls().length;
    const late = await tool("projet_site", { projet: "buyhouse", process: "buy-house", action: "arreter" });
    assert.match(text(late), /^Rien n'a été fait : l'utilisateur n'a pas répondu à temps pour arrêter buy-house\./);
    assert.equal((await latest("access")).filter((a) => a.state === "expired").length, 1);
    assert.equal(calls().length, before);

    const cards = (await latest("access")).length;
    const copy = await tool("projet_site", { projet: "buyhouse", process: "buyhouse-dev", action: "redemarrer" });
    assert.equal(copy.isError, true);
    assert.match(text(copy), /« buyhouse-dev » n'est pas un site en ligne de Buy House\. Ses process en ligne : buy-house\. Les process de ta copie se gèrent avec PM2/);
    assert.match(text(await tool("projet_site", { projet: "buyhouse", process: "buy-house", action: "supprimer" })), /demarrer, arreter ou redemarrer/);
    assert.match(text(await tool("projet_mettre_en_ligne", { projet: "notes" })), /Notes n'a pas de mise en ligne prévue/);
    assert.equal((await latest("access")).length, cards);
    assert.equal(calls().length, before);
  });
});

describe("les règles de l'agent Dev", () => {
  const DEV_RULES = /Ton terminal est le compte `dev` du serveur : le réseau marche, pas de sudo/;

  it("un run du profil des projets reçoit les règles du développeur ; les autres, celles du bac à sable", async () => {
    const dev = await b.request("POST", "/p/lea/v1/runs", { input: "Change le titre", session_id: "s-dev-1", instructions: "Tu es Dev." }, PROFILE_KEY);
    assert.equal(dev.status, 202);
    const devRun = b.hermes.runs.find((r) => r.session === "s-dev-1")!;
    assert.equal(devRun.guarded, false, "pas les règles de tous");
    assert.ok(devRun.received.startsWith("Règles de la plateforme OrionSpace."));
    assert.match(devRun.received, DEV_RULES);
    assert.match(devRun.received, /  - buyhouse : Buy House, dépôt exemple\/buyhouse, dans \/home\/dev\/projets\/buyhouse, port 4101\n  - notes : Notes/);
    assert.match(devRun.received, /projets_liste[\s\S]*projet_mettre_en_ligne/);
    assert.match(devRun.received, /branche orion\/<sujet-court>/);
    assert.match(devRun.received, /```orion-changes contenant \{"projet":"<id>"\}/);
    assert.match(devRun.received, /N'y ouvre jamais d'adresse file:\/\//);
    assert.doesNotMatch(devRun.received, /bac à sable/);
    assert.match(devRun.received, /\n\nTu es Dev\.$/);

    const main = await b.request("POST", "/v1/runs", { input: "Bonjour", session_id: "s-main-1" });
    assert.equal(main.status, 202);
    const mainRun = b.hermes.runs.find((r) => r.session === "s-main-1")!;
    assert.equal(mainRun.guarded, true);
    assert.ok(mainRun.received.startsWith(GUARD));
    assert.doesNotMatch(mainRun.received, DEV_RULES);
  });

  it("un tour de groupe lancé par le service aussi : le membre du profil des projets reçoit les règles du développeur", async () => {
    const c = group();
    await turn(b, c, userMessage("Quel budget pour un voyage à Lyon ?"));
    await waitMessages(b, c.id, (l) => replies(l).length > 0);
    const lea = b.hermes.runs.filter((r) => r.session === `${c.sessionId}-lea`);
    const marc = b.hermes.runs.filter((r) => r.session === `${c.sessionId}-marc`);
    assert.ok(lea.length > 0 && marc.length > 0);
    assert.ok(lea.every((r) => DEV_RULES.test(r.received) && !r.guarded));
    assert.ok(marc.every((r) => r.guarded && !DEV_RULES.test(r.received)));
  });
});

describe("éteint", () => {
  it("sans configuration, avec une configuration illisible, ou sans les clés : ni fonction, ni routes, ni outils, ni règles", async () => {
    const broken = join(fake.dir, "illisible.json");
    writeFileSync(broken, "{ pas du json");
    const cases: Record<string, string>[] = [{ PROJECTS_CONFIG: join(fake.dir, "absente.json") }, { PROJECTS_CONFIG: broken }, { PROJECTS_RUNNER: "" }];
    for (const env of cases) {
      await b.stop();
      await b.start(env);
      const label = JSON.stringify(env);
      assert.ok(!(await b.call("/health", undefined, null)).data.features.includes("projects"), label);
      assert.equal((await b.call("/projects")).status, 404, label);
      assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401, label);
      const session = `s-off-${randomUUID().slice(0, 8)}`;
      await b.request("POST", "/p/lea/v1/runs", { input: "Bonjour", session_id: session }, PROFILE_KEY);
      assert.equal(b.hermes.runs.find((r) => r.session === session)?.guarded, true, label);
    }
    assert.match(b.logs(), /illisible\.json ne se lit pas/);
    assert.match(b.logs(), /il manque PROJECTS_SSH_KEY_PROD et PROJECTS_SSH_KEY_DEV/);
  });
});
