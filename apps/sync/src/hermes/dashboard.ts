/**
 * Le tableau de bord de Hermes (`hermes serve`), avec son jeton (HERMES_SERVE_TOKEN) : le service y fait ce que l'API
 * de Hermes ne fait pas. En HTTP : les fichiers des profils (la mémoire de l'agent pour memory.ts, les comptes rendus des
 * tâches planifiées pour crons.ts, les fichiers donnés pour files.ts), les savoir-faire et leurs catalogues (skills.ts),
 * les tâches planifiées et le fuseau (routines.ts). En JSON-RPC (`/api/ws`) : le coffre (vault.ts) et l'écran (screen.ts).
 *
 * Avec l'API (api.ts), c'est le seul endroit d'Orion Sync qui sait où et comment parler à Hermes. Les requêtes
 * (`serve`, `send`, `rpc`) restent ici : le reste du service passe par les fonctions exportées.
 */
const SERVE = (process.env.HERMES_SERVE_URL ?? "").replace(/\/+$/, "");
const TOKEN = process.env.HERMES_SERVE_TOKEN ?? "";

/** Le tableau de bord a répondu par une erreur : son code (404 : rien à cet endroit). */
export class DashboardError extends Error {
  readonly status: number;
  /** La réponse du tableau de bord, pour le journal du service (jamais montrée à l'utilisateur). */
  readonly detail: string;
  constructor(status: number, path: string, detail = "") {
    super(`Le tableau de bord de Hermes a répondu ${status} (${path.split("?")[0]})`);
    this.status = status;
    this.detail = detail.slice(0, 500);
  }
}

/** HERMES_SERVE_URL et HERMES_SERVE_TOKEN configurés. */
export function dashboardAvailable(): boolean {
  return Boolean(SERVE && TOKEN);
}

async function serve(path: string): Promise<Response> {
  return send("GET", path);
}

/** Une requête qui change quelque chose (`body` en JSON). Une réponse en erreur lève une `DashboardError`. */
async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const res = await fetch(SERVE + path, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new DashboardError(res.status, path, await res.text().catch(() => ""));
  return res;
}

/** Le dossier de Hermes de chaque profil ('' : celui par défaut), d'après le tableau de bord. */
const homes = new Map<string, string>();

/** Les profils dédiés que le tableau de bord connaît (leurs noms), sans celui par défaut. */
export async function profileNames(): Promise<string[]> {
  const { profiles = [] } = (await serve("/api/profiles").then((r) => r.json())) as { profiles?: { name?: string; is_default?: boolean }[] };
  return profiles.filter((p) => !p.is_default && p.name).map((p) => p.name!);
}

async function homeOf(profile: string): Promise<string> {
  const known = homes.get(profile);
  if (known) return known;
  const { profiles = [] } = (await serve("/api/profiles").then((r) => r.json())) as { profiles?: { name?: string; path?: string; is_default?: boolean }[] };
  for (const p of profiles) if (p.path) homes.set(p.is_default ? "" : (p.name ?? ""), p.path.replace(/\/+$/, ""));
  const home = homes.get(profile);
  if (!home) throw new Error(`Profil « ${profile || "default"} » inconnu du tableau de bord de Hermes.`);
  return home;
}

// ---------------------------------------------------------------- Les fichiers des profils

/** Le dossier de la mémoire d'un profil ('' : l'agent par défaut), avec MEMORY.md et USER.md. Profil inconnu : une `Error`. */
export async function memoryDir(profile: string): Promise<string> {
  return `${await homeOf(profile)}/memories`;
}

/** Le dossier des comptes rendus d'une tâche planifiée, un par passage. */
export async function cronOutputDir(profile: string, jobId: string): Promise<string> {
  return `${await homeOf(profile)}/cron/output/${jobId}`;
}

/** `path`, et `profile` pour un fichier d'un profil dédié. */
const fsQuery = (path: string, profile?: string) => `path=${encodeURIComponent(path)}${profile ? `&profile=${encodeURIComponent(profile)}` : ""}`;

/** Le texte d'un fichier. Un fichier qui n'existe pas lève une `DashboardError` 404. */
export async function readText(path: string, profile?: string): Promise<string> {
  return serve(`/api/fs/download?${fsQuery(path, profile)}`).then((r) => r.text());
}

/** Ce que contient un dossier. */
export async function listDir(path: string, profile?: string): Promise<{ name?: string; isDirectory?: boolean }[]> {
  const listed = (await serve(`/api/fs/list?${fsQuery(path, profile)}`).then((r) => r.json())) as { entries?: { name?: string; isDirectory?: boolean }[] };
  return listed.entries ?? [];
}

/**
 * Un fichier à transmettre tel quel (files.ts) : la réponse du tableau de bord, quel que soit son code. 2 minutes au
 * plus pour répondre ; le contenu, lui, peut prendre plus longtemps (un gros fichier, une connexion lente) : `signal`
 * l'arrête (l'app est partie). Lève une erreur s'il ne répond pas.
 */
export async function download(path: string, profile?: string, signal?: AbortSignal): Promise<Response> {
  const query = new URLSearchParams({ path, ...(profile ? { profile } : {}) });
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error("Le tableau de bord ne répond pas.")), 120_000);
  signal?.addEventListener("abort", () => abort.abort(signal.reason), { once: true });
  try {
    return await fetch(`${SERVE}/api/fs/download?${query}`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: abort.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- Les savoir-faire (skills.ts)

/** Un savoir-faire du serveur, tel que Hermes le rend. */
export type HermesSkill = { name?: unknown; description?: unknown; category?: unknown; enabled?: unknown; provenance?: unknown };
/** Un savoir-faire d'un catalogue, tel que Hermes le rend. */
export type HubMeta = { name?: string; description?: string; source?: string; identifier?: string; trust_level?: string; category?: string; installed?: boolean };
/** La vérification d'un savoir-faire d'un catalogue. */
export type SkillScan = { policy?: string; findings?: { severity?: string; description?: string }[] };
/** Une installation ou une désinstallation en cours. */
export type ActionStatus = { running?: boolean; exit_code?: number | null; lines?: string[] };

/** Les savoir-faire du serveur, tels quels (rien ne garantit une liste). */
export async function listSkills(): Promise<HermesSkill[]> {
  return (await serve("/api/skills").then((r) => r.json())) as HermesSkill[];
}

/** Le savoir-faire écrit pour l'utilisateur (`content` : son SKILL.md). */
export async function addSkill(name: string, content: string, category: string): Promise<void> {
  await send("POST", "/api/skills", { name, content, category });
}

/** Le SKILL.md d'un savoir-faire, et son chemin sur le serveur. */
export async function skillContent(name: string): Promise<{ content?: string; path?: string }> {
  return (await serve(`/api/skills/content?name=${encodeURIComponent(name)}`).then((r) => r.json())) as { content?: string; path?: string };
}

export async function writeSkillContent(name: string, content: string): Promise<void> {
  await send("PUT", "/api/skills/content", { name, content });
}

/** Archive un savoir-faire écrit pour l'utilisateur (`hermes curator restore` le rend). `ok` false : il est épinglé. */
export async function archiveSkill(name: string): Promise<{ ok?: boolean; message?: string }> {
  return (await send("DELETE", "/api/learning/node", { id: name }).then((r) => r.json())) as { ok?: boolean; message?: string };
}

/** Tout le catalogue officiel de Nous. */
export async function hubOfficial(): Promise<HubMeta[]> {
  const { skills = [] } = (await serve("/api/skills/hub/official").then((r) => r.json())) as { skills?: HubMeta[] };
  return skills;
}

/** Une recherche dans tous les catalogues (20 résultats au plus), et les identifiants déjà installés. */
export async function hubSearch(q: string): Promise<{ results: HubMeta[]; installed: Set<string> }> {
  const data = (await serve(`/api/skills/hub/search?q=${encodeURIComponent(q)}&limit=20`).then((r) => r.json())) as { results?: HubMeta[]; installed?: Record<string, unknown> };
  return { results: data.results ?? [], installed: new Set(Object.keys(data.installed ?? {})) };
}

export async function hubScan(id: string): Promise<SkillScan> {
  return (await serve(`/api/skills/hub/scan?identifier=${encodeURIComponent(id)}`).then((r) => r.json())) as SkillScan;
}

/** L'aperçu d'un savoir-faire d'un catalogue : son SKILL.md et la liste de ses fichiers. */
export async function hubPreview(id: string): Promise<HubMeta & { skill_md?: string; files?: string[] }> {
  return (await serve(`/api/skills/hub/preview?identifier=${encodeURIComponent(id)}`).then((r) => r.json())) as HubMeta & { skill_md?: string; files?: string[] };
}

/** Lance l'installation d'un savoir-faire d'un catalogue. `name` : l'action à suivre avec `actionStatus`. */
export async function hubInstall(id: string): Promise<{ name?: string }> {
  return (await send("POST", "/api/skills/hub/install", { identifier: id }).then((r) => r.json())) as { name?: string };
}

/** Lance la désinstallation d'un savoir-faire d'un catalogue. `name` : l'action à suivre avec `actionStatus`. */
export async function hubUninstall(name: string): Promise<{ name?: string }> {
  return (await send("POST", "/api/skills/hub/uninstall", { name }).then((r) => r.json())) as { name?: string };
}

/**
 * Lance la mise à jour des savoir-faire des catalogues (`hermes skills update`) : TOUS ceux dont le catalogue a une
 * version différente, d'un coup (la route ne prend pas de nom), sans redemander l'accord pour ce que la vérification
 * trouve à redire (Hermes force la réinstallation ; seul un verdict dangereux d'une source communautaire l'arrête).
 * C'est au service de vérifier avant (skills.ts, `applyUpdates`). `name` : l'action à suivre avec `actionStatus`.
 */
export async function hubUpdate(): Promise<{ name?: string }> {
  return (await send("POST", "/api/skills/hub/update", {}).then((r) => r.json())) as { name?: string };
}

/** Un savoir-faire installé depuis un catalogue : son identifiant au catalogue, son dossier, ses fichiers. */
export type HubInstalled = { name: string; identifier: string; dir: string; files: string[] };

/**
 * Les savoir-faire de l'agent par défaut installés depuis un catalogue, d'après le registre que Hermes tient en les
 * installant (`skills/.hub/lock.json`). Le tableau de bord n'a pas de route qui dise lesquels ont une mise à jour, ni
 * qui donne leurs fichiers : le service le lit comme un fichier. Pas de registre (rien d'installé) : une liste vide.
 */
export async function hubInstalled(): Promise<HubInstalled[]> {
  const skills = `${await homeOf("")}/skills`;
  let text: string;
  try {
    text = await readText(`${skills}/.hub/lock.json`);
  } catch (e) {
    if (e instanceof DashboardError && e.status === 404) return [];
    throw e;
  }
  const { installed = {} } = JSON.parse(text) as { installed?: Record<string, { identifier?: unknown; install_path?: unknown; files?: unknown }> };
  return Object.entries(installed ?? {}).flatMap(([name, entry]) => {
    const path = typeof entry?.install_path === "string" ? entry.install_path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "") : "";
    // Un chemin qui sortirait du dossier des savoir-faire n'est pas lu.
    if (typeof entry?.identifier !== "string" || !entry.identifier || !path || path.split("/").includes("..")) return [];
    const files = Array.isArray(entry.files) ? entry.files.filter((f): f is string => typeof f === "string") : [];
    return [{ name, identifier: entry.identifier, dir: `${skills}/${path}`, files }];
  });
}

/** Où en est une installation ou une désinstallation, avec ses 40 dernières lignes. */
export async function actionStatus(name: string): Promise<ActionStatus> {
  return (await serve(`/api/actions/${encodeURIComponent(name)}/status?lines=40`).then((r) => r.json())) as ActionStatus;
}

// ---------------------------------------------------------------- Les tâches planifiées et le fuseau (routines.ts)

/** Une tâche planifiée, telle que le tableau de bord la rend. */
export type CronJobDetail = {
  id: string;
  name?: string | null;
  prompt?: string | null;
  schedule?: { kind?: string; expr?: string; minutes?: number; run_at?: string } | null;
  enabled?: boolean;
  state?: string | null;
  next_run_at?: string | null;
  last_run_at?: string | null;
  last_status?: string | null;
  failure_streak?: number | null;
  repeat?: { times?: number | null; completed?: number | null } | null;
  script?: string | null;
  no_agent?: boolean | null;
  created_at?: string | null;
  profile_name?: string | null;
  is_default_profile?: boolean | null;
};

/** Un passage d'une tâche planifiée. */
export type CronRun = { id?: string; source?: string; started_at?: number; preview?: string | null };

const scope = (profile: string) => (profile ? `?profile=${encodeURIComponent(profile)}` : "");

/** Une requête, et sa réponse en JSON (`{}` si elle est vide). */
async function sendJson<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await send(method, path, body);
  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}

/** Les tâches planifiées de tous les profils. */
export async function cronJobs(): Promise<CronJobDetail[]> {
  const jobs = (await serve("/api/cron/jobs").then((r) => r.json())) as CronJobDetail[] | { jobs?: CronJobDetail[] };
  return Array.isArray(jobs) ? jobs : (jobs.jobs ?? []);
}

/** Une tâche planifiée d'un profil ('' : l'agent par défaut). Sans `id` : rien de lisible. */
export async function cronJob(profile: string, jobId: string): Promise<CronJobDetail> {
  const res = (await serve(`/api/cron/jobs/${encodeURIComponent(jobId)}${scope(profile)}`).then((r) => r.json())) as CronJobDetail | { job?: CronJobDetail };
  return "job" in res && res.job ? res.job : (res as CronJobDetail);
}

/**
 * Crée une tâche planifiée (`schedule` : un horaire que Hermes lit). Son résultat ne part nulle part (`deliver` local) :
 * c'est le service qui le ramène dans sa conversation (crons.ts). Undefined : Hermes ne l'a pas rendue.
 */
export async function createCronJob(profile: string, job: { name: string; prompt: string; schedule: string }): Promise<CronJobDetail | undefined> {
  const created = await sendJson<{ job?: CronJobDetail } & Partial<CronJobDetail>>("POST", `/api/cron/jobs${scope(profile)}`, { ...job, deliver: "local" });
  return created.job ?? (created.id ? (created as CronJobDetail) : undefined);
}

/** Change le nom, la consigne ou l'horaire d'une tâche. */
export async function updateCronJob(profile: string, jobId: string, updates: Record<string, unknown>): Promise<void> {
  await sendJson("PUT", `/api/cron/jobs/${encodeURIComponent(jobId)}${scope(profile)}`, { updates });
}

export async function pauseCronJob(profile: string, jobId: string): Promise<void> {
  await sendJson("POST", `/api/cron/jobs/${encodeURIComponent(jobId)}/pause${scope(profile)}`);
}

export async function resumeCronJob(profile: string, jobId: string): Promise<void> {
  await sendJson("POST", `/api/cron/jobs/${encodeURIComponent(jobId)}/resume${scope(profile)}`);
}

/** Lance la tâche tout de suite. */
export async function triggerCronJob(profile: string, jobId: string): Promise<void> {
  await sendJson("POST", `/api/cron/jobs/${encodeURIComponent(jobId)}/trigger${scope(profile)}`);
}

export async function deleteCronJob(profile: string, jobId: string): Promise<void> {
  await sendJson("DELETE", `/api/cron/jobs/${encodeURIComponent(jobId)}${scope(profile)}`);
}

/** Les 10 derniers passages d'une tâche. */
export async function cronJobRuns(profile: string, jobId: string): Promise<CronRun[]> {
  const res =
    (await sendJson<{ runs?: CronRun[] }>("GET", `/api/cron/jobs/${encodeURIComponent(jobId)}/runs?limit=10${profile ? `&profile=${encodeURIComponent(profile)}` : ""}`)) ??
    { runs: [] };
  return res.runs ?? [];
}

/** Le fuseau où Hermes lit les heures de ce profil, ou null (celui du serveur). */
export async function configuredZone(profile: string): Promise<string | null> {
  const config = (await serve(`/api/config${scope(profile)}`).then((r) => r.json())) as { timezone?: unknown };
  return typeof config.timezone === "string" && config.timezone ? config.timezone : null;
}

/** Écrit le fuseau dans la configuration du profil. Hermes ne le lit qu'au démarrage (`restartGateway`). */
export async function setConfiguredZone(profile: string, zone: string): Promise<void> {
  await send("PUT", `/api/config${scope(profile)}`, { config: { timezone: zone } });
}

/**
 * Le gateway de ce profil fait-il tourner quelque chose : une réponse (des apps, de Discord…), une tâche planifiée, une
 * sous-tâche en arrière-plan ? (`gateway_busy` de `GET /api/status` : ce que Hermes compte avant de s'arrêter.)
 */
export async function gatewayBusy(profile: string): Promise<boolean> {
  const status = (await serve(`/api/status${scope(profile)}`).then((r) => r.json())) as { gateway_busy?: unknown };
  return status.gateway_busy === true;
}

/**
 * Redémarre tout de suite le gateway d'un profil, qui lance ses tâches planifiées. C'est le redémarrage forcé de Hermes
 * (`hermes gateway restart --interrupt`) : ce qui tourne est coupé. À n'appeler que quand `gatewayBusy` dit non.
 */
export async function restartGateway(profile: string): Promise<void> {
  await send("POST", `/api/gateway/restart${scope(profile)}`);
}

// ---------------------------------------------------------------- JSON-RPC (`/api/ws`)

/**
 * Une méthode JSON-RPC du tableau de bord n'a pas abouti. `kind` dit comment : il ne répond pas (`unreachable`), la
 * connexion s'est coupée en route (`closed`), pas de réponse à temps (`timeout`), ou Hermes a répondu par une erreur
 * (`refused`, avec son `code` JSON-RPC, son `reason` éventuel et son message).
 */
export class RpcError extends Error {
  readonly kind: "unreachable" | "closed" | "timeout" | "refused";
  readonly code: number | undefined;
  readonly reason: string | undefined;
  constructor(kind: RpcError["kind"], message = "", code?: number, reason?: string) {
    super(message);
    this.kind = kind;
    this.code = code;
    this.reason = reason;
  }
}

let socket: WebSocket | null = null;
let opening: Promise<WebSocket> | null = null;
let nextId = 0;
const waiting = new Map<number, { resolve: (result: unknown) => void; reject: (e: Error) => void }>();

/** Une seule connexion, ouverte au premier appel et rouverte après une coupure. */
function connect(): Promise<WebSocket> {
  if (!dashboardAvailable()) return Promise.reject(new RpcError("unreachable"));
  if (socket) return Promise.resolve(socket);
  opening ??= new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`${SERVE.replace(/^http/, "ws")}/api/ws?token=${encodeURIComponent(TOKEN)}`);
    ws.addEventListener("open", () => {
      socket = ws;
      opening = null;
      resolve(ws);
    });
    // Les événements de Hermes (display.lease…) n'ont pas d'`id` : ceux qui s'y intéressent relisent l'état eux-mêmes.
    ws.addEventListener("message", (e) => settle(String(e.data)));
    ws.addEventListener("close", () => {
      if (socket === ws) socket = null;
      else {
        opening = null;
        reject(new RpcError("unreachable"));
      }
      for (const w of waiting.values()) w.reject(new RpcError("closed"));
      waiting.clear();
    });
  });
  return opening;
}

/**
 * Appelle une méthode du tableau de bord. Les paramètres ne vont que dans la trame envoyée : jamais dans une erreur ni
 * dans le journal (le coffre y passe des mots de passe).
 */
async function rpc<T = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
  const ws = await connect();
  const id = ++nextId;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new RpcError("timeout"));
    }, timeoutMs);
    waiting.set(id, {
      resolve: (result) => {
        clearTimeout(timer);
        resolve(result as T);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  });
}

type RpcReply = { id?: unknown; result?: unknown; error?: { code?: number; message?: string; data?: { code?: string } } };

function settle(raw: string): void {
  let reply: RpcReply;
  try {
    reply = JSON.parse(raw) as RpcReply;
  } catch {
    return;
  }
  const w = typeof reply.id === "number" ? waiting.get(reply.id) : undefined;
  if (!w) return;
  waiting.delete(reply.id as number);
  if (!reply.error) return w.resolve(reply.result);
  w.reject(new RpcError("refused", reply.error.message ?? "", reply.error.code, reply.error.data?.code));
}

// ---------------------------------------------------------------- Le coffre (vault.ts)

/** Un élément du coffre, tel que Hermes le rend (`VaultItemMeta`, plus `backend`) : jamais le secret. */
export type VaultItem = { id?: string; kind?: string; label?: string; origin?: string | null; created_at?: string; identifier?: string | null; backend?: string };

/** Les sources du coffre. Sert à savoir s'il est là : un Hermes trop ancien refuse la méthode. */
export async function vaultSources(): Promise<void> {
  await rpc("vault.sources");
}

export async function vaultItems(): Promise<VaultItem[]> {
  const { items = [] } = await rpc<{ items?: VaultItem[] }>("vault.list");
  return items;
}

/** Range une connexion. Le secret ne va que dans la trame envoyée (voir `rpc`). Renvoie son identifiant. */
export async function vaultAddLogin(label: string, origin: string, secret: { identifier_type: string; identifier: string; password: string }): Promise<string> {
  const { id } = await rpc<{ id: string }>("vault.add", { kind: "login", label, origin, secret });
  return id;
}

/**
 * Range une adresse (`secret` : les champs de Hermes, `ADDRESS_FIELDS` de agent/vault_store.py), liée au site où elle sera
 * remplie. Comme pour une connexion, le contenu ne va que dans la trame envoyée. Renvoie son identifiant.
 */
export async function vaultAddAddress(label: string, origin: string, secret: Record<string, string>): Promise<string> {
  const { id } = await rpc<{ id: string }>("vault.add", { kind: "address", label, origin, secret });
  return id;
}

/** Retire un élément. Faux s'il n'y était plus. */
export async function vaultRemove(id: string): Promise<boolean> {
  const { removed } = await rpc<{ removed?: boolean }>("vault.remove", { id });
  return Boolean(removed);
}

// ---------------------------------------------------------------- L'écran de l'agent (screen.ts)

/** L'état de l'écran : allumé, ce qui l'empêche de l'être, et qui a la main (l'empreinte du spectateur humain). */
export type DisplayStatus = { running?: boolean; blocker?: string | null; lease?: { holder?: string; viewer_hash?: string | null } };

export function displayStatus(): Promise<DisplayStatus> {
  return rpc<DisplayStatus>("display.status");
}

export async function startDisplay(): Promise<void> {
  await rpc("display.start");
}

/** Un ticket pour regarder l'écran, et le spectateur créé pour cette connexion (ou celui donné). */
export function observeDisplay(viewer?: string): Promise<DisplayStatus & { ticket: string; viewer_id: string }> {
  return rpc<DisplayStatus & { ticket: string; viewer_id: string }>("display.observe", viewer ? { viewer_id: viewer } : {});
}

/** Le spectateur prend la main : l'agent n'a plus ses outils d'écran ni de navigateur. */
export async function takeDisplay(viewer: string): Promise<void> {
  await rpc("display.lease.acquire", { viewer_id: viewer, reason: "Orion" });
}

/** Le spectateur rend la main. Un spectateur que Hermes ne reconnaît pas : `RpcError` avec `reason` viewer_mismatch. */
export async function releaseDisplay(viewer: string): Promise<void> {
  await rpc("display.lease.release", { viewer_id: viewer });
}

/** Rend la main à l'agent, quel que soit le spectateur qui l'a. */
export async function forceReleaseDisplay(): Promise<void> {
  await rpc("display.lease.release", { force: true });
}
