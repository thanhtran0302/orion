/**
 * Les projets du serveur, pour l'agent Dev : ses copies de travail (le compte `dev`) et les sites en ligne (PM2 du compte
 * `ubuntu`). Ce module fait le travail ; projectsApi.ts le montre à l'app et à l'agent.
 *
 * - **La configuration** (`PROJECTS_CONFIG`, /etc/orion-projets.json par défaut, lue aussi par le script du serveur) :
 *   le profil de Hermes de l'agent Dev, les deux comptes, et chaque projet : son nom, son dépôt, sa copie (`dev.dir`,
 *   `dev.port`) et ses sites en ligne (`prod.processes`, `prod.url`, `prod.deploy`). `prod` absent : rien en ligne ;
 *   `prod.deploy` absent : pas de mise en ligne.
 * - **Le passage** : le service n'a ni sudo ni accès aux dossiers personnels (systemd) ; il joint chaque compte en SSH sur
 *   127.0.0.1, avec une clé par compte à commande forcée (`orion-projets prod`, `orion-projets dev`), qui lit
 *   `$SSH_ORIGINAL_COMMAND`. La ligne de commande n'a que des mots sûrs (`TOKEN`), vérifiés contre la configuration avant
 *   chaque appel ; le texte libre (un message de commit, un chemin) part en JSON sur l'entrée standard.
 *   `PROJECTS_RUNNER` remplace ssh (les tests) : `<runner> <prod|dev> <action> <mots…>`, la même entrée.
 * - **La réponse** : un objet JSON sur la sortie standard, `{ ok: true, … }` ou `{ ok: false, error }` (une phrase en
 *   français). 60 s au plus par appel, 11 minutes pour une mise en ligne, 8 Mo de sortie au plus. Ce que ssh dit sur sa
 *   sortie d'erreur reste dans le journal du service.
 * - **Allumé** seulement quand le fichier existe et se lit, et que les deux clés (ou PROJECTS_RUNNER) sont là : jamais chez
 *   un client.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { HttpError } from "./errors.ts";

/** Un mot de la ligne de commande : un identifiant de projet, un nom de process, une action, un nombre. */
export const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PROFILE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const USER = /^[a-z_][a-z0-9_-]{0,31}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const CONFIG_PATH = process.env.PROJECTS_CONFIG?.trim() || "/etc/orion-projets.json";
const RUNNER = process.env.PROJECTS_RUNNER?.trim() ?? "";
const KEYS = { prod: process.env.PROJECTS_SSH_KEY_PROD?.trim() ?? "", dev: process.env.PROJECTS_SSH_KEY_DEV?.trim() ?? "" };
const SSH_PORT = process.env.PROJECTS_SSH_PORT?.trim() || "22";
const KNOWN_HOSTS = process.env.PROJECTS_KNOWN_HOSTS?.trim() || "/etc/orion-sync/known_hosts";

const CALL_MS = Number(process.env.PROJECTS_TIMEOUT_MS ?? 60_000);
const DEPLOY_MS = Number(process.env.PROJECTS_DEPLOY_TIMEOUT_MS ?? 11 * 60_000);
const MAX_OUTPUT = 8 * 1024 * 1024;
/** Ce qu'on garde d'un journal, d'une sortie de commande, d'un fichier modifié. */
const MAX_LOG = 200_000;
const MAX_PATCH = 300_000;
const MAX_PATCHES = 3_000_000;

export type Mode = "prod" | "dev";

export type Project = {
  id: string;
  name: string;
  repo?: string;
  /** La copie de travail du compte dev, et le port prévu pour la lancer. */
  dev?: { dir: string; port?: number };
  /** Les sites en ligne : leurs process PM2, leur adresse, les étapes d'une mise en ligne (affichées, jamais lancées ici). */
  prod?: { dir?: string; processes: string[]; url?: string; deploy?: string[] };
};

export type ProjectsSetup = { profile: string; devUser: string; prodUser: string; projects: Project[] };

// ---------------------------------------------------------------- La configuration

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : undefined);

function projectOfConfig(raw: unknown, at: number): Project {
  if (!isObject(raw)) throw new Error(`le projet ${at + 1} n'est pas un objet`);
  const id = typeof raw.id === "string" && TOKEN.test(raw.id) ? raw.id : undefined;
  if (!id) throw new Error(`le projet ${at + 1} n'a pas d'id valide`);
  const name = text(raw.name, 80) ?? id;
  if (raw.repo !== undefined && !(typeof raw.repo === "string" && REPO.test(raw.repo))) throw new Error(`${id} : repo s'écrit « propriétaire/nom »`);
  const project: Project = { id, name, ...(raw.repo ? { repo: raw.repo as string } : {}) };
  if (raw.dev !== undefined) {
    const dev = raw.dev as Json;
    const dir = isObject(dev) ? text(dev.dir, 500) : undefined;
    if (!dir || !dir.startsWith("/")) throw new Error(`${id} : dev.dir est un chemin absolu`);
    const port = dev.port;
    if (port !== undefined && !(Number.isInteger(port) && (port as number) > 0 && (port as number) < 65536)) throw new Error(`${id} : dev.port est un port`);
    project.dev = { dir, ...(port !== undefined ? { port: port as number } : {}) };
  }
  if (raw.prod !== undefined && raw.prod !== null) {
    const prod = raw.prod as Json;
    if (!isObject(prod)) throw new Error(`${id} : prod n'est pas un objet`);
    const processes = Array.isArray(prod.processes) ? prod.processes : [];
    if (!processes.every((p) => typeof p === "string" && TOKEN.test(p))) throw new Error(`${id} : prod.processes a un nom invalide`);
    const url = prod.url === undefined ? undefined : text(prod.url, 500);
    if (prod.url !== undefined && !(url && /^https?:\/\/[^\s]+$/.test(url))) throw new Error(`${id} : prod.url est une adresse http(s)`);
    const deploy = prod.deploy === undefined ? undefined : Array.isArray(prod.deploy) ? prod.deploy : null;
    if (deploy === null || (deploy && !deploy.every((s) => typeof s === "string" && s.trim() && s.length <= 500))) throw new Error(`${id} : prod.deploy est une liste de commandes`);
    project.prod = {
      ...(text(prod.dir, 500) ? { dir: text(prod.dir, 500) } : {}),
      processes: [...new Set(processes as string[])],
      ...(url ? { url } : {}),
      ...(deploy?.length ? { deploy: (deploy as string[]).map((s) => s.trim()) } : {}),
    };
  }
  return project;
}

/** La configuration lue et vérifiée ; une erreur (en français) dit ce qui ne va pas. */
export function parseSetup(raw: unknown): ProjectsSetup {
  if (!isObject(raw)) throw new Error("ce n'est pas un objet JSON");
  const profile = typeof raw.profile === "string" && PROFILE.test(raw.profile) ? raw.profile : undefined;
  if (!profile) throw new Error("profile : le nom du profil de Hermes de l'agent Dev");
  const devUser = raw.devUser === undefined ? "dev" : typeof raw.devUser === "string" && USER.test(raw.devUser) ? raw.devUser : undefined;
  const prodUser = raw.prodUser === undefined ? "ubuntu" : typeof raw.prodUser === "string" && USER.test(raw.prodUser) ? raw.prodUser : undefined;
  if (!devUser || !prodUser) throw new Error("devUser et prodUser : des noms de comptes Unix");
  if (!Array.isArray(raw.projects) || raw.projects.length > 50) throw new Error("projects : une liste (50 au plus)");
  const projects = raw.projects.map(projectOfConfig);
  const ids = new Set(projects.map((p) => p.id));
  if (ids.size !== projects.length) throw new Error("deux projets ont le même id");
  return { profile, devUser, prodUser, projects };
}

function load(): ProjectsSetup | null {
  if (!existsSync(CONFIG_PATH)) return null;
  let setup: ProjectsSetup;
  try {
    setup = parseSetup(JSON.parse(readFileSync(CONFIG_PATH, "utf8")));
  } catch (e) {
    console.error(`Projets : ${CONFIG_PATH} ne se lit pas (${e instanceof Error ? e.message : e}). Les projets sont coupés.`);
    return null;
  }
  if (!RUNNER) {
    const missing = (["prod", "dev"] as const).filter((m) => !KEYS[m] || !existsSync(KEYS[m]));
    if (missing.length) {
      console.error(`Projets : il manque ${missing.map((m) => `PROJECTS_SSH_KEY_${m.toUpperCase()}`).join(" et ")} (le fichier de la clé). Les projets sont coupés.`);
      return null;
    }
    if (!existsSync(KNOWN_HOSTS)) console.warn(`Projets : ${KNOWN_HOSTS} n'existe pas (PROJECTS_KNOWN_HOSTS) : ssh refusera la connexion.`);
  }
  return setup;
}

const SETUP = load();

/** La configuration des projets, quand ils sont allumés sur ce serveur. */
export function projectsSetup(): ProjectsSetup | null {
  return SETUP;
}

export function projectsAvailable(): boolean {
  return SETUP !== null;
}

/** Un projet de la configuration, par son id ; 404 sinon. Rien n'est appelé avant. */
export function projectOf(id: unknown): Project {
  const found = typeof id === "string" && TOKEN.test(id) ? SETUP?.projects.find((p) => p.id === id) : undefined;
  if (!found) throw new HttpError(404, "Ce projet n'existe pas sur ce serveur.", "unknown_project");
  return found;
}

/** Un process d'un projet : un site en ligne (dans sa configuration) ou un process de sa copie (`<id>-dev`, `<id>-dev-…`). */
export type Where = { mode: Mode; project: Project; name: string };

export function processOf(project: Project, name: unknown): Where {
  if (typeof name === "string" && TOKEN.test(name)) {
    if (project.prod?.processes.includes(name)) return { mode: "prod", project, name };
    if (project.dev && (name === `${project.id}-dev` || name.startsWith(`${project.id}-dev-`))) return { mode: "dev", project, name };
  }
  throw new HttpError(404, `Ce process n'appartient pas à ${project.name}.`, "unknown_process");
}

// ---------------------------------------------------------------- L'appel

function sshArgs(mode: Mode, setup: ProjectsSetup, command: string): string[] {
  return [
    "-F", "none",
    "-i", KEYS[mode],
    "-p", SSH_PORT,
    "-o", `UserKnownHostsFile=${KNOWN_HOSTS}`,
    "-o", "GlobalKnownHostsFile=/dev/null",
    "-o", "StrictHostKeyChecking=yes",
    "-o", "UpdateHostKeys=no",
    "-o", "BatchMode=yes",
    "-o", "IdentitiesOnly=yes",
    "-o", "IdentityAgent=none",
    "-o", "ConnectTimeout=10",
    "-o", "LogLevel=ERROR",
    "-T",
    `${mode === "prod" ? setup.prodUser : setup.devUser}@127.0.0.1`,
    command,
  ];
}

/** La phrase d'erreur du script, nettoyée. */
function phrase(v: unknown): string {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim().slice(0, 500) : "";
  return s || "Le serveur n'a pas pu le faire.";
}

const WHO: Record<Mode, string> = { prod: "les sites en ligne", dev: "les copies de travail" };

/**
 * Un appel du script `orion-projets` : `{ ok: true, … }` ou `{ ok: false, error, … }` tel quel. Une erreur seulement
 * quand il n'a rien rendu de lisible (injoignable, trop long, trop lent).
 */
async function invoke(mode: Mode, action: string, args: string[] = [], input?: Json, ms = CALL_MS): Promise<Json> {
  const setup = SETUP;
  if (!setup) throw new HttpError(404, "Les projets ne sont pas installés sur ce serveur.");
  for (const word of [action, ...args]) if (!TOKEN.test(word)) throw new HttpError(400, "Demande invalide pour les projets.");
  const [file, argv] = RUNNER ? [RUNNER, [mode, action, ...args]] : ["ssh", sshArgs(mode, setup, [action, ...args].join(" "))];
  return new Promise<Json>((resolve, reject) => {
    // Rien des secrets du service : seulement de quoi trouver ssh.
    const child = spawn(file, argv, { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C.UTF-8" }, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let size = 0;
    let err = "";
    let over = false;
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill("SIGKILL");
    }, ms);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) {
        over = true;
        child.kill("SIGKILL");
      } else out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => void (err = (err + chunk.toString("utf8")).slice(-2000)));
    child.on("error", (e) => {
      clearTimeout(timer);
      console.error(`Projets : ${mode} ${action} ne démarre pas (${e.message}).`);
      reject(new HttpError(503, `Impossible de joindre ${WHO[mode]} du serveur.`, "projects_unreachable"));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (late) return reject(new HttpError(504, `Le serveur n'a pas fini à temps (${Math.round(ms / 1000)} s au plus) : c'est peut-être fait quand même.`, "projects_timeout"));
      if (over) return reject(new HttpError(502, "La réponse du serveur est trop longue.", "projects_failed"));
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.concat(out).toString("utf8"));
      } catch {
        parsed = undefined;
      }
      if (isObject(parsed) && typeof parsed.ok === "boolean") return resolve(parsed);
      console.error(`Projets : ${mode} ${action} n'a rien rendu de lisible (code ${code})${err.trim() ? ` : ${err.trim()}` : ""}`);
      reject(new HttpError(code === 255 && !RUNNER ? 503 : 502, code === 255 && !RUNNER ? `Impossible de joindre ${WHO[mode]} du serveur.` : "Le serveur a répondu sans qu'on le comprenne.", code === 255 ? "projects_unreachable" : "projects_failed"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input ? JSON.stringify(input) : "");
  });
}

/** Un appel qui doit réussir : `{ ok: false, error }` devient une erreur 409, avec la phrase du script. */
async function must(mode: Mode, action: string, args: string[] = [], input?: Json): Promise<Json> {
  const r = await invoke(mode, action, args, input);
  if (r.ok !== true) throw new HttpError(409, phrase(r.error), "project_failed");
  return r;
}

// ---------------------------------------------------------------- Ce que le script rend

const STATUSES = ["online", "stopped", "errored", "launching", "stopping", "unknown"] as const;
export type ProcessStatus = (typeof STATUSES)[number];
export type ProcessState = { project: string | null; name: string; status: ProcessStatus; restarts: number; since: number | null; cpu: number; memory: number };

const FILE_STATUSES = ["M", "A", "D", "R", "?"] as const;
export type FileChange = { path: string; status: (typeof FILE_STATUSES)[number]; added: number; removed: number };
export type FileDiff = FileChange & { binary: boolean; patch: string };
export type DevCopy = { branch: string; head: string; ahead: number; behind: number; files: FileChange[] };
export type DeployStep = { command: string; code: number | null; output: string };

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
/** La fin d'un long texte : c'est là que sont les erreurs. */
const tail = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(-max) : "");

function processState(v: unknown): ProcessState | null {
  if (!isObject(v) || typeof v.name !== "string" || !v.name || v.name.length > 100) return null;
  return {
    project: typeof v.project === "string" && v.project ? v.project.slice(0, 64) : null,
    name: v.name,
    status: STATUSES.includes(v.status as ProcessStatus) ? (v.status as ProcessStatus) : "unknown",
    restarts: Math.round(count(v.restarts)),
    since: typeof v.since === "number" && Number.isFinite(v.since) && v.since > 0 ? v.since : null,
    cpu: count(v.cpu),
    memory: Math.round(count(v.memory)),
  };
}

const unknownProcess = (project: string, name: string): ProcessState => ({ project, name, status: "unknown", restarts: 0, since: null, cpu: 0, memory: 0 });

function fileChange(v: unknown): FileChange | null {
  if (!isObject(v) || typeof v.path !== "string" || !v.path || v.path.length > 1000) return null;
  return { path: v.path, status: FILE_STATUSES.includes(v.status as FileChange["status"]) ? (v.status as FileChange["status"]) : "M", added: Math.round(count(v.added)), removed: Math.round(count(v.removed)) };
}

function devCopy(v: Json): DevCopy {
  return {
    branch: str(v.branch, 200),
    head: str(v.head, 300),
    ahead: Math.round(count(v.ahead)),
    behind: Math.round(count(v.behind)),
    files: (Array.isArray(v.files) ? v.files : []).slice(0, 2000).map(fileChange).filter((f): f is FileChange => f !== null),
  };
}

function steps(v: unknown): DeployStep[] {
  return (Array.isArray(v) ? v : []).slice(0, 50).flatMap((s): DeployStep[] =>
    isObject(s) ? [{ command: str(s.command, 500), code: typeof s.code === "number" && Number.isFinite(s.code) ? s.code : null, output: tail(s.output, 20_000) }] : [],
  );
}

// ---------------------------------------------------------------- Les mises en ligne en cours

/** La dernière mise en ligne de chaque projet depuis le démarrage du service : une seule à la fois par projet. */
export type DeployRun = { state: "running" | "done" | "failed"; by: "user" | "agent"; startedAt: number; finishedAt?: number; steps?: DeployStep[]; error?: string };
const deploys = new Map<string, DeployRun>();

export function deployOf(id: string): DeployRun | undefined {
  return deploys.get(id);
}

/**
 * Lance la mise en ligne d'un projet (11 minutes au plus) : la fiche tout de suite, et la promesse de sa fin, qui ne
 * rejette jamais. Elle va au bout même si celui qui l'a demandée s'en va.
 */
export function startDeploy(project: Project, by: DeployRun["by"]): { run: DeployRun; done: Promise<DeployRun> } {
  if (!project.prod?.deploy?.length) throw new HttpError(409, `${project.name} n'a pas de mise en ligne prévue sur ce serveur.`, "no_deploy");
  if (deploys.get(project.id)?.state === "running") throw new HttpError(409, `Une mise en ligne de ${project.name} est déjà en cours.`, "deploy_running");
  const run: DeployRun = { state: "running", by, startedAt: Date.now() };
  deploys.set(project.id, run);
  const done = invoke("prod", "mettre-en-ligne", [project.id], undefined, DEPLOY_MS)
    .then((r): DeployRun => ({ ...run, state: r.ok === true ? "done" : "failed", finishedAt: Date.now(), steps: steps(r.steps), ...(r.ok === true ? {} : { error: phrase(r.error) }) }))
    .catch((e: unknown): DeployRun => ({ ...run, state: "failed", finishedAt: Date.now(), error: e instanceof Error ? e.message : String(e) }))
    .then((finished) => {
      deploys.set(project.id, finished);
      return finished;
    });
  return { run, done };
}

// ---------------------------------------------------------------- Ce que l'app et l'agent demandent

export type ProjectView = {
  id: string;
  name: string;
  repo?: string;
  url?: string;
  devPort?: number;
  prod: { processes: ProcessState[]; canDeploy: boolean } | null;
  dev: DevCopy | null;
  deploy?: DeployRun;
};
export type ProjectsView = { profile: string; projects: ProjectView[]; devProcesses: ProcessState[]; prodError?: string; devError?: string };

const failure = (e: unknown) => (e instanceof HttpError ? e.message : "Le serveur ne répond pas pour le moment.");

/**
 * Tous les projets : les sites en ligne et les copies, demandés ensemble. L'un qui échoue n'empêche pas l'autre
 * (`prodError`, `devError`) : les sites gardent alors leurs noms, en état inconnu.
 */
export async function projectsView(): Promise<ProjectsView> {
  const setup = SETUP;
  if (!setup) throw new HttpError(404, "Les projets ne sont pas installés sur ce serveur.");
  const state = (mode: Mode, wanted: boolean): Promise<{ data: Json } | { error: string } | null> =>
    wanted ? must(mode, "etat").then((data) => ({ data }), (e: unknown) => ({ error: failure(e) })) : Promise.resolve(null);
  const [prod, dev] = await Promise.all([state("prod", setup.projects.some((p) => p.prod)), state("dev", setup.projects.some((p) => p.dev))]);
  const list = (r: typeof prod, key: string): unknown[] => (r && "data" in r && Array.isArray(r.data[key]) ? (r.data[key] as unknown[]) : []);
  const processes = (r: typeof prod) => list(r, "processes").slice(0, 100).map(processState).filter((p): p is ProcessState => p !== null);
  const live = processes(prod);
  const devProcesses = processes(dev);
  const copies = new Map<string, DevCopy>();
  for (const c of list(dev, "projects")) if (isObject(c) && typeof c.project === "string") copies.set(c.project, devCopy(c));
  const projects = setup.projects.map((p): ProjectView => {
    const deploy = deploys.get(p.id);
    return {
      id: p.id,
      name: p.name,
      ...(p.repo ? { repo: p.repo } : {}),
      ...(p.prod?.url ? { url: p.prod.url } : {}),
      ...(p.dev?.port ? { devPort: p.dev.port } : {}),
      prod: p.prod
        ? { processes: p.prod.processes.map((name) => ({ ...(live.find((l) => l.name === name) ?? unknownProcess(p.id, name)), project: p.id })), canDeploy: Boolean(p.prod.deploy?.length) }
        : null,
      dev: p.dev ? (copies.get(p.id) ?? null) : null,
      ...(deploy ? { deploy } : {}),
    };
  });
  return {
    profile: setup.profile,
    projects,
    devProcesses,
    ...(prod && "error" in prod ? { prodError: prod.error } : {}),
    ...(dev && "error" in dev ? { devError: dev.error } : {}),
  };
}

function needsCopy(project: Project): void {
  if (!project.dev) throw new HttpError(409, `${project.name} n'a pas de copie de travail sur ce serveur.`, "no_copy");
}

/** Les changements de la copie par rapport à son dernier commit, fichiers nouveaux compris. */
export async function projectDiff(project: Project): Promise<{ files: FileDiff[]; truncated: boolean }> {
  needsCopy(project);
  const r = await must("dev", "diff", [project.id]);
  let total = 0;
  let truncated = r.truncated === true;
  const files = (Array.isArray(r.files) ? r.files : []).slice(0, 2000).flatMap((f): FileDiff[] => {
    const change = fileChange(f);
    if (!change) return [];
    let patch = str((f as Json).patch, MAX_PATCH);
    if (typeof (f as Json).patch === "string" && ((f as Json).patch as string).length > MAX_PATCH) truncated = true;
    if (total + patch.length > MAX_PATCHES) {
      patch = "";
      truncated = true;
    }
    total += patch.length;
    return [{ ...change, binary: (f as Json).binary === true, patch }];
  });
  return { files, truncated };
}

/** Un chemin dans la copie : relatif, sans `..`, sans caractère de contrôle. */
export function validPath(v: unknown): string {
  const ok = typeof v === "string" && v.length > 0 && v.length <= 1000 && !/[\u0000-\u001f\u007f]/.test(v) && !v.startsWith("/") && !v.split("/").some((part) => part === ".." || part === "");
  if (!ok) throw new HttpError(400, "Chemin de fichier invalide.");
  return v as string;
}

/** « Annuler » les changements d'un fichier de la copie (un fichier nouveau est retiré). */
export async function revertFile(project: Project, path: string): Promise<void> {
  needsCopy(project);
  await must("dev", "annuler", [project.id], { path: validPath(path) });
}

/** Le message d'un commit : du texte, 2 000 caractères au plus. */
export function validMessage(v: unknown): string {
  const clean = typeof v === "string" ? v.replace(/\r\n/g, "\n").trim() : "";
  if (!clean || clean.length > 2000 || clean.includes("\u0000")) throw new HttpError(400, "Écris le message du commit (2 000 caractères au plus).");
  return clean;
}

/** Un commit de tout ce qui a changé dans la copie, sur sa branche. */
export async function commitProject(project: Project, message: string): Promise<{ commit: string; subject: string }> {
  needsCopy(project);
  const clean = validMessage(message);
  const r = await must("dev", "committer", [project.id], { message: clean });
  return { commit: str(r.commit, 64), subject: str(r.subject, 300) || clean.split("\n")[0].slice(0, 300) };
}

/** Pousser la branche de la copie vers son dépôt. */
export async function pushProject(project: Project): Promise<{ branch: string; output: string }> {
  needsCopy(project);
  const r = await must("dev", "pousser", [project.id]);
  return { branch: str(r.branch, 200), output: tail(r.output, 20_000) };
}

export type ProcessAction = "start" | "stop" | "restart";
const SCRIPT_ACTIONS: Record<ProcessAction, string> = { start: "demarrer", stop: "arreter", restart: "redemarrer" };

/** Démarrer, arrêter, redémarrer un site en ligne ou un process de la copie. */
export async function processAction(where: Where, action: ProcessAction): Promise<ProcessState> {
  const r = await must(where.mode, SCRIPT_ACTIONS[action], [where.name]);
  return processState(r.process) ?? unknownProcess(where.project.id, where.name);
}

/** Les dernières lignes du journal d'un process (1 à 500). */
export async function processLogs(where: Where, lines: number): Promise<{ out: string; err: string }> {
  const n = Math.min(500, Math.max(1, Math.round(lines) || 200));
  const r = await must(where.mode, "journal", [where.name, String(n)]);
  return { out: tail(r.out, MAX_LOG), err: tail(r.err, MAX_LOG) };
}
