/**
 * Les projets du serveur et l'agent Dev (fonction « projects » d'Orion Sync) : ce que l'app en lit et en dit, sans
 * réseau ni Electron, pour la page Projets, la carte ```orion-changes``` d'une réponse et leurs tests.
 *
 * - Ce que le service renvoie est relu ici (`projectsOf`, `diffOf`, `deployOf`) : un champ manquant ou d'une autre forme
 *   ne casse pas l'écran.
 * - Les phrases : l'état d'un processus (« En erreur · 12 redémarrages »), d'une copie de travail (« 2 commits pas
 *   poussés »), de ses fichiers (« 3 fichiers modifiés · +42 −7 »).
 * - Un patch unifié découpé en lignes, avec leur numéro dans l'ancien et dans le nouveau fichier (`patchLines`).
 * - La fiche de l'agent Dev, créé d'un clic depuis la page (`devAgentInput`).
 */
import type { AgentInput, DeployStep, Project, ProjectCopy, ProjectDeploy, ProjectDiff, ProjectDiffFile, ProjectFile, ProjectFileStatus, ProjectProcess, ProjectsState, ProcessStatus } from "./types";
import { freeName } from "./teams";

/** Le profil Hermes de l'agent Dev, tant que le service ne l'a pas dit (son contrat le nomme ainsi). */
export const DEV_PROFILE = "dev";

type Json = Record<string, unknown>;

const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

// ---------------------------------------------------------------- Ce que le service renvoie

const STATUSES = new Set<ProcessStatus>(["online", "stopped", "errored", "launching", "stopping", "unknown"]);
const FILE_STATUSES = new Set<ProjectFileStatus>(["M", "A", "D", "R", "?"]);

function processOf(raw: unknown): ProjectProcess | null {
  const p = obj(raw);
  const name = str(p.name);
  if (!name) return null;
  const status = STATUSES.has(p.status as ProcessStatus) ? (p.status as ProcessStatus) : "unknown";
  const since = typeof p.since === "number" && Number.isFinite(p.since) && p.since > 0 ? p.since : null;
  return { project: str(p.project) || null, name, status, restarts: num(p.restarts), since, cpu: num(p.cpu), memory: num(p.memory) };
}

function fileOf(raw: unknown): ProjectFile | null {
  const f = obj(raw);
  const path = str(f.path);
  if (!path) return null;
  const status = FILE_STATUSES.has(f.status as ProjectFileStatus) ? (f.status as ProjectFileStatus) : "M";
  return { path, status, added: num(f.added), removed: num(f.removed) };
}

function copyOf(raw: unknown): ProjectCopy | null {
  if (!raw || typeof raw !== "object") return null;
  const d = obj(raw);
  const files = arr(d.files).map(fileOf).filter((f): f is ProjectFile => f !== null);
  return { branch: str(d.branch), head: str(d.head), ahead: num(d.ahead), behind: num(d.behind), files };
}

const DEPLOY_STATES = new Set<ProjectDeploy["state"]>(["running", "done", "failed"]);

/** Une mise en ligne (`project.deploy`, ou la réponse de `POST …/deploy`) ; null si elle ne dit rien de lisible. */
export function deployOf(raw: unknown): ProjectDeploy | null {
  const d = obj(raw);
  if (!DEPLOY_STATES.has(d.state as ProjectDeploy["state"])) return null;
  const by = str(d.by);
  const error = str(d.error);
  return {
    state: d.state as ProjectDeploy["state"],
    startedAt: num(d.startedAt),
    ...(by ? { by } : {}),
    ...(Array.isArray(d.steps) ? { steps: stepsOf(d) } : {}),
    ...(error ? { error } : {}),
  };
}

function projectOf(raw: unknown): Project | null {
  const p = obj(raw);
  const id = str(p.id);
  if (!id) return null;
  const prod = p.prod && typeof p.prod === "object" ? obj(p.prod) : null;
  const url = str(p.url);
  const repo = str(p.repo);
  const deploy = deployOf(p.deploy);
  return {
    id,
    name: str(p.name) || id,
    ...(repo ? { repo } : {}),
    ...(/^https?:\/\//i.test(url) ? { url } : {}),
    ...(num(p.devPort) > 0 ? { devPort: num(p.devPort) } : {}),
    prod: prod ? { processes: arr(prod.processes).map(processOf).filter((x): x is ProjectProcess => x !== null), canDeploy: prod.canDeploy === true } : null,
    dev: copyOf(p.dev),
    ...(deploy ? { deploy } : {}),
  };
}

/** `GET /orion/v1/projects`, relu. */
export function projectsOf(raw: unknown): ProjectsState {
  const data = obj(raw);
  const prodError = str(data.prodError);
  const devError = str(data.devError);
  return {
    profile: str(data.profile) || DEV_PROFILE,
    projects: arr(data.projects).map(projectOf).filter((p): p is Project => p !== null),
    devProcesses: arr(data.devProcesses).map(processOf).filter((p): p is ProjectProcess => p !== null),
    ...(prodError ? { prodError } : {}),
    ...(devError ? { devError } : {}),
  };
}

/**
 * Les processus que le service laisse piloter pour un projet (démarrer, arrêter, redémarrer, lire le journal) : ceux de
 * son site en ligne, et ses copies de travail nommées `<id>-dev` ou `<id>-dev-…`. Les autres se montrent seulement.
 */
export function processAllowed(project: Pick<Project, "id" | "prod">, name: string): boolean {
  if (project.prod?.processes.some((p) => p.name === name)) return true;
  return name === `${project.id}-dev` || name.startsWith(`${project.id}-dev-`);
}

/** `GET /orion/v1/projects/:id/diff`, relu. */
export function diffOf(raw: unknown): ProjectDiff {
  const data = obj(raw);
  const files = arr(data.files).flatMap((x): ProjectDiffFile[] => {
    const file = fileOf(x);
    return file ? [{ ...file, binary: obj(x).binary === true, patch: str(obj(x).patch) }] : [];
  });
  return { files, truncated: data.truncated === true };
}

/** Les étapes d'une mise en ligne, relues ; une étape sans code compte comme un échec. */
export function stepsOf(raw: unknown): DeployStep[] {
  return arr(obj(raw).steps).map((s) => ({ command: str(obj(s).command), code: typeof obj(s).code === "number" ? num(obj(s).code) : 1, output: str(obj(s).output) }));
}

// ---------------------------------------------------------------- Les phrases

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

/** « En ligne », « Arrêté », « En erreur · 12 redémarrages ». */
export function processWords(p: Pick<ProjectProcess, "status" | "restarts">): string {
  switch (p.status) {
    case "online":
      return "En ligne";
    case "stopped":
      return "Arrêté";
    case "errored":
      return p.restarts > 0 ? `En erreur · ${plural(p.restarts, "redémarrage", "redémarrages")}` : "En erreur";
    case "launching":
      return "Démarre…";
    case "stopping":
      return "S'arrête…";
    default:
      return "État inconnu";
  }
}

/** « à jour », « 2 commits pas poussés », « 3 commits à récupérer ». */
export function copyWords(dev: Pick<ProjectCopy, "ahead" | "behind">): string {
  if (dev.ahead <= 0 && dev.behind <= 0) return "à jour";
  const parts: string[] = [];
  if (dev.ahead > 0) parts.push(plural(dev.ahead, "commit pas poussé", "commits pas poussés"));
  if (dev.behind > 0) parts.push(dev.ahead > 0 ? `${dev.behind} à récupérer` : plural(dev.behind, "commit à récupérer", "commits à récupérer"));
  return parts.join(" · ");
}

/** Les lignes ajoutées et retirées, tous fichiers confondus. */
export function totals(files: readonly Pick<ProjectFile, "added" | "removed">[]): { added: number; removed: number } {
  return files.reduce((t, f) => ({ added: t.added + f.added, removed: t.removed + f.removed }), { added: 0, removed: 0 });
}

/** « +42 −7 » (un vrai signe moins). */
export function lineCounts(files: readonly Pick<ProjectFile, "added" | "removed">[]): string {
  const { added, removed } = totals(files);
  return `+${added} −${removed}`;
}

/** « 3 fichiers modifiés · +42 −7 ». */
export function filesWords(files: readonly ProjectFile[]): string {
  if (files.length === 0) return "Aucun fichier modifié";
  return `${plural(files.length, "fichier modifié", "fichiers modifiés")} · ${lineCounts(files)}`;
}

/** Le titre de la carte d'une réponse : « Changements · Buy House · 3 fichiers · +42 −7 ». */
export function changesTitle(name: string, files: readonly ProjectFile[]): string {
  return `Changements · ${name} · ${plural(files.length, "fichier", "fichiers")} · ${lineCounts(files)}`;
}

/** Ce que veut dire chaque lettre de git, pour un fichier. */
export const FILE_WORDS: Record<ProjectFileStatus, string> = { M: "Modifié", A: "Ajouté", D: "Supprimé", R: "Renommé", "?": "Nouveau" };

/** Une mise en ligne réussie : le service la dit finie, et toutes ses étapes ont fini sans erreur. */
export function deployed(deploy: Pick<ProjectDeploy, "state" | "steps">): boolean {
  return deploy.state === "done" && (deploy.steps ?? []).every((s) => s.code === 0);
}

/** « · lancée par toi » : le service dit « user » ou « agent », jamais à montrer tels quels. */
function deployBy(by: string | undefined): string {
  if (!by) return "";
  return ` · lancée par ${by === "user" ? "toi" : by === "agent" ? "l'agent Dev" : by}`;
}

/**
 * Où en est une mise en ligne, en une phrase : « Mise en ligne en cours · lancée par toi », « Buy House est en ligne :
 * toutes les étapes ont réussi. », ou l'erreur du serveur, déjà une phrase (« L'étape « git pull » a échoué : … »).
 */
export function deployWords(name: string, deploy: ProjectDeploy): string {
  const by = deployBy(deploy.by);
  if (deploy.state === "running") return `Mise en ligne en cours${by}`;
  if (deployed(deploy)) return `${name} est en ligne : toutes les étapes ont réussi${by}.`;
  const failed = deploy.steps?.find((s) => s.code !== 0);
  if (deploy.error) return `${deploy.error.replace(/[.\s]+$/, "")}${by}.`;
  return failed ? `La mise en ligne s'est arrêtée sur « ${failed.command} »${by}.` : `La mise en ligne n'a pas abouti${by}.`;
}

/** Les pannes qu'on sait reconnaître dans ce qu'une étape a écrit, de la plus parlante à la plus vague. */
const STEP_REASONS: [RegExp, string][] = [
  [/could not read Username|Authentication failed|Permission denied \(publickey\)|Repository not found/i, "Le serveur n'a pas pu se connecter à GitHub pour récupérer le code."],
  [/would be overwritten by (merge|checkout)|commit your changes or stash them/i, "Des fichiers changés à la main sur le serveur bloquent la récupération du code : il faut d'abord les committer ou les mettre de côté."],
  [/Not possible to fast-forward|have diverged|divergent branches/i, "Le serveur a des commits que GitHub n'a pas : la récupération du code ne peut pas avancer toute seule."],
  [/No space left on device|ENOSPC/i, "Le disque du serveur est plein."],
  [/command not found|: not found$/im, "Une commande de cette étape n'existe pas sur le serveur."],
];

/** Pourquoi une étape a échoué, en mots, quand sa sortie le dit clairement ; null sinon (sa sortie reste à lire). */
export function stepReason(step: DeployStep): string | null {
  if (step.code === 0) return null;
  return STEP_REASONS.find(([pattern]) => pattern.test(step.output))?.[1] ?? null;
}

// ---------------------------------------------------------------- Le bloc d'une réponse

/**
 * Le bloc ```orion-changes``` qu'écrit l'agent Dev à la fin d'une réponse : {"projet": "<id>"}. `pending` : encore en
 * cours d'écriture ; null : il ne dit rien de valable.
 */
export function changesBlock(json: string): { project: string } | "pending" | null {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return json.trim().startsWith("{") && !json.trim().endsWith("}") ? "pending" : null;
  }
  const id = str(obj(data).projet) || str(obj(data).project);
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) ? { project: id } : null;
}

// ---------------------------------------------------------------- Le diff

/** Une ligne d'un patch : un en-tête de bloc (`hunk`), du contexte, un ajout, un retrait, ou une note de git. */
export type PatchLine = { kind: "hunk" | "context" | "add" | "del" | "note"; text: string; old: number | null; new: number | null };

/**
 * Un patch unifié (celui de `git diff` pour un fichier) en lignes numérotées : chaque bloc `@@ -a,b +c,d @@` repart de
 * ses numéros ; le contexte avance des deux côtés, un retrait seulement à gauche, un ajout seulement à droite. L'en-tête
 * du fichier (`diff --git`, `index`, `---`, `+++`) n'est pas repris.
 */
export function patchLines(patch: string): PatchLine[] {
  const out: PatchLine[] = [];
  let left = 0;
  let right = 0;
  let inHunk = false;
  for (const raw of patch.replace(/\r\n/g, "\n").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      left = Number(hunk[1]);
      right = Number(hunk[2]);
      inHunk = true;
      out.push({ kind: "hunk", text: raw, old: null, new: null });
    } else if (!inHunk || raw === "") {
      // L'en-tête du fichier, ou la fin du texte.
    } else if (raw.startsWith("+")) {
      out.push({ kind: "add", text: raw.slice(1), old: null, new: right++ });
    } else if (raw.startsWith("-")) {
      out.push({ kind: "del", text: raw.slice(1), old: left++, new: null });
    } else if (raw.startsWith(" ")) {
      out.push({ kind: "context", text: raw.slice(1), old: left++, new: right++ });
    } else if (raw.startsWith("\\")) {
      out.push({ kind: "note", text: "Pas de retour à la ligne à la fin du fichier", old: null, new: null });
    } else {
      // Un autre fichier commence (`diff --git …`) : son en-tête n'est pas repris.
      inHunk = false;
    }
  }
  return out;
}

// ---------------------------------------------------------------- L'agent Dev

/** Sa fiche : un rôle d'une ligne et une mission courte, comme les agents des équipes prêtes. */
export const DEV_AGENT = {
  name: "Dev",
  role: "Code sur tes projets : il lit, change, teste, puis te montre ce qu'il a fait.",
  instructions:
    "Tu t'occupes des projets de code de l'utilisateur, sur son serveur. Tu corriges ce qui ne marche pas et tu ajoutes ce qu'il demande, par petites touches, en suivant la façon de faire de chaque projet. Tu lances les tests et le build avant de lui répondre, et tu lui montres tes changements pour qu'il les relise. Tu ne pousses rien et tu ne mets rien en ligne sans qu'il te le demande.",
  color: "green",
} as const;

/** L'agent Dev, sur le profil des projets : la clé est déjà sur le serveur, la fiche n'en donne pas. « Dev 2 » si « Dev » est pris. */
export function devAgentInput(profile: string, taken: (name: string) => boolean): AgentInput {
  return { name: freeName(DEV_AGENT.name, taken, 32), role: DEV_AGENT.role, instructions: DEV_AGENT.instructions, color: DEV_AGENT.color, engine: { profile } };
}
