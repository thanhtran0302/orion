/**
 * Les savoir-faire (les « skills » de Hermes) : la bibliothèque du serveur, où l'utilisateur cherche, installe, crée et
 * supprime des méthodes, puis les donne aux agents de son choix (`Agent.skills`, dans l'app).
 *
 * - Hermes garde les savoir-faire (`~/.hermes/skills`) et sait les chercher dans les catalogues (Nous, skills.sh,
 *   ClawHub…), les vérifier et les installer : le service passe par son tableau de bord (`hermes serve`, hermes/dashboard.ts).
 * - Hermes ne les range que par profil, pas par agent : c'est Orion qui fait le tri. Chaque savoir-faire de la
 *   bibliothèque devient une fiche `skill` (écrite par le service seul, comme les documents) ; l'app met ceux d'un agent
 *   dans sa consigne (titre et phrase), et l'agent lit la méthode complète avec l'outil `skill_read` du serveur MCP
 *   orion-skills (`POST /mcp/skills`, plus bas).
 * - Les outils de savoir-faire de Hermes restent coupés pour l'API (deploy/verrou.sh) : l'agent lit, il n'écrit pas.
 *   Un savoir-faire se crée par l'app (ou par une carte qu'un agent propose et que l'utilisateur accepte).
 * - Un savoir-faire coupé dans Hermes (`skills.disabled`) n'est pas dans la bibliothèque.
 * - Les titres sont en français : une courte tâche du modèle les écrit pour les savoir-faire qui n'en ont pas encore
 *   (`translate`), une fois par description.
 * - Les mises à jour des catalogues : toutes les 6 heures, le service compare chaque savoir-faire ajouté à la version de
 *   son catalogue, et marque sa fiche (`update`) ; « Mettre à jour » vérifie les nouvelles versions, puis les installe
 *   toutes (`applyUpdates`).
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { posix } from "node:path";
import { keyFor } from "./auth.ts";
import { force, record, recordsOf, type Change } from "./db.ts";
import { HttpError } from "./errors.ts";
import { Hermes, HERMES_URL } from "./hermes/api.ts";
import {
  actionStatus,
  addSkill,
  archiveSkill,
  dashboardAvailable,
  DashboardError,
  hubInstall,
  hubInstalled,
  hubOfficial,
  hubPreview,
  hubScan,
  hubSearch,
  hubUninstall,
  hubUpdate,
  listSkills,
  readText,
  skillContent,
  writeSkillContent,
  type HubInstalled,
  type HubMeta,
  type SkillScan,
} from "./hermes/dashboard.ts";
import { skillLessons } from "./lessons.ts";
import { serveMcp, toolText, type McpServer, type ToolResult } from "./mcp.ts";

/** L'« appareil » sous lequel le service écrit les fiches. */
const DEVICE = "orion-sync";
/** La bibliothèque est relue toutes les 10 minutes (un savoir-faire appris sur Discord, une désinstallation à la main). */
const REFRESH_MS = Number(process.env.SKILLS_REFRESH_MS ?? 10 * 60_000);
/** Une installation ou une désinstallation a 3 minutes pour finir. */
const ACTION_WAIT_MS = Number(process.env.SKILLS_ACTION_WAIT_MS ?? 3 * 60_000);
/** La mise à jour de tous les savoir-faire des catalogues, 5 minutes. */
const UPDATE_WAIT_MS = Number(process.env.SKILLS_UPDATE_WAIT_MS ?? 5 * 60_000);
/** Les mises à jour se cherchent toutes les 6 heures : chaque savoir-faire ajouté est relu à son catalogue. */
const UPDATES_EVERY_MS = Number(process.env.SKILLS_UPDATES_MS ?? 6 * 3600_000);
/** Au plus autant de savoir-faire comparés à chaque recherche. */
const UPDATES_MAX = 60;
const ACTION_POLL_MS = 1000;
/** La tâche qui écrit les titres en français : au plus 25 savoir-faire à la fois, 2 minutes. */
const TRANSLATE_BATCH = 25;
const TRANSLATE_WAIT_MS = 2 * 60_000;
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);
/** Ce que l'agent lit d'un coup. */
const READ_CHARS = 60_000;
const MAX_TITLE = 80;
const MAX_SUMMARY = 200;
const MAX_METHOD = 20_000;

/** D'où vient un savoir-faire : fourni avec Hermes, ajouté depuis un catalogue, ou écrit pour l'utilisateur (par lui ou un agent). */
export type SkillOrigin = "base" | "added" | "learned";

/** La fiche `skill` (son id : le nom du savoir-faire chez Hermes). */
export type SkillData = {
  name: string;
  /** En français, court (« Réserver un train »). */
  title: string;
  /** À quoi il sert, en une phrase. */
  summary: string;
  /** La description de Hermes, telle quelle : quand elle change, le titre et la phrase sont réécrits. */
  description: string;
  category: string | null;
  origin: SkillOrigin;
  /** Le titre et la phrase sont en français (écrits par l'utilisateur, ou traduits). */
  french: boolean;
  /** Quand il est arrivé dans la bibliothèque (0 : il y était déjà quand Orion l'a vue la première fois). */
  addedAt: number;
  /** Ajouté depuis un catalogue, qui en a une autre version : « Mise à jour disponible ». Absent sinon. */
  update?: true;
};

/** Une mise à jour à installer : la vérification de la nouvelle version, comme l'aperçu avant d'installer. */
export type SkillUpdate = { name: string; title: string; hasCode: boolean; check: SkillPreview["check"]; warnings: string[] };

/**
 * Un savoir-faire d'un catalogue. `id` : son identifiant chez Hermes (official/…, skills-sh/…). `category` : celle du
 * catalogue officiel (finance, productivity…), absente pour une recherche.
 */
export type HubSkill = { id: string; name: string; summary: string; source: string; official: boolean; installed: boolean; category: string | null };

/** L'aperçu d'un savoir-faire d'un catalogue, avant de l'installer. */
export type SkillPreview = HubSkill & {
  /** La méthode, sans son en-tête. */
  method: string;
  files: string[];
  /** Il contient des programmes que l'agent lancerait. */
  hasCode: boolean;
  /** La vérification de Hermes : rien à signaler, à lire avant, ou refusé (`unknown` : pas de vérification). */
  check: "ok" | "warn" | "block" | "unknown";
  warnings: string[];
};

type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps;

/** Le service tient la bibliothèque : il a le tableau de bord de Hermes (sauf HERMES_SKILLS=false). */
export function skillsAvailable(): boolean {
  return dashboardAvailable() && process.env.HERMES_SKILLS !== "false";
}

/** Le service cherche les mises à jour des catalogues et sait les installer (sauf SKILLS_UPDATES=false). */
export function skillUpdatesAvailable(): boolean {
  return skillsAvailable() && process.env.SKILLS_UPDATES !== "false";
}

export function startSkills(next: Deps): void {
  deps = next;
  if (!skillsAvailable()) return;
  let checked = 0;
  const tick = () => {
    void refresh()
      .then(() => translate())
      .then(async () => {
        if (!skillUpdatesAvailable() || Date.now() - checked < UPDATES_EVERY_MS) return;
        checked = Date.now();
        await checkUpdates();
      })
      .catch((e: unknown) => console.error("Skills:", e instanceof DashboardError ? `${e.message} ${e.detail}` : e))
      .finally(() => setTimeout(tick, REFRESH_MS).unref());
  };
  setTimeout(tick, 2000).unref();
}

// ---------------------------------------------------------------- La bibliothèque (les fiches `skill`)

const originOf = (provenance: unknown): SkillOrigin => (provenance === "hub" ? "added" : provenance === "agent" ? "learned" : "base");

/** « amazon-fr-shopping » → « Amazon fr shopping » : le titre tant qu'il n'y en a pas de français. */
export function humanize(name: string): string {
  const words = name.split("/").pop()!.replace(/[-_]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

async function write(changes: Change[]): Promise<void> {
  if (!changes.length) return;
  const rev = await deps.serialize(() => force(DEVICE, changes));
  deps.broadcast(rev);
}

const FIELDS = ["name", "title", "summary", "description", "category", "origin", "french", "addedAt", "update"] as const;

/** Champ par champ : Postgres ne garde pas l'ordre des clés, une comparaison du JSON réécrirait tout à chaque relecture. */
const sameSkill = (a: SkillData | undefined, b: SkillData): boolean => Boolean(a) && FIELDS.every((f) => a![f] === b[f]);

async function library(): Promise<Map<string, SkillData>> {
  return new Map((await recordsOf("skill")).map((r) => [r.id, r.data as unknown as SkillData]));
}

/** Relit les savoir-faire de Hermes et met les fiches à jour. Renvoie la bibliothèque. */
export async function refresh(): Promise<SkillData[]> {
  const listed = await listSkills();
  if (!Array.isArray(listed)) throw new Error("The Hermes dashboard returned an unreadable list of skills.");
  const known = await library();
  const first = known.size === 0;
  const now = Date.now();
  const changes: Change[] = [];
  const out: SkillData[] = [];
  for (const s of listed) {
    if (typeof s?.name !== "string" || !s.name || s.enabled === false) continue;
    const before = known.get(s.name);
    known.delete(s.name);
    const description = typeof s.description === "string" ? s.description.trim() : "";
    const same = before?.description === description;
    const data: SkillData = {
      name: s.name,
      title: same && before ? before.title : humanize(s.name),
      summary: same && before ? before.summary : description,
      description,
      category: typeof s.category === "string" ? s.category : null,
      origin: originOf(s.provenance),
      french: same && before ? before.french : false,
      addedAt: before?.addedAt ?? (first ? 0 : now),
      // La marque d'une mise à jour reste jusqu'à la prochaine comparaison (`checkUpdates`).
      ...(before?.update && originOf(s.provenance) === "added" ? { update: true as const } : {}),
    };
    out.push(data);
    if (!sameSkill(before, data)) changes.push({ kind: "skill", id: data.name, data: data as unknown as Record<string, unknown>, at: now });
  }
  // Ce qui n'est plus chez Hermes (désinstallé, coupé, archivé) quitte la bibliothèque.
  for (const name of known.keys()) changes.push({ kind: "skill", id: name, data: null, at: now });
  await write(changes);
  return out;
}

let lastAsked = 0;

/** L'app ouvre la bibliothèque : relue, au plus toutes les 30 secondes. */
export async function refreshSkills(): Promise<number> {
  if (Date.now() - lastAsked < 30_000) return (await library()).size;
  lastAsked = Date.now();
  const list = await guard(() => refresh());
  void translate().catch((e: unknown) => console.error("Skills, titles:", e));
  return list.length;
}

// ---------------------------------------------------------------- Les titres en français

/** Les descriptions déjà essayées : une traduction qui échoue ne repart pas en boucle. */
const tried = new Set<string>();
let translating = false;

const INSTRUCTIONS =
  "You write titles for cards in plain English. You don't use any tool and you don't answer anything else: " +
  "you only return the requested JSON object, on one line, with no text around it.";

export function translatePrompt(batch: SkillData[]): string {
  return [
    "Here are an assistant's skills (technical name: description).",
    "For each one, write in plain English, for someone who isn't technical:",
    "- title: a short title, 2 to 5 words, that starts with a verb or a noun, without a period (“Book a train”, “Track a package”);",
    "- summary: a sentence of 15 words at most that says what it's for, ending with a period.",
    "Address the person directly with “you” and “your” (“Sort your invoices by month.”).",
    "No software names, commands or jargon, except the name of a well-known service (Gmail, Amazon, Notion).",
    "",
    ...batch.map((s) => `- ${s.name}: ${s.description || "(no description)"}`),
    "",
    'Answer only: {"technical-name": {"title": "…", "summary": "…"}, …}',
  ].join("\n");
}

export function parseTranslations(output: unknown, names: Set<string>): Map<string, { title: string; summary: string }> {
  const out = new Map<string, { title: string; summary: string }>();
  const text = typeof output === "string" ? output : JSON.stringify(output ?? "");
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) return out;
  try {
    const data = JSON.parse(match[0]) as Record<string, { title?: unknown; summary?: unknown }>;
    for (const [name, value] of Object.entries(data)) {
      const title = typeof value?.title === "string" ? value.title.trim().replace(/\.$/, "").slice(0, MAX_TITLE) : "";
      const summary = typeof value?.summary === "string" ? value.summary.trim().slice(0, MAX_SUMMARY) : "";
      if (names.has(name) && title && summary) out.set(name, { title, summary });
    }
  } catch {
    /* rien de lisible */
  }
  return out;
}

/** Un titre ou une phrase qui vouvoie : Orion tutoie partout. */
export const formal = (s: Pick<SkillData, "title" | "summary">): boolean => /\b(vous|votre|vos)\b/i.test(`${s.title} ${s.summary}`);

/**
 * À traduire : pas encore en français, ou traduit en vouvoyant, avant que la consigne ne demande le tutoiement. Un
 * savoir-faire écrit pour l'utilisateur garde ses mots.
 */
export const untranslated = (s: SkillData): boolean => !s.french || (s.origin !== "learned" && formal(s));

/** Écrit les titres en français qui manquent, par paquets. Une seule à la fois ; coupée par SKILLS_TRANSLATE=false. */
export async function translate(): Promise<void> {
  if (translating || process.env.SKILLS_TRANSLATE === "false") return;
  translating = true;
  try {
    for (;;) {
      const todo = [...(await library()).values()].filter((s) => untranslated(s) && !tried.has(`${s.name}\n${s.description}`)).slice(0, TRANSLATE_BATCH);
      if (!todo.length) return;
      for (const s of todo) tried.add(`${s.name}\n${s.description}`);
      const found = parseTranslations(await runOnce(translatePrompt(todo)), new Set(todo.map((s) => s.name)));
      const now = Date.now();
      const current = await library();
      const changes: Change[] = [];
      for (const [name, { title, summary }] of found) {
        const data = current.get(name);
        // Entre-temps, sa description a pu changer, ou l'utilisateur lui a donné son titre : on n'y touche plus.
        if (!data || !untranslated(data) || !todo.some((s) => s.name === name && s.description === data.description && s.title === data.title)) continue;
        changes.push({ kind: "skill", id: name, data: { ...data, title, summary, french: true } as unknown as Record<string, unknown>, at: now });
      }
      await write(changes);
    }
  } finally {
    translating = false;
  }
}

async function runOnce(text: string): Promise<unknown> {
  let client: Hermes;
  try {
    client = new Hermes(HERMES_URL, await keyFor(undefined));
  } catch {
    return null; // pas encore de clé de Hermes
  }
  const session = `orion-titres-${randomUUID().slice(0, 8)}`;
  try {
    const run = await client.createRun({ text }, session, randomUUID(), INSTRUCTIONS);
    if (!run.run_id) return null;
    const deadline = Date.now() + TRANSLATE_WAIT_MS;
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
      const state = await client.getRun(run.run_id);
      if (state.status && TERMINAL.has(state.status)) return state.status === "completed" ? state.output : null;
      if (state.pending_controls?.length || Date.now() > deadline) {
        await client.stop(run.run_id);
        return null;
      }
    }
  } catch {
    return null;
  } finally {
    setTimeout(() => void client.deleteSession(session).catch(() => {}), 3000);
  }
}

// ---------------------------------------------------------------- Les catalogues

/** Ce que l'app dit quand Hermes refuse un savoir-faire écrit pour l'utilisateur (sa forme, pas une panne). */
const REFUSED = "Your server refused this skill as written. Ask Orion to rephrase it, shorter.";

/** Une erreur du tableau de bord devient une erreur que l'app sait dire. `refused` : pour un refus de Hermes (400). */
async function guard<T>(task: () => Promise<T>, missing = "This skill is no longer in the library.", refused?: string): Promise<T> {
  try {
    return await task();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof DashboardError && e.status === 404) throw new HttpError(404, missing, "not_found");
    console.error("Skills:", e instanceof DashboardError ? `${e.message} ${e.detail}` : e);
    // Un refus n'est pas une panne : dire « ne répond pas » ferait réessayer pour rien.
    if (refused && e instanceof DashboardError && (e.status === 400 || e.status === 422)) throw new HttpError(422, refused, "refused");
    throw new HttpError(502, "The skills library isn't responding. Try again in a moment.");
  }
}

const isOfficial = (m: HubMeta) => m.source === "official" || m.trust_level === "builtin" || m.trust_level === "trusted";

function hubSkill(m: HubMeta, installed: boolean): HubSkill {
  const name = m.name || humanize(m.identifier ?? "");
  // skills.sh n'a souvent qu'un « Indexed by skills.sh from … » : ce n'est pas une description.
  const summary = /^Indexed by /i.test(m.description ?? "") ? "" : (m.description ?? "").trim();
  return { id: m.identifier ?? "", name, summary, source: m.source ?? "", official: isOfficial(m), installed, category: m.category ?? null };
}

/**
 * Sans recherche : tout le catalogue officiel de Nous (il se parcourt, rangé par catégorie). Avec : tous les catalogues,
 * par l'index de Hermes (skills.sh, ClawHub, GitHub…), 20 résultats au plus : ceux-là ne se parcourent pas.
 * `installed` : déjà dans la bibliothèque (même identifiant, ou même nom).
 */
export async function hubSkills(query: string): Promise<HubSkill[]> {
  const q = query.trim().slice(0, 200);
  return guard(async () => {
    const names = new Set([...(await library()).keys()]);
    if (!q) {
      const skills = await hubOfficial();
      return skills.filter((m) => m.identifier).map((m) => hubSkill(m, Boolean(m.installed) || names.has(m.name ?? "")));
    }
    const { results, installed } = await hubSearch(q);
    return results.filter((m) => m.identifier).map((m) => hubSkill(m, installed.has(m.identifier!) || names.has(m.name ?? "")));
  });
}

/** Les fichiers qui sont des programmes : l'agent les lancerait. */
const CODE = /(^|\/)(scripts|bin)\/|\.(sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|php|ps1|go|rs|exe|bat|cmd)$/i;

/** Le texte d'un SKILL.md sans son en-tête (`---` … `---`). */
export function withoutFrontmatter(text: string): string {
  return text.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
}

async function scanOf(id: string): Promise<SkillScan | null> {
  try {
    return await hubScan(id);
  } catch (e) {
    if (e instanceof DashboardError && e.status === 404) throw e;
    return null; // la vérification n'a pas pu se faire : l'aperçu le dit
  }
}

export async function previewSkill(id: string): Promise<SkillPreview> {
  if (!id || id.length > 300) throw new HttpError(400, "Invalid skill.");
  return guard(async () => {
    const [preview, scan] = await Promise.all([
      hubPreview(id),
      scanOf(id),
    ]);
    const names = new Set([...(await library()).keys()]);
    const files = Array.isArray(preview.files) ? preview.files.filter((f) => typeof f === "string").slice(0, 200) : [];
    return {
      ...hubSkill({ ...preview, identifier: preview.identifier ?? id }, names.has(preview.name ?? "")),
      method: withoutFrontmatter(preview.skill_md ?? "").slice(0, MAX_METHOD),
      files,
      hasCode: files.some((f) => CODE.test(f)),
      ...verdictOf(scan),
    };
  });
}

/** Ce que la vérification de Hermes dit, en `check` et en phrases (les points sérieux seulement). */
function verdictOf(scan: SkillScan | null): Pick<SkillPreview, "check" | "warnings"> {
  const serious = (scan?.findings ?? []).filter((f) => ["critical", "high", "medium"].includes(f.severity ?? ""));
  return {
    check: !scan ? "unknown" : scan.policy === "block" ? "block" : scan.policy === "ask" || serious.length ? "warn" : "ok",
    warnings: [...new Set(serious.map((f) => (f.description ?? "").trim()).filter(Boolean))].slice(0, 6),
  };
}

/** Attend la fin d'une installation, d'une désinstallation ou d'une mise à jour lancée par le tableau de bord. */
async function waitAction(name: string, failure: string, wait = ACTION_WAIT_MS): Promise<void> {
  const deadline = Date.now() + wait;
  for (;;) {
    await new Promise((r) => setTimeout(r, ACTION_POLL_MS));
    const state = await actionStatus(name);
    if (!state.running) {
      if (state.exit_code === 0) return;
      console.error(`Skills, ${name} (code ${state.exit_code}):\n${(state.lines ?? []).slice(-15).join("\n")}`);
      throw new HttpError(502, failure);
    }
    if (Date.now() > deadline) throw new HttpError(504, `${failure} It took too long.`);
  }
}

/** Installe un savoir-faire d'un catalogue, sauf si la vérification le refuse. Renvoie sa fiche. */
export async function installSkill(id: string): Promise<SkillData> {
  if (!id || id.length > 300) throw new HttpError(400, "Invalid skill.");
  return guard(async () => {
    const scan = await scanOf(id);
    if (scan?.policy === "block") throw new HttpError(409, "This skill isn't safe: it can't be installed.", "unsafe");
    const before = new Set([...(await library()).keys()]);
    const started = await hubInstall(id);
    if (!started.name) throw new HttpError(502, "The installation didn't start.");
    await waitAction(started.name, "The installation didn't go through.");
    const list = await refresh();
    const tail = id.split("/").pop()!.toLowerCase();
    const added = list.find((s) => !before.has(s.name)) ?? list.find((s) => s.name.toLowerCase() === tail);
    if (!added) throw new HttpError(502, "The skill is installed, but it doesn't appear in the library (maybe turned off on the server).");
    void translate().catch((e: unknown) => console.error("Skills, titles:", e));
    return added;
  });
}

// ---------------------------------------------------------------- Les mises à jour des catalogues

/**
 * Où en est un savoir-faire installé par rapport à son catalogue : une autre version (`update`), la même (`same`), pas
 * sûr (`unsure`), ou plus au catalogue (`gone`).
 */
export type Comparison = "update" | "same" | "unsure" | "gone";

const plain = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trimEnd();
const fileList = (files: string[]) => [...new Set(files.map((f) => f.replace(/\\/g, "/")))].sort().join("\n");

/**
 * Compare la version installée à celle du catalogue : sa méthode (SKILL.md) et la liste de ses fichiers. L'aperçu du
 * catalogue ne donne pas le contenu des autres fichiers : un savoir-faire qui en a, à méthode et liste égales, a pu
 * changer un programme (`unsure`). Hermes, lui, compare tout : il le mettrait à jour avec les autres.
 */
export function compareVersions(installed: { method: string; files: string[] }, latest: { method: string; files: string[] }): Exclude<Comparison, "gone"> {
  if (fileList(installed.files) !== fileList(latest.files) || plain(installed.method) !== plain(latest.method)) return "update";
  return latest.files.every((f) => f.replace(/\\/g, "/") === "SKILL.md") ? "same" : "unsure";
}

/** Un savoir-faire installé, comparé à son catalogue. Null : pas de réponse (catalogue injoignable…), on n'en sait rien. */
async function compare(entry: HubInstalled): Promise<Comparison | null> {
  try {
    const latest = await hubPreview(entry.identifier);
    const files = Array.isArray(latest.files) ? latest.files.filter((f): f is string => typeof f === "string") : [];
    // Le catalogue n'a rendu que sa fiche, sans la méthode (GitHub qui limite les appels…) : on n'en sait rien.
    if (!latest.skill_md?.trim() || !files.includes("SKILL.md")) return null;
    const method = await readText(`${entry.dir}/SKILL.md`);
    return compareVersions({ method, files: entry.files }, { method: latest.skill_md, files });
  } catch (e) {
    if (e instanceof DashboardError && e.status === 404) return "gone";
    console.error(`Skills, compare ${entry.name}:`, e instanceof DashboardError ? `${e.message} ${e.detail}` : e);
    return null;
  }
}

/** La fiche, avec ou sans la marque « Mise à jour disponible ». */
function marked(data: SkillData, update: boolean): SkillData {
  const { update: _, ...rest } = data;
  return update ? { ...rest, update: true } : rest;
}

/** Pose ou retire la marque des fiches qui changent, sur la bibliothèque relue juste avant d'écrire. */
async function setUpdates(flags: Map<string, boolean>): Promise<void> {
  if (!flags.size) return;
  const current = await library();
  const now = Date.now();
  const changes: Change[] = [];
  for (const [name, update] of flags) {
    const data = current.get(name);
    if (data && Boolean(data.update) !== update) changes.push({ kind: "skill", id: name, data: marked(data, update) as unknown as Record<string, unknown>, at: now });
  }
  await write(changes);
}

/** Les savoir-faire ajoutés depuis un catalogue, avec leur ligne du registre de Hermes. */
async function addedEntries(): Promise<{ entries: HubInstalled[]; known: Map<string, SkillData> }> {
  const known = await library();
  const entries = (await hubInstalled()).filter((e) => known.get(e.name)?.origin === "added").slice(0, UPDATES_MAX);
  return { entries, known };
}

/** Compare chaque savoir-faire ajouté à son catalogue, et marque ceux qui ont une autre version. Renvoie les comparaisons. */
export async function checkUpdates(): Promise<Map<string, Comparison>> {
  const { entries, known } = await addedEntries();
  const found = new Map<string, Comparison>();
  for (const entry of entries) {
    const result = await compare(entry);
    if (result) found.set(entry.name, result);
  }
  const flags = new Map([...found].map(([name, result]) => [name, result === "update"]));
  // Une fiche marquée qui n'est plus au registre (désinstallée à la main) n'a plus de mise à jour.
  const listed = new Set(entries.map((e) => e.name));
  for (const data of known.values()) if (data.update && !listed.has(data.name)) flags.set(data.name, false);
  await setUpdates(flags);
  return found;
}

/**
 * « Mise à jour disponible » : ce que la vérification de Hermes dit de chaque nouvelle version, avant de les installer
 * (comme l'aperçu avant une installation).
 */
export async function skillUpdates(): Promise<SkillUpdate[]> {
  return guard(async () => {
    const { entries, known } = await addedEntries();
    const out: SkillUpdate[] = [];
    for (const entry of entries) {
      const data = known.get(entry.name);
      if (!data?.update) continue;
      try {
        const preview = await previewSkill(entry.identifier);
        out.push({ name: entry.name, title: data.title, hasCode: preview.hasCode, check: preview.check, warnings: preview.warnings });
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 404)) throw e;
      }
    }
    return out;
  });
}

let updating = false;

/**
 * « Mettre à jour » : Hermes installe d'un coup toutes les nouvelles versions, sans redemander ce que sa vérification
 * trouve à redire. Le service vérifie donc chacune avant : une version que la vérification refuse arrête tout (409
 * `unsafe`) ; une version avec des programmes ou des points à lire demande l'accord de l'utilisateur (409
 * `needs_approval`, sauf `accept`). Celles qu'on ne sait pas comparer (`unsure`) passent la même vérification de
 * refus : Hermes les mettrait à jour aussi. Renvoie ce qui a été mis à jour, et ce qui ne l'a pas été.
 */
export async function applyUpdates(accept: boolean): Promise<{ updated: string[]; left: string[] }> {
  if (updating) throw new HttpError(409, "The update is already in progress.", "busy");
  updating = true;
  try {
    return await guard(async () => {
      const found = await checkUpdates();
      const { entries, known } = await addedEntries();
      const pending = entries.filter((e) => found.get(e.name) === "update");
      if (!pending.length) throw new HttpError(409, "Your skills are already up to date.", "up_to_date");
      const title = (e: HubInstalled) => known.get(e.name)?.title ?? humanize(e.name);
      let approval = false;
      for (const entry of [...pending, ...entries.filter((e) => found.get(e.name) === "unsure")]) {
        const { check } = verdictOf(await scanOf(entry.identifier));
        if (check === "block") {
          throw new HttpError(409, `The new version of “${title(entry)}” isn't safe: nothing was updated. Delete this skill to update the others.`, "unsafe");
        }
        if (found.get(entry.name) !== "update" || approval) continue;
        const { files = [] } = await hubPreview(entry.identifier);
        approval = check !== "ok" || (Array.isArray(files) && files.some((f) => typeof f === "string" && CODE.test(f)));
      }
      if (approval && !accept) throw new HttpError(409, "Read what the check says about these updates, then confirm.", "needs_approval");

      const started = await hubUpdate();
      let failure: unknown = null;
      try {
        await waitAction(started.name || "skills-update", "The update didn't go through.", UPDATE_WAIT_MS);
      } catch (e) {
        failure = e; // une partie a pu passer : on relit quand même
      }
      await refresh();
      const after = await checkUpdates();
      void translate().catch((e: unknown) => console.error("Skills, titles:", e));
      const updated = pending.filter((e) => after.get(e.name) !== "update").map((e) => e.name);
      if (failure && !updated.length) throw failure;
      return { updated, left: pending.filter((e) => after.get(e.name) === "update").map((e) => e.name) };
    });
  } finally {
    updating = false;
  }
}

// ---------------------------------------------------------------- Les savoir-faire écrits pour l'utilisateur

export type SkillDraft = { title: string; summary: string; method: string };

/** Le titre, la phrase et la méthode, nettoyés. */
export function validDraft(input: unknown, partial = false): Partial<SkillDraft> {
  const raw = (input ?? {}) as Record<string, unknown>;
  const text = (v: unknown, max: number, label: string): string | undefined => {
    if (v === undefined && partial) return undefined;
    const s = typeof v === "string" ? v.trim() : "";
    if (!s) throw new HttpError(400, `${label[0].toUpperCase()}${label.slice(1)} is missing.`);
    if (s.length > max) throw new HttpError(400, `${label[0].toUpperCase()}${label.slice(1)} is too long.`);
    return s;
  };
  const out: Partial<SkillDraft> = {};
  const title = text(raw.title, MAX_TITLE, "the title");
  const summary = text(raw.summary, MAX_SUMMARY, "the sentence that says what it's for");
  const method = text(raw.method, MAX_METHOD, "the method");
  if (title !== undefined) out.title = title.replace(/\s+/g, " ").replace(/\.$/, "");
  if (summary !== undefined) out.summary = summary.replace(/\s+/g, " ");
  if (method !== undefined) out.method = method;
  return out;
}

/** « Prendre rendez-vous à la préfecture » → « prendre-rendez-vous-a-la-prefecture » (le nom chez Hermes). */
export function slugOf(title: string, taken: Set<string>): string {
  const base =
    title
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/, "") || "skill";
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  return name;
}

/**
 * Hermes (0.22.5 et après) refuse un nouveau savoir-faire dont la description dépasse 60 caractères : c'est ce qu'il
 * en garde dans sa liste. La phrase de l'utilisateur (jusqu'à 200 caractères) y est donc raccourcie, au mieux à une
 * virgule, sinon à un mot, et finit par un point. Orion affiche toujours la phrase entière (`label`), qui ouvre aussi
 * la méthode.
 */
export const DESCRIPTION_MAX = 60;

export function hermesDescription(summary: string): string {
  const chars = (s: string) => [...s].length;
  const text = summary.replace(/\s+/g, " ").trim();
  if (chars(text) <= DESCRIPTION_MAX && /[.!?]$/.test(text)) return text;
  if (chars(text) < DESCRIPTION_MAX) return `${text}.`;
  // La place d'un point final : 59 caractères au plus avant lui.
  const room = [...text].slice(0, DESCRIPTION_MAX - 1).join("");
  const comma = Math.max(room.lastIndexOf(", "), room.lastIndexOf(" : "), room.lastIndexOf(" ; "));
  const space = room.lastIndexOf(" ");
  let cut = comma >= 25 ? room.slice(0, comma) : space >= 25 ? room.slice(0, space) : room;
  // Coupée à un mot : pas de petit mot en dernier (« … de tous les. »).
  if (comma < 25 && space >= 25) {
    for (let last = LITTLE.exec(cut); last && last.index >= 25; last = LITTLE.exec(cut)) cut = cut.slice(0, last.index);
  }
  return `${cut.replace(/[\s,;:.!?…'’(«-]+$/u, "")}.`;
}

const LITTLE = / (?:the|a|an|of|and|or|to|in|on|for|with|by|at|from|your|my|its|their|that|which|le|la|les|l'|l’|un|une|des|de|du|d'|d’|et|ou|à|au|aux|en|pour|par|sur|avec|dans|sans|ce|cet|cette|ces|son|sa|ses|leur|leurs|mon|ma|mes|ton|ta|tes|qui|que|qu'|qu’)$/i;

function skillMarkdown(name: string, draft: SkillDraft): string {
  const description = hermesDescription(draft.summary);
  // La phrase entière, quand Hermes n'en garde qu'une partie : en tête de la méthode, où l'agent la lit.
  const lead = description.replace(/\.$/, "") === draft.summary.replace(/[.!?]$/, "") ? "" : `${draft.summary}\n\n`;
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${draft.title}\n\n${lead}${draft.method.trim()}\n`;
}

/** Garde le titre et la phrase en français de l'utilisateur, sur la fiche que Hermes vient de lister. */
async function label(name: string, draft: Pick<SkillDraft, "title" | "summary">, list: SkillData[]): Promise<SkillData> {
  const listed = list.find((s) => s.name === name);
  if (!listed) throw new HttpError(502, "The skill is saved, but it doesn't appear in the library.");
  const data: SkillData = { ...listed, title: draft.title, summary: draft.summary, french: true };
  await write([{ kind: "skill", id: name, data: data as unknown as Record<string, unknown>, at: Date.now() }]);
  return data;
}

/** Un nouveau savoir-faire, écrit par l'utilisateur (ou proposé par un agent et accepté). */
export async function createSkill(input: unknown): Promise<SkillData> {
  const draft = validDraft(input) as SkillDraft;
  return guard(async () => {
    const taken = new Set(((await listSkills()) ?? []).map((s) => String(s?.name ?? "")));
    const name = slugOf(draft.title, taken);
    await addSkill(name, skillMarkdown(name, draft), "orion");
    return label(name, draft, await refresh());
  }, undefined, REFUSED);
}

async function skillOf(name: string): Promise<SkillData> {
  const data = (await record("skill", name))?.data as SkillData | null | undefined;
  if (!data) throw new HttpError(404, "This skill is no longer in the library.", "not_found");
  return data;
}

/** La méthode d'un savoir-faire de la bibliothèque (son SKILL.md), avec le dossier où sont ses autres fichiers. */
async function content(name: string): Promise<{ text: string; dir: string }> {
  const { content: text, path } = await skillContent(name);
  return { text: text ?? "", dir: posix.dirname(path ?? "") };
}

/** « Voir comment il fait » : la méthode, sans son en-tête. */
export async function skillMethod(name: string): Promise<{ method: string }> {
  await skillOf(name);
  return guard(async () => ({ method: withoutFrontmatter((await content(name)).text) }));
}

/**
 * Modifier un savoir-faire : son titre et sa phrase (ceux que montre Orion), et pour un savoir-faire écrit pour
 * l'utilisateur, sa méthode. Ceux de base et des catalogues gardent la leur (une mise à jour l'écraserait).
 */
export async function updateSkill(name: string, input: unknown): Promise<SkillData> {
  const current = await skillOf(name);
  const draft = validDraft(input, true);
  return guard(async () => {
    if (draft.method !== undefined) {
      if (current.origin !== "learned") throw new HttpError(409, "The method of a base or catalog skill can't be edited.");
      const title = draft.title ?? current.title;
      const summary = draft.summary ?? current.summary;
      await writeSkillContent(name, skillMarkdown(name, { title, summary, method: draft.method }));
      return label(name, { title, summary }, await refresh());
    }
    const data: SkillData = { ...current, title: draft.title ?? current.title, summary: draft.summary ?? current.summary, french: true };
    await write([{ kind: "skill", id: name, data: data as unknown as Record<string, unknown>, at: Date.now() }]);
    return data;
  }, undefined, REFUSED);
}

/**
 * Supprimer un savoir-faire : désinstallé s'il vient d'un catalogue, archivé chez Hermes s'il a été écrit pour
 * l'utilisateur (`hermes curator restore` le rend). Un savoir-faire de base ne se supprime pas : on le retire des agents.
 */
export async function deleteSkill(name: string): Promise<void> {
  const current = await skillOf(name);
  if (current.origin === "base") throw new HttpError(409, "A base skill can't be deleted: remove it from your agents.");
  await guard(async () => {
    if (current.origin === "added") {
      const started = await hubUninstall(name);
      if (started.name) await waitAction(started.name, "The deletion didn't go through.");
    } else {
      const res = await archiveSkill(name);
      if (res.ok === false) {
        console.error(`Skills, archive ${name}: ${res.message ?? ""}`);
        throw new HttpError(409, "This skill is pinned on the server: it can't be deleted from here.");
      }
    }
    await refresh();
  });
}

// ---------------------------------------------------------------- Le serveur MCP orion-skills, pour Hermes

const READ_TOOL = {
  name: "skill_read",
  title: "Read a skill",
  description:
    "The full method of one of your skills, by its name (the one in brackets in the list in your instructions), with the lessons learned while using it. Read it before doing a task that matches it, and follow it. " +
    "If it refers to another of its files (references/…, templates/…), ask again with file.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "The skill's name (amazon-shopping…)." },
      file: { type: "string", description: "Another file of the skill, cited in its method (references/example.md). Without it: the method." },
      offset: { type: "integer", minimum: 0, description: "Where to resume reading, in characters (0 by default)." },
    },
    required: ["name"],
  },
};

/** Un chemin relatif sûr dans le dossier du savoir-faire, ou null. */
export function safeFile(file: string): string | null {
  const clean = posix.normalize(file.trim().replace(/\\/g, "/"));
  if (!clean || clean.length > 200 || clean.startsWith("/") || clean === "." || clean.split("/").includes("..")) return null;
  return clean;
}

async function readSkill(args: Record<string, unknown>): Promise<ToolResult> {
  const name = typeof args.name === "string" ? args.name.trim().replace(/^\[|\]$/g, "") : "";
  if (!name) return toolText("It needs the skill's name (the “name” parameter).", true);
  if (!(await record("skill", name))?.data) return toolText(`“${name}” isn't in the skills library. Do without it, or ask the user.`, true);
  const from = typeof args.offset === "number" && Number.isInteger(args.offset) && args.offset > 0 ? args.offset : 0;
  try {
    const { text: method, dir } = await content(name);
    let text: string;
    if (typeof args.file === "string" && args.file.trim() && args.file.trim() !== "SKILL.md") {
      const file = safeFile(args.file);
      if (!file || !dir || dir === ".") return toolText("This file doesn't exist in this skill.", true);
      text = await readText(`${dir}/${file}`);
    } else {
      // Les leçons du carnet d'erreurs rangées avec ce savoir-faire (lessons.ts) suivent sa méthode.
      text = method + (await skillLessons(name));
    }
    const part = text.slice(from, from + READ_CHARS);
    const rest = text.length - from - part.length;
    return toolText(`${part}${rest > 0 ? `\n\n[${rest} more characters: ask again with offset ${from + part.length}.]` : ""}`);
  } catch (e) {
    if (e instanceof DashboardError && e.status === 404) return toolText("This file doesn't exist in this skill.", true);
    console.error("Skills, reading:", e instanceof DashboardError ? `${e.message} ${e.detail}` : e);
    return toolText("The skills library isn't responding: do without it this time.", true);
  }
}

const SERVER: McpServer = {
  name: "orion-skills",
  title: "Orion: the agents' skills",
  tools: [READ_TOOL],
  call: (_name, args) => readSkill(args),
};

/** `POST /mcp/skills` : pour Hermes seulement, avec la clé ORION_MCP_TOKEN. */
export function handleSkillsMcp(req: IncomingMessage, res: ServerResponse, read: () => Promise<unknown>): Promise<void> {
  return serveMcp(SERVER, skillsAvailable(), req, res, read);
}
