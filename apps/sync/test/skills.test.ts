/**
 * Les savoir-faire (`src/skills.ts`) : la bibliothèque tenue d'après le tableau de bord de Hermes (ici un faux), les
 * catalogues, l'installation, l'écriture et la suppression, les titres en français, et l'outil skill_read.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { bench, KEY, type Bench } from "./bench.ts";
import { compareVersions, DESCRIPTION_MAX, formal, hermesDescription, translatePrompt, untranslated, type SkillData } from "../src/skills.ts";

const SERVE_TOKEN = "jeton-du-tableau-de-bord";
/** 24 caractères au moins (macAvailable). */
const MCP_TOKEN = "cle-mcp-de-test-assez-longue";
const HOME = "/home/agent/.hermes";
/** Le registre des savoir-faire installés depuis un catalogue. */
const LOCK = `${HOME}/skills/.hub/lock.json`;

type Listed = { name: string; description: string; category: string | null; enabled: boolean; provenance: string };
type Action = { polls: number; exit: number; then?: () => void };

/** L'état du faux tableau de bord. */
let skills: Listed[] = [];
const contents = new Map<string, string>();
const files = new Map<string, string>();
const actions = new Map<string, Action>();
const scans = new Map<string, { policy: string; findings: { severity: string; description: string }[] }>();
/** La version au catalogue d'un savoir-faire, par identifiant (sinon, l'aperçu de toujours). */
const latest = new Map<string, { skill_md: string; files: string[] }>();
const asked: { method: string; path: string; body?: any }[] = [];
let down = false;
let serve: Server;
let b: Bench;

const base = (name: string, description = `Base ${name}.`): Listed => ({ name, description, category: "productivity", enabled: true, provenance: "bundled" });
const learned = (name: string, description = `Appris ${name}.`): Listed => ({ name, description, category: "productivity", enabled: true, provenance: "agent" });

async function json(req: IncomingMessage): Promise<any> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : undefined;
}

before(async () => {
  serve = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const reply = (status: number, data: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    if (req.headers.authorization !== `Bearer ${SERVE_TOKEN}`) return void res.writeHead(401).end();
    const body = req.method === "GET" ? undefined : await json(req);
    asked.push({ method: req.method ?? "", path: url.pathname + url.search, body });
    if (down) return void res.writeHead(500).end();
    const p = url.pathname;
    if (p === "/api/profiles") return reply(200, { profiles: [{ name: "default", path: HOME, is_default: true }] });
    if (p === "/api/skills" && req.method === "GET") return reply(200, skills);
    if (p === "/api/skills" && req.method === "POST") {
      if (skills.some((s) => s.name === body.name)) return reply(400, { detail: "exists" });
      const description = /description: (".*")/.exec(body.content)?.[1];
      // Comme Hermes 0.22.5 : un nouveau savoir-faire a une description de 60 caractères au plus.
      if (description && [...JSON.parse(description)].length > 60) return reply(400, { detail: `Description is ${[...JSON.parse(description)].length} chars` });
      if (body.content.includes("refusé par le faux")) return reply(400, { detail: "refused" });
      contents.set(body.name, body.content);
      skills.push({ name: body.name, description: description ? JSON.parse(description) : "", category: body.category, enabled: true, provenance: "agent" });
      return reply(200, { success: true, name: body.name });
    }
    if (p === "/api/skills/content" && req.method === "GET") {
      const name = url.searchParams.get("name")!;
      if (!contents.has(name)) return reply(404, { detail: "not found" });
      return reply(200, { name, content: contents.get(name), path: `${HOME}/skills/productivity/${name}/SKILL.md` });
    }
    if (p === "/api/skills/content" && req.method === "PUT") {
      contents.set(body.name, body.content);
      const s = skills.find((x) => x.name === body.name)!;
      s.description = JSON.parse(/description: (".*")/.exec(body.content)![1]);
      return reply(200, { success: true });
    }
    if (p === "/api/fs/download") {
      const path = url.searchParams.get("path")!;
      return files.has(path) ? void res.writeHead(200).end(files.get(path)) : reply(404, { detail: "Not found" });
    }
    if (p === "/api/skills/hub/official") {
      return reply(200, {
        skills: [
          { name: "budget-tracker", description: "Track a budget.", source: "official", identifier: "official/finance/budget-tracker", trust_level: "builtin", category: "finance", installed: false },
          { name: "gpu-tuning", description: "Tune GPUs.", source: "official", identifier: "official/mlops/gpu-tuning", trust_level: "builtin", category: "mlops", installed: false },
        ],
      });
    }
    if (p === "/api/skills/hub/search") {
      return reply(200, {
        results: [
          { name: "Invoice", description: "Create invoices.", source: "clawhub", identifier: "invoice", trust_level: "community" },
          { name: "invoice-chase", description: "Indexed by skills.sh from a/b", source: "skills.sh", identifier: "skills-sh/a/b/invoice-chase", trust_level: "community" },
        ],
        installed: { "skills-sh/a/b/invoice-chase": {} },
      });
    }
    if (p === "/api/skills/hub/preview") {
      const id = url.searchParams.get("identifier")!;
      if (id === "absent") return reply(404, { detail: "Skill not found" });
      const version = latest.get(id);
      if (version) return reply(200, { name: id.split("/").pop(), description: "A skill.", source: "official", identifier: id, trust_level: "builtin", ...version });
      return reply(200, { name: id.split("/").pop(), description: "Create invoices.", source: "clawhub", identifier: id, trust_level: "community", skill_md: "---\nname: invoice\n---\n\n# Invoice\n\nStep 1.", files: ["SKILL.md", "scripts/make.py"] });
    }
    if (p === "/api/skills/hub/scan") {
      const id = url.searchParams.get("identifier")!;
      return reply(200, { verdict: "x", ...(scans.get(id) ?? { policy: "allow", findings: [] }) });
    }
    if (p === "/api/skills/hub/install") {
      const id: string = body.identifier;
      const name = `skills-install-${id.replace(/\W+/g, "-")}`;
      actions.set(name, { polls: 0, exit: id.includes("casse") ? 1 : 0, then: () => skills.push({ name: id.split("/").pop()!, description: "Create invoices.", category: null, enabled: true, provenance: "hub" }) });
      return reply(200, { ok: true, pid: 1, name });
    }
    if (p === "/api/skills/hub/update") {
      // Comme `hermes skills update` : tout ce qui a changé au catalogue est réinstallé, et le registre suit.
      actions.set("skills-update", {
        polls: 0,
        exit: 0,
        then: () => {
          const lock = JSON.parse(files.get(LOCK)!);
          for (const [name, entry] of Object.entries<any>(lock.installed)) {
            const version = latest.get(entry.identifier);
            if (!version) continue;
            files.set(`${HOME}/skills/${entry.install_path}/SKILL.md`, version.skill_md);
            lock.installed[name].files = version.files;
          }
          files.set(LOCK, JSON.stringify(lock));
        },
      });
      return reply(200, { ok: true, pid: 1, name: "skills-update" });
    }
    if (p === "/api/skills/hub/uninstall") {
      const name = `skills-uninstall-${body.name}`;
      actions.set(name, { polls: 0, exit: 0, then: () => (skills = skills.filter((s) => s.name !== body.name)) });
      return reply(200, { ok: true, pid: 1, name });
    }
    const action = /^\/api\/actions\/([^/]+)\/status$/.exec(p)?.[1];
    if (action) {
      const a = actions.get(decodeURIComponent(action));
      if (!a) return reply(404, { detail: "Unknown action" });
      // En cours au premier passage, fini au deuxième.
      if (++a.polls < 2) return reply(200, { running: true, exit_code: null, lines: [] });
      if (a.exit === 0) a.then?.();
      a.then = undefined;
      return reply(200, { running: false, exit_code: a.exit, lines: ["fin"] });
    }
    if (p === "/api/learning/node" && req.method === "DELETE") {
      if (body.id === "epingle") return reply(200, { ok: false, message: "pinned" });
      skills = skills.filter((s) => s.name !== body.id);
      return reply(200, { ok: true });
    }
    reply(404, { detail: "Not found" });
  });
  await new Promise<void>((resolve) => serve.listen(0, "127.0.0.1", resolve));
  skills = [base("google-workspace"), base("plan")];
  skills[0].enabled = false;
  b = await bench({
    HERMES_SERVE_URL: `http://127.0.0.1:${(serve.address() as AddressInfo).port}`,
    HERMES_SERVE_TOKEN: SERVE_TOKEN,
    ORION_MCP_TOKEN: MCP_TOKEN,
    SKILLS_TRANSLATE: "false",
    SKILLS_REFRESH_MS: "600000",
  });
});
after(async () => {
  await b.close();
  await new Promise((resolve) => serve.close(resolve));
});
beforeEach(() => {
  asked.length = 0;
  down = false;
  scans.clear();
});

/** Les fiches `skill` que la synchro donne aux appareils, par nom. */
async function library(): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  let since = 0;
  for (;;) {
    const { data } = await b.call<{ changes: { kind: string; id: string; data: any }[]; more: boolean }>(`/changes?since=${since}`);
    for (const c of data.changes) {
      if (c.kind !== "skill") continue;
      if (c.data === null) out.delete(c.id);
      else out.set(c.id, c.data);
    }
    if (!data.more) return out;
    since = (data.changes.at(-1) as any).rev;
  }
}

async function eventually<T>(read: () => Promise<T>, ok: (v: T) => boolean, tries = 50): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const v = await read();
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  return read();
}

describe("la description donnée à Hermes", () => {
  it("une phrase courte reste telle quelle, avec un point", () => {
    assert.equal(hermesDescription("Prend un créneau en ligne."), "Prend un créneau en ligne.");
    assert.equal(hermesDescription("Prend un créneau en ligne"), "Prend un créneau en ligne.");
  });

  it("une longue phrase est coupée à une virgule, sinon à un mot, et finit par un point", () => {
    assert.equal(hermesDescription("Décider si une offre mérite une candidature, l'adapter au poste, l'envoyer avec preuve et la tracer."), "Décider si une offre mérite une candidature.");
    const words = hermesDescription("Retrouver chaque mois toutes les factures de tous les fournisseurs habituels du foyer");
    assert.equal(words, "Retrouver chaque mois toutes les factures de tous.");
    for (const s of ["a".repeat(200), "é".repeat(59), `${"mot ".repeat(40)}`, "Une phrase de soixante caractères tout juste, pile poil ok.", "x"]) {
      const d = hermesDescription(s);
      assert.ok([...d].length <= DESCRIPTION_MAX, `${d} : ${[...d].length}`);
      assert.match(d, /\.$/);
    }
  });
});

describe("la bibliothèque de savoir-faire", () => {
  it("le service l'annonce", async () => {
    const health = (await (await fetch(`${b.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("skills"));
  });

  it("une fiche par savoir-faire de Hermes, sauf ceux qui y sont coupés ; ceux du départ ne sont pas « nouveaux »", async () => {
    const lib = await eventually(library, (l) => l.has("plan"));
    assert.deepEqual([...lib.keys()], ["plan"]);
    assert.deepEqual(lib.get("plan"), { name: "plan", title: "Plan", summary: "Base plan.", description: "Base plan.", category: "productivity", origin: "base", french: false, addedAt: 0 });
  });

  it("relire sans changement n'écrit rien ; un savoir-faire appris ailleurs arrive, un disparu s'en va", async () => {
    await eventually(library, (l) => l.has("plan"));
    const { data: before } = await b.call<{ latest: number }>("/changes?since=0");
    // La relecture demandée par l'app : rien n'a changé chez Hermes.
    assert.equal((await b.request("POST", "/orion/v1/skills/refresh")).data.count, 1);
    assert.equal((await b.call<{ latest: number }>("/changes?since=0")).data.latest, before.latest);
    skills.push(learned("suivre-un-colis"));
    // L'app ne fait relire qu'une fois toutes les 30 s : écrire un savoir-faire relit aussi la bibliothèque.
    const created = await b.request("POST", "/orion/v1/skills", { title: "Écrire une lettre", summary: "Écrit une lettre polie.", method: "1. Saluer." });
    assert.equal(created.status, 201);
    const lib = await library();
    assert.equal(lib.get("suivre-un-colis").origin, "learned");
    assert.ok(lib.get("suivre-un-colis").addedAt > 0, "arrivé après coup : nouveau");
    skills = skills.filter((s) => s.name !== "suivre-un-colis");
    await b.request("DELETE", "/orion/v1/skills/ecrire-une-lettre");
    const after = await library();
    assert.ok(!after.has("suivre-un-colis") && !after.has("ecrire-une-lettre"));
  });

  it("écrire un savoir-faire : un nom tiré du titre, la méthode chez Hermes, le titre en français sur la fiche", async () => {
    const res = await b.request<{ skill: any }>("POST", "/orion/v1/skills", { title: "Prendre rendez-vous à la préfecture.", summary: "Prend un créneau en ligne.", method: "1. Ouvrir le site à 8 h." });
    assert.equal(res.status, 201);
    assert.equal(res.data.skill.name, "prendre-rendez-vous-a-la-prefecture");
    assert.equal(res.data.skill.title, "Prendre rendez-vous à la préfecture");
    assert.equal(res.data.skill.french, true);
    assert.equal(res.data.skill.origin, "learned");
    const sent = asked.find((a) => a.method === "POST" && a.path === "/api/skills")!.body;
    assert.equal(sent.category, "orion");
    assert.match(sent.content, /^---\nname: prendre-rendez-vous-a-la-prefecture\ndescription: "Prend un créneau en ligne."\n---\n\n# Prendre rendez-vous à la préfecture\n\n1\. Ouvrir le site à 8 h\.\n$/);
    // Un deuxième du même titre prend un autre nom.
    const again = await b.request<{ skill: any }>("POST", "/orion/v1/skills", { title: "Prendre rendez-vous à la préfecture", summary: "Encore.", method: "2." });
    assert.equal(again.data.skill.name, "prendre-rendez-vous-a-la-prefecture-2");
    assert.equal((await b.request("POST", "/orion/v1/skills", { title: "Sans méthode", summary: "x" })).status, 400);
    assert.equal((await library()).get("prendre-rendez-vous-a-la-prefecture").title, "Prendre rendez-vous à la préfecture");
  });

  it("une longue phrase : Hermes en garde 60 caractères, Orion la phrase entière", async () => {
    const summary = "Décider si une offre mérite une candidature, l'adapter au poste, l'envoyer avec preuve et la tracer.";
    const res = await b.request<{ skill: any }>("POST", "/orion/v1/skills", { title: "Postuler avec méthode", summary, method: "1. Lire l'offre." });
    assert.equal(res.status, 201);
    assert.equal(res.data.skill.summary, summary);
    assert.equal(res.data.skill.title, "Postuler avec méthode");
    const content = contents.get("postuler-avec-methode")!;
    assert.match(content, /\ndescription: "Décider si une offre mérite une candidature\."\n/);
    assert.ok(content.includes(`# Postuler avec méthode\n\n${summary}\n\n1. Lire l'offre.`), "la phrase entière ouvre la méthode");
    assert.equal((await library()).get("postuler-avec-methode").summary, summary);
  });

  it("un savoir-faire que Hermes refuse : un refus clair, pas « ne répond pas »", async () => {
    const res = await b.request<{ error: { message: string; code: string } }>("POST", "/orion/v1/skills", { title: "Refusé", summary: "Court.", method: "refusé par le faux" });
    assert.equal(res.status, 422);
    assert.equal(res.data.error.code, "refused");
    assert.match(res.data.error.message, /Your server refused this skill as written\. Ask Orion to rephrase it, shorter\./);
  });

  it("voir et modifier la méthode d'un savoir-faire écrit pour l'utilisateur ; pas celle d'un savoir-faire de base", async () => {
    await b.request("POST", "/orion/v1/skills", { title: "Trier les mails", summary: "Range la boîte.", method: "1. Lire." });
    assert.deepEqual((await b.request("GET", "/orion/v1/skills/trier-les-mails")).data, { method: "# Trier les mails\n\n1. Lire." });
    const changed = await b.request<{ skill: any }>("PATCH", "/orion/v1/skills/trier-les-mails", { method: "1. Lire.\n2. Archiver." });
    assert.equal(changed.status, 200);
    assert.equal(changed.data.skill.title, "Trier les mails");
    assert.match(contents.get("trier-les-mails")!, /2\. Archiver\./);
    // Le titre seul : sur la fiche, sans toucher à Hermes.
    const renamed = await b.request<{ skill: any }>("PATCH", "/orion/v1/skills/plan", { title: "Faire un plan" });
    assert.equal(renamed.data.skill.title, "Faire un plan");
    assert.equal((await b.request("PATCH", "/orion/v1/skills/plan", { method: "autre" })).status, 409);
    assert.equal((await b.request("GET", "/orion/v1/skills/inconnu")).status, 404);
  });

  it("un savoir-faire de base ne se supprime pas ; un épinglé non plus", async () => {
    assert.equal((await b.request("DELETE", "/orion/v1/skills/plan")).status, 409);
    skills.push(learned("epingle"));
    await b.request("POST", "/orion/v1/skills", { title: "Relire", summary: "x.", method: "y" });
    assert.equal((await b.request("DELETE", "/orion/v1/skills/epingle")).status, 409);
  });
});

describe("les catalogues", () => {
  it("sans recherche : tout le catalogue officiel, avec sa catégorie", async () => {
    const { data } = await b.request<{ skills: any[] }>("GET", "/orion/v1/skills/hub");
    assert.deepEqual(data.skills, [
      { id: "official/finance/budget-tracker", name: "budget-tracker", summary: "Track a budget.", source: "official", official: true, installed: false, category: "finance" },
      { id: "official/mlops/gpu-tuning", name: "gpu-tuning", summary: "Tune GPUs.", source: "official", official: true, installed: false, category: "mlops" },
    ]);
  });

  it("une recherche : tous les catalogues, ce qui est déjà là marqué, sans les fausses descriptions de skills.sh", async () => {
    const { data } = await b.request<{ skills: any[] }>("GET", "/orion/v1/skills/hub?q=facture");
    assert.deepEqual(
      data.skills.map((s) => [s.id, s.summary, s.official, s.installed]),
      [
        ["invoice", "Create invoices.", false, false],
        ["skills-sh/a/b/invoice-chase", "", false, true],
      ],
    );
    assert.ok(asked.some((a) => a.path === "/api/skills/hub/search?q=facture&limit=20"));
  });

  it("l'aperçu : la méthode sans en-tête, les programmes, la vérification", async () => {
    scans.set("invoice", { policy: "ask", findings: [{ severity: "high", description: "Runs a shell command." }, { severity: "low", description: "Minor." }] });
    const { data } = await b.request<any>("GET", "/orion/v1/skills/hub/preview?id=invoice");
    assert.equal(data.method, "# Invoice\n\nStep 1.");
    assert.equal(data.hasCode, true);
    assert.equal(data.check, "warn");
    assert.deepEqual(data.warnings, ["Runs a shell command."]);
    assert.equal((await b.request("GET", "/orion/v1/skills/hub/preview?id=absent")).status, 404);
  });

  it("installer : attendu jusqu'au bout, la fiche renvoyée ; refusé si la vérification le bloque ; un échec le dit", async () => {
    const res = await b.request<{ skill: any }>("POST", "/orion/v1/skills/install", { id: "invoice" });
    assert.equal(res.status, 201);
    assert.equal(res.data.skill.name, "invoice");
    assert.equal(res.data.skill.origin, "added");
    assert.ok((await library()).has("invoice"));

    scans.set("dangereux", { policy: "block", findings: [] });
    const blocked = await b.request<any>("POST", "/orion/v1/skills/install", { id: "dangereux" });
    assert.equal(blocked.status, 409);
    assert.ok(!asked.some((a) => a.path === "/api/skills/hub/install" && a.body.identifier === "dangereux"));

    const broken = await b.request<any>("POST", "/orion/v1/skills/install", { id: "casse" });
    assert.equal(broken.status, 502);
    assert.equal(broken.data.error.message, "The installation didn't go through.");

    // Supprimer un savoir-faire ajouté : il est désinstallé.
    assert.equal((await b.request("DELETE", "/orion/v1/skills/invoice")).status, 204);
    assert.ok(!(await library()).has("invoice"));
  });

  it("le tableau de bord en panne : une erreur que l'app peut dire", async () => {
    down = true;
    const res = await b.request<any>("GET", "/orion/v1/skills/hub?q=train");
    assert.equal(res.status, 502);
    assert.match(res.data.error.message, /The skills library isn't responding\. Try again in a moment\./);
  });

  it("une clé d'appareil est demandée", async () => {
    assert.equal((await b.request("GET", "/orion/v1/skills/hub", undefined, null)).status, 401);
    assert.equal((await b.request("GET", "/orion/v1/skills/hub", undefined, KEY)).status, 200);
  });
});

describe("l'outil skill_read (serveur MCP orion-skills)", () => {
  async function mcp(body: unknown, token: string | null = MCP_TOKEN) {
    const res = await fetch(b.url.replace("/orion/v1", "/mcp/skills"), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  }
  const read = async (args: Record<string, unknown>) => (await mcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "skill_read", arguments: args } })).data.result;

  it("se présente et donne un seul outil ; refuse sans la clé de Hermes", async () => {
    const init = await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    assert.equal(init.data.result.serverInfo.name, "orion-skills");
    assert.deepEqual((await mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" })).data.result.tools.map((t: any) => t.name), ["skill_read"]);
    assert.equal((await mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, null)).status, 401);
  });

  it("la méthode d'un savoir-faire de la bibliothèque, et ses autres fichiers, pas plus loin", async () => {
    await b.request("POST", "/orion/v1/skills", { title: "Réserver un train", summary: "Trouve un billet.", method: "Voir references/gares.md." });
    files.set(`${HOME}/skills/productivity/reserver-un-train/references/gares.md`, "Lyon Part-Dieu");
    const method = await read({ name: "reserver-un-train" });
    assert.match(method.content[0].text, /^---\nname: reserver-un-train/);
    assert.equal((await read({ name: "[reserver-un-train]", file: "references/gares.md" })).content[0].text, "Lyon Part-Dieu");
    const escape = await read({ name: "reserver-un-train", file: "../../../.env" });
    assert.equal(escape.isError, true);
    assert.ok(!asked.some((a) => a.path.includes(".env")));
    // Coupé chez Hermes, ou inconnu : pas dans la bibliothèque.
    contents.set("google-workspace", "secret");
    assert.equal((await read({ name: "google-workspace" })).isError, true);
  });

  it("les leçons du carnet d'erreurs rangées avec un savoir-faire suivent sa méthode, pour tous les agents", async () => {
    const r = await b.request<{ lesson: any }>("POST", "/orion/v1/lessons", {
      agentId: "lea",
      mistake: "J'ai pris un billet plein tarif.",
      why: "Tu as une carte Avantage.",
      rule: "Je demande toujours la carte de réduction avant de payer.",
      skill: "[reserver-un-train]",
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.lesson.skill, "reserver-un-train");
    const text = (await read({ name: "reserver-un-train" })).content[0].text as string;
    assert.match(text, /\n## Lessons learned while using it\n[^\n]+\n- Je demande toujours la carte de réduction avant de payer\. \(mistake: J'ai pris un billet plein tarif\. Tu as une carte Avantage\.\)$/);
    assert.doesNotMatch((await read({ name: "reserver-un-train", file: "references/gares.md" })).content[0].text, /Leçons/);
  });
});

describe("les titres en français", () => {
  let t: Bench;
  before(async () => {
    skills = [base("suivre-un-colis", "Track a parcel."), base("reste-muet", "Never translated.")];
    t = await bench({ HERMES_SERVE_URL: `http://127.0.0.1:${(serve.address() as AddressInfo).port}`, HERMES_SERVE_TOKEN: SERVE_TOKEN, HERMES_API_KEY: KEY, SKILLS_REFRESH_MS: "600000" });
  });
  after(() => t.close());

  it("une courte tâche du modèle les écrit, sans outil ; ce qu'elle ne rend pas garde le titre d'avant", async () => {
    const read = async () => {
      const { data } = await t.call<{ changes: { kind: string; id: string; data: any }[] }>("/changes?since=0");
      return new Map(data.changes.filter((c) => c.kind === "skill" && c.data).map((c) => [c.id, c.data]));
    };
    // La relecture au démarrage (2 s), puis la tâche, suivie toutes les 2 s.
    const lib = await eventually(read, (l) => l.get("suivre-un-colis")?.french === true, 150);
    assert.deepEqual(lib.get("suivre-un-colis"), { name: "suivre-un-colis", title: "Title of suivre-un-colis", summary: "Used for suivre-un-colis.", description: "Track a parcel.", category: "productivity", origin: "base", french: true, addedAt: 0 });
    assert.equal(lib.get("reste-muet").title, "Reste muet");
    assert.equal(lib.get("reste-muet").french, false);
    const run = t.hermes.runs.find((r) => r.instructions.startsWith("You write titles for cards"))!;
    assert.match(run.input, /^- suivre-un-colis: Track a parcel\.$/m);
    assert.equal(t.hermes.runs.filter((r) => r.instructions.startsWith("You write titles")).length, 1, "une seule fois par description");
  });
});

describe("le tutoiement des titres", () => {
  const skill = (title: string, summary: string, origin: SkillData["origin"] = "base", french = true): SkillData => ({ name: "x", title, summary, description: "d", category: null, origin, french, addedAt: 0 });

  it("la consigne demande de tutoyer", () => {
    assert.match(translatePrompt([skill("A", "B.")]), /Address the person directly with “you”/);
  });

  it("un titre traduit qui vouvoie est réécrit ; pas un savoir-faire écrit pour l'utilisateur", () => {
    assert.equal(formal({ title: "Ranger vos factures", summary: "Range." }), true);
    assert.equal(formal({ title: "Ranger tes factures", summary: "Vousoyer n'est pas un mot." }), false);
    assert.equal(untranslated(skill("Gérer votre budget", "Suit les dépenses.")), true);
    assert.equal(untranslated(skill("Gérer ton budget", "Suit les dépenses.")), false);
    assert.equal(untranslated(skill("Écrire à vos clients", "Mes mots.", "learned")), false);
    assert.equal(untranslated(skill("Plan", "Base.", "base", false)), true);
  });
});

describe("comparer un savoir-faire à son catalogue", () => {
  it("une autre méthode ou d'autres fichiers : une mise à jour ; la même méthode seule : à jour ; d'autres fichiers égaux : pas sûr", () => {
    assert.equal(compareVersions({ method: "v1", files: ["SKILL.md"] }, { method: "v2", files: ["SKILL.md"] }), "update");
    assert.equal(compareVersions({ method: "﻿v1\r\n", files: ["SKILL.md"] }, { method: "v1\n", files: ["SKILL.md"] }), "same");
    assert.equal(compareVersions({ method: "v1", files: ["SKILL.md"] }, { method: "v1", files: ["SKILL.md", "scripts/run.sh"] }), "update");
    assert.equal(compareVersions({ method: "v1", files: ["scripts\\run.sh", "SKILL.md"] }, { method: "v1", files: ["SKILL.md", "scripts/run.sh"] }), "unsure");
  });
});

describe("les mises à jour des catalogues", () => {
  let u: Bench;
  const installed = (name: string, identifier: string, path: string, method: string, list = ["SKILL.md"]) => {
    files.set(`${HOME}/skills/${path}/SKILL.md`, method);
    return [name, { source: "official", identifier, install_path: path, files: list, content_hash: "sha256:x" }] as const;
  };
  const hub = (name: string): Listed => ({ name, description: `Hub ${name}.`, category: null, enabled: true, provenance: "hub" });
  const read = async () => {
    const { data } = await u.call<{ changes: { kind: string; id: string; data: any }[] }>("/changes?since=0");
    const out = new Map<string, any>();
    for (const c of data.changes) if (c.kind === "skill") (c.data ? out.set(c.id, c.data) : out.delete(c.id));
    return out;
  };

  before(async () => {
    skills = [base("plan"), hub("facture-pro"), hub("meteo"), hub("outil")];
    files.set(
      LOCK,
      JSON.stringify({
        version: 1,
        installed: Object.fromEntries([
          installed("facture-pro", "official/finance/facture-pro", "finance/facture-pro", "---\nname: facture-pro\n---\n\nv1"),
          installed("meteo", "skills-sh/x/meteo", "meteo", "Même méthode."),
          installed("outil", "official/dev/outil", "dev/outil", "Outil.", ["SKILL.md", "scripts/run.sh"]),
          // Un chemin qui sortirait du dossier des savoir-faire n'est jamais lu.
          ["evade", { identifier: "official/x/evade", install_path: "../../etc", files: ["SKILL.md"] }],
        ]),
      }),
    );
    latest.set("official/finance/facture-pro", { skill_md: "---\nname: facture-pro\n---\n\nv2", files: ["SKILL.md"] });
    latest.set("skills-sh/x/meteo", { skill_md: "Même méthode.\n", files: ["SKILL.md"] });
    latest.set("official/dev/outil", { skill_md: "Outil.", files: ["SKILL.md", "scripts/run.sh"] });
    u = await bench({ HERMES_SERVE_URL: `http://127.0.0.1:${(serve.address() as AddressInfo).port}`, HERMES_SERVE_TOKEN: SERVE_TOKEN, SKILLS_TRANSLATE: "false", SKILLS_REFRESH_MS: "600000" });
  });
  after(async () => {
    await u.close();
    latest.clear();
    files.delete(LOCK);
  });

  it("le service l'annonce, et marque au démarrage ce qui a une autre version au catalogue", async () => {
    const health = (await (await fetch(`${u.url}/health`)).json()) as { features: string[] };
    assert.ok(health.features.includes("skills-update"));
    const lib = await eventually(read, (l) => l.get("facture-pro")?.update === true, 150);
    assert.equal(lib.get("facture-pro").origin, "added");
    assert.equal(lib.get("meteo").update, undefined, "même méthode : à jour");
    assert.equal(lib.get("outil").update, undefined, "pas sûr : pas de repère");
    assert.ok(!asked.some((a) => a.path.includes("etc")), "le chemin qui sort n'est pas lu");
  });

  it("la liste des mises à jour, avec la vérification de chaque nouvelle version", async () => {
    const { data } = await u.request<{ updates: any[] }>("GET", "/orion/v1/skills/hub/updates");
    assert.deepEqual(data.updates, [{ name: "facture-pro", title: "Facture pro", hasCode: false, check: "ok", warnings: [] }]);
  });

  it("une nouvelle version que la vérification refuse arrête tout, même celle d'un savoir-faire qu'on ne sait pas comparer", async () => {
    scans.set("official/dev/outil", { policy: "block", findings: [] });
    const res = await u.request<any>("POST", "/orion/v1/skills/hub/update", { accept: true });
    assert.equal(res.status, 409);
    assert.equal(res.data.error.code, "unsafe");
    assert.match(res.data.error.message, /The new version of “Outil” isn't safe: nothing was updated\. Delete this skill to update the others\./);
    assert.ok(!asked.some((a) => a.path === "/api/skills/hub/update"));
  });

  it("une nouvelle version avec des programmes demande l'accord, puis tout est mis à jour et la marque s'en va", async () => {
    latest.set("official/finance/facture-pro", { skill_md: "---\nname: facture-pro\n---\n\nv2", files: ["SKILL.md", "scripts/make.py"] });
    const refused = await u.request<any>("POST", "/orion/v1/skills/hub/update", { accept: false });
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error.code, "needs_approval");
    assert.ok(!asked.some((a) => a.path === "/api/skills/hub/update"));

    const res = await u.request<{ updated: string[]; left: string[] }>("POST", "/orion/v1/skills/hub/update", { accept: true });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, { updated: ["facture-pro"], left: [] });
    assert.ok(asked.some((a) => a.method === "POST" && a.path === "/api/skills/hub/update"));
    assert.equal((await read()).get("facture-pro").update, undefined);

    const again = await u.request<any>("POST", "/orion/v1/skills/hub/update", { accept: true });
    assert.equal(again.status, 409);
    assert.equal(again.data.error.code, "up_to_date");
  });
});
