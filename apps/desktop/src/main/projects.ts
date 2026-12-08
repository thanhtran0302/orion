/**
 * Les projets de ton serveur et l'agent Dev (fonction « projects » d'Orion Sync, apps/sync) : un utilisateur `dev` y
 * garde une copie git de chaque projet, où code l'agent Dev (son profil Hermes, `dev`), et les sites en ligne tournent
 * sous PM2. L'app lit leur état et agit pour toi, toujours par le service, avec la clé de cet appareil :
 *
 * - `GET /projects` : chaque projet, son site en ligne (ses processus, s'il sait se mettre en ligne) et la copie de
 *   travail (sa branche, ce qui n'est pas poussé, les fichiers changés), et les copies de travail qui tournent ;
 * - `GET /projects/:id/diff`, `POST …/revert`, `…/commit`, `…/push` ;
 * - `POST …/deploy` : le service lance la mise en ligne et répond tout de suite (une seule à la fois par projet) ; son
 *   avancement et son résultat arrivent avec `GET /projects` (`project.deploy`), que l'interface relit pendant ce temps ;
 * - `POST /projects/:id/processes/:name/:action` (démarrer, arrêter, redémarrer), `GET …/logs`.
 *
 * Rien n'est gardé sur l'appareil : la page Projets et la carte ```orion-changes``` relisent l'état quand elles
 * s'affichent. Ce que l'agent Dev fait sur un site en ligne (redémarrer, mettre en ligne) passe par les cartes d'accès
 * habituelles (AccessCards.tsx). Sans la fonction « projects », rien de tout ça.
 */
import type { ProcessAction, ProjectDeploy, ProjectDiff, ProjectsState } from "../shared/types";
import { DEV_PROFILE, deployOf, diffOf, projectsOf } from "../shared/projects";
import { keepServerProfile } from "./profileCheck";
import { fetchService, onServiceReady, serviceHas } from "./sync";

/** Le profil de l'agent Dev, d'après la dernière lecture des projets. */
let known: string | null = null;

/** Le serveur annonce les projets (fonction « projects »). */
export function projectsAvailable(): boolean {
  return serviceHas("projects");
}

/**
 * Le profil Hermes de l'agent Dev, dont le service garde la clé lui-même : la consigne d'un agent sur ce profil
 * (persona.ts) et la clé qu'on ne fait jamais oublier au serveur (agents.ts). Null sans la fonction « projects ».
 */
export function projectsProfile(): string | null {
  return projectsAvailable() ? (known ?? DEV_PROFILE) : null;
}

/**
 * Au lancement (et quand le service change) : on apprend le profil de l'agent Dev, une fois, et sa clé reste sur le
 * serveur même quand plus aucun agent ne s'en sert (profileCheck.ts, agents.ts).
 */
export function startProjects(): void {
  onServiceReady(() => {
    keepServerProfile(projectsProfile());
    if (projectsAvailable() && !known) void listProjects().catch(() => {});
  });
}

async function call<T>(path: string, method = "GET", body?: unknown, timeoutMs = 60_000): Promise<T> {
  if (!projectsAvailable()) throw new Error("Ton serveur ne gère pas encore de projets. Il faut mettre à jour son service Orion.");
  let res: Response;
  try {
    res = await fetchService(`/projects${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error("Ton serveur ne répond pas. Vérifie ta connexion à Internet.");
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!res.ok || !data) throw new Error(data?.error?.message ?? "Tes projets ne répondent pas pour le moment. Réessaie dans un instant.");
  return data;
}

const at = (id: string) => `/${encodeURIComponent(id)}`;

export async function listProjects(): Promise<ProjectsState> {
  const state = projectsOf(await call<unknown>(""));
  known = state.profile;
  keepServerProfile(known);
  return state;
}

export async function projectDiff(id: string): Promise<ProjectDiff> {
  return diffOf(await call<unknown>(`${at(id)}/diff`));
}

export async function revertFile(id: string, path: string): Promise<void> {
  await call(`${at(id)}/revert`, "POST", { path });
}

export async function commitProject(id: string, message: string): Promise<{ commit: string; subject: string }> {
  const { commit, subject } = await call<{ commit?: unknown; subject?: unknown }>(`${at(id)}/commit`, "POST", { message });
  return { commit: typeof commit === "string" ? commit : "", subject: typeof subject === "string" ? subject : message.split("\n")[0] };
}

export async function pushProject(id: string): Promise<{ branch: string; output: string }> {
  const { branch, output } = await call<{ branch?: unknown; output?: unknown }>(`${at(id)}/push`, "POST", {}, 3 * 60_000);
  return { branch: typeof branch === "string" ? branch : "", output: typeof output === "string" ? output : "" };
}

/** « Mettre en ligne » : lancée sur le serveur ; la réponse n'attend pas la fin (Cloudflare couperait une requête de 10 minutes). */
export async function deployProject(id: string): Promise<ProjectDeploy> {
  const deploy = deployOf((await call<{ deploy?: unknown }>(`${at(id)}/deploy`, "POST", {})).deploy);
  return deploy ?? { state: "running", startedAt: Date.now() };
}

export async function processAction(id: string, name: string, action: ProcessAction): Promise<void> {
  await call(`${at(id)}/processes/${encodeURIComponent(name)}/${action}`, "POST", {}, 90_000);
}

export async function processLogs(id: string, name: string): Promise<{ out: string; err: string }> {
  const { out, err } = await call<{ out?: unknown; err?: unknown }>(`${at(id)}/processes/${encodeURIComponent(name)}/logs?lines=200`);
  return { out: typeof out === "string" ? out : "", err: typeof err === "string" ? err : "" };
}
