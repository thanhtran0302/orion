/**
 * Les projets du serveur vus de l'app et de l'agent Dev (projects.ts fait le travail).
 *
 * - **Pour l'app**, avec la clé d'un appareil :
 *     GET  /orion/v1/projects                                       les projets, leurs sites en ligne et les copies
 *     GET  /orion/v1/projects/:id/diff                              les changements de la copie → { files, truncated }
 *     POST /orion/v1/projects/:id/revert  { path }                  annuler les changements d'un fichier → { ok: true }
 *     POST /orion/v1/projects/:id/commit  { message }               → { commit, subject }
 *     POST /orion/v1/projects/:id/push                              → { branch, output }
 *     POST /orion/v1/projects/:id/deploy                            → 202 { deploy } ; la suite dans GET /projects
 *     POST /orion/v1/projects/:id/processes/:nom/start|stop|restart → { process }
 *     GET  /orion/v1/projects/:id/processes/:nom/logs?lines=200     → { out, err }
 *   Ce que l'utilisateur lance lui-même ne demande rien de plus ; chaque action laisse sa ligne au journal (journal.ts).
 * - **Pour Hermes** (le profil de l'agent Dev), le serveur MCP orion-projets (`/mcp/projets`, ORION_MCP_TOKEN, comme
 *   /mcp/mac) : projets_liste et projet_journal lisent ; projet_site et projet_mettre_en_ligne agissent sur les sites en
 *   ligne, toujours après l'accord de l'utilisateur (la carte de modification, access.ts), quel que soit le niveau de
 *   confiance de l'agent, et sans « toujours » : un site en ligne ne se touche pas sans lui. Un refus, ou pas de réponse à
 *   temps : rien n'est fait, et l'agent le sait.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { askCard, type Card } from "./access.ts";
import { record } from "./db.ts";
import { HttpError } from "./errors.ts";
import { log, type JournalDecision } from "./journal.ts";
import { serveMcp, toolText, type McpServer, type McpTool, type ToolResult } from "./mcp.ts";
import {
  commitProject,
  deployOf,
  processAction,
  processLogs,
  processOf,
  projectDiff,
  projectOf,
  projectsAvailable,
  projectsSetup,
  projectsView,
  pushProject,
  revertFile,
  startDeploy,
  validMessage,
  validPath,
  type DeployRun,
  type ProcessAction,
  type ProcessState,
  type Project,
  type ProjectsView,
} from "./projects.ts";
import { callersNow, trustAvailable, type Caller } from "./trust.ts";

/** Les actions sur un process, en mots : l'infinitif (la carte) et le participe (le journal, la réponse). */
const ACTIONS: Record<ProcessAction, { verb: string; past: string }> = {
  start: { verb: "start", past: "started" },
  stop: { verb: "stop", past: "stopped" },
  restart: { verb: "restart", past: "restarted" },
};
/** Les actions telles que l'agent les nomme (projet_site). */
const AGENT_ACTIONS: Record<string, ProcessAction> = { demarrer: "start", arreter: "stop", redemarrer: "restart" };

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------- Le journal

type Line = { caller?: Caller; byAgent?: boolean; device?: string; summary: string; decision: JournalDecision; rule?: string; project: Project; title?: string; tool?: string };

/** Une ligne au journal : l'agent (après la carte), ou l'utilisateur lui-même depuis l'app (sans agent). */
function note(line: Line): void {
  if (!trustAvailable()) return;
  const { caller } = line;
  void log({
    ...(caller ? { agentId: caller.agentId, ...(caller.conversationId ? { conversationId: caller.conversationId } : {}) } : line.byAgent ? { agentName: "Your agent" } : {}),
    area: "projects",
    action: "write",
    summary: line.summary,
    decision: line.decision,
    ...(line.rule ? { rule: line.rule } : {}),
    ...(line.device ? { device: line.device } : {}),
    detail: { app: line.project.name, ...(line.title ? { title: line.title } : {}), ...(line.tool ? { tool: line.tool } : {}) },
  });
}

/**
 * Une action de l'utilisateur depuis l'app : sa ligne au journal, réussie ou non. `place` : où, entre parenthèses
 * (« Buy House », « copie de travail de Buy House »).
 */
async function byUser<T>(device: string | undefined, project: Project, words: { done: string; wanted: string; place?: string; title?: string }, work: () => Promise<T>): Promise<T> {
  const place = ` (${words.place ?? project.name})`;
  try {
    const result = await work();
    note({ device, summary: `You ${words.done}${place}`, decision: "changed", project, title: words.title });
    return result;
  } catch (e) {
    note({ device, summary: `Failed: ${words.wanted}${place}`, decision: "failed", project, title: words.title });
    throw e;
  }
}

// ---------------------------------------------------------------- Pour l'app

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return "";
  }
};

/** Une route `/orion/v1/projects…` : le statut et la réponse. `read` lit le corps ; `device` : l'appareil qui demande. */
export async function projectsRoute(method: string, path: string, query: URLSearchParams, read: () => Promise<unknown>, device?: string): Promise<{ status: number; data: unknown }> {
  if (path === "/orion/v1/projects") {
    if (method !== "GET") throw new HttpError(405, "Unknown action.");
    return { status: 200, data: await projectsView() };
  }
  const m = /^\/orion\/v1\/projects\/([^/]+)\/(diff|revert|commit|push|deploy|processes\/([^/]+)\/(start|stop|restart|logs))$/.exec(path);
  if (!m) throw new HttpError(404, "Unknown route.");
  const project = projectOf(decoded(m[1]));
  const [, , what, rawName, act] = m;
  const want = (verb: string) => {
    if (method !== verb) throw new HttpError(405, "Unknown action.");
  };

  if (rawName) {
    const where = processOf(project, decoded(rawName));
    if (act === "logs") {
      want("GET");
      return { status: 200, data: await processLogs(where, Number(query.get("lines") ?? 200)) };
    }
    want("POST");
    const action = act as ProcessAction;
    const words = { done: `${ACTIONS[action].past} ${where.name}`, wanted: `${ACTIONS[action].verb} ${where.name}`, place: where.mode === "dev" ? `working copy of ${project.name}` : project.name };
    const process = await byUser(device, project, words, () => processAction(where, action));
    return { status: 200, data: { process } };
  }

  if (what === "diff") {
    want("GET");
    return { status: 200, data: await projectDiff(project) };
  }
  want("POST");
  const copy = `working copy of ${project.name}`;
  if (what === "revert") {
    const path = validPath(((await read()) as { path?: unknown } | null)?.path);
    await byUser(device, project, { done: `undid the changes to “${path}”`, wanted: `undo the changes to “${path}”`, place: copy, title: path }, () => revertFile(project, path));
    return { status: 200, data: { ok: true } };
  }
  if (what === "commit") {
    const message = validMessage(((await read()) as { message?: unknown } | null)?.message);
    const title = message.split("\n")[0].slice(0, 200);
    return { status: 200, data: await byUser(device, project, { done: "made a commit", wanted: "make a commit", place: copy, title }, () => commitProject(project, message)) };
  }
  if (what === "push") {
    return { status: 200, data: await byUser(device, project, { done: "pushed the branch", wanted: "push the branch", place: copy }, () => pushProject(project)) };
  }
  // La mise en ligne : jusqu'à 10 minutes, plus que ce qu'une requête tient derrière Cloudflare. L'app suit `deploy`.
  const { run, done } = startDeploy(project, "user");
  void done.then((r) =>
    note({ device, summary: r.state === "done" ? `You deployed ${project.name}` : `Failed: deploy ${project.name}${r.error ? ` (${r.error})` : ""}`, decision: r.state === "done" ? "changed" : "failed", project }),
  );
  return { status: 202, data: { deploy: run } };
}

// ---------------------------------------------------------------- Pour l'agent Dev (MCP)

const PROJECT_ARG = { type: "string", description: "The project's id (given by projets_liste)." };

const TOOLS: McpTool[] = [
  {
    name: "projets_liste",
    title: "The server's projects",
    description:
      "The server's projects. For each one: its live sites (the PM2 processes, their state, since when, their restarts), " +
      "your working copy (its folder, its port, its branch, its last commit, how far ahead and behind it is, the changed files) " +
      "and its deployment (the steps, the last one). Read it before acting on a site, and to find a project's id or a process's name.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "projet_journal",
    title: "The log of a site or a copy",
    description:
      "The last lines of a process's log (output and errors): a live site, which you can't read any other way, " +
      "or a process of your copy (<id>-dev). To understand a failure before touching the code. Never copy out a secret that might be in it.",
    inputSchema: {
      type: "object",
      properties: {
        projet: PROJECT_ARG,
        process: { type: "string", description: "The PM2 process name (projets_liste)." },
        lignes: { type: "integer", minimum: 1, maximum: 500, description: "How many lines, from 1 to 500 (200 by default)." },
      },
      required: ["projet", "process"],
      additionalProperties: false,
    },
  },
  {
    name: "projet_site",
    title: "Start, stop or restart a live site",
    description:
      "Starts, stops or restarts a live site (a PM2 process of the project, under an account other than yours). " +
      "The user must first accept it in Orion: up to 4 min 30 of waiting; if they decline or don't answer, nothing is done. " +
      "The processes of your copy (<id>-dev) are managed with PM2 in your terminal, not here.",
    inputSchema: {
      type: "object",
      properties: {
        projet: PROJECT_ARG,
        process: { type: "string", description: "The live process name (projets_liste)." },
        action: { type: "string", enum: ["demarrer", "arreter", "redemarrer"], description: "demarrer (start), arreter (stop) or redemarrer (restart)." },
      },
      required: ["projet", "process", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "projet_mettre_en_ligne",
    title: "Deploy a project",
    description:
      "Deploys the project with the steps planned for it (projets_liste shows them: pull the repository, install, build…), " +
      "in the site's folder: what's on the repository goes live, not your copy. Only if the user asked you to. " +
      "They still have to accept it in Orion (up to 4 min 30), then the deployment takes up to 10 minutes. Returns each step and its result.",
    inputSchema: { type: "object", properties: { projet: PROJECT_ARG }, required: ["projet"], additionalProperties: false },
  },
];

const STATUS_WORDS: Record<ProcessState["status"], string> = {
  online: "running",
  stopped: "stopped",
  errored: "errored",
  launching: "starting",
  stopping: "stopping",
  unknown: "in an unknown state",
};

function sinceWords(at: number | null, now: number): string {
  if (!at) return "";
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return " for less than a minute";
  if (minutes < 60) return ` for ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return ` for ${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
  return ` for ${Math.floor(hours / 24)} days`;
}

const decimal = (n: number) => String(Math.round(n * 10) / 10);

function processLine(p: ProcessState, now = Date.now()): string {
  const facts = [`${p.restarts} restart${p.restarts > 1 ? "s" : ""}`, `${decimal(p.cpu)}% CPU`, `${Math.round(p.memory / 1_048_576)} MB`];
  return `${p.name} ${STATUS_WORDS[p.status]}${p.status === "online" ? sinceWords(p.since, now) : ""}${p.status === "unknown" ? "" : ` (${facts.join(", ")})`}`;
}

function deployWords(run: DeployRun | undefined, now: number): string {
  if (!run) return "";
  if (run.state === "running") return ` A deployment is in progress${sinceWords(run.startedAt, now)}.`;
  const when = sinceWords(run.finishedAt ?? run.startedAt, now).replace(/^ for (.*)$/, " $1 ago");
  return run.state === "done" ? ` Last deployment succeeded${when}.` : ` Last deployment failed${when}${run.error ? `: ${run.error}` : ""}.`;
}

/** Ce que projets_liste rend : un paragraphe par projet, puis les process des copies. */
function listText(view: ProjectsView, now = Date.now()): string {
  const setup = projectsSetup();
  const parts: string[] = [];
  if (view.prodError) parts.push(`The live sites aren't responding right now: ${view.prodError}`);
  if (view.devError) parts.push(`Your copies aren't responding right now: ${view.devError}`);
  for (const p of view.projects) {
    const config = setup?.projects.find((c) => c.id === p.id);
    const lines = [`${p.name} (id ${p.id}${p.repo ? `, repository ${p.repo}` : ""})${p.url ? ` · ${p.url}` : ""}`];
    if (p.prod) lines.push(`- Live: ${p.prod.processes.length ? p.prod.processes.map((s) => processLine(s, now)).join("; ") : "no process"}.`);
    else lines.push("- Nothing live on this server.");
    if (config?.dev) {
      const where = `${config.dev.dir}${config.dev.port ? `, port ${config.dev.port}` : ""}`;
      const copy = p.dev;
      if (!copy) lines.push(`- Your copy: ${where}${view.devError ? "" : " (no repository yet)"}.`);
      else {
        const files = copy.files.slice(0, 30).map((f) => `${f.status} ${f.path} (+${f.added} −${f.removed})`);
        const more = copy.files.length > 30 ? `, and ${copy.files.length - 30} more` : "";
        const changed = copy.files.length ? `${copy.files.length} changed file${copy.files.length > 1 ? "s" : ""}: ${files.join(", ")}${more}` : "no changes in progress";
        lines.push(`- Your copy: ${where} · branch ${copy.branch || "?"}, ${copy.head || "no commit"}, ${copy.ahead} commit${copy.ahead > 1 ? "s" : ""} ahead, ${copy.behind} behind · ${changed}.`);
      }
    } else lines.push("- No working copy.");
    if (config?.prod?.deploy?.length) lines.push(`- Deployment: ${config.prod.deploy.join(" → ")}.${deployWords(p.deploy, now)}`);
    parts.push(lines.join("\n"));
  }
  if (view.devProcesses.length) parts.push(`The processes of your copies (PM2 of the dev account): ${view.devProcesses.map((s) => processLine(s, now)).join("; ")}.`);
  return parts.join("\n\n") || "No projects on this server.";
}

/** Une erreur pour l'agent : la phrase, et de quoi se reprendre (les projets connus). */
function failText(e: unknown): ToolResult {
  if (!(e instanceof HttpError)) {
    console.error("Projects (MCP):", e);
    return toolText("Projects aren't responding right now: try again in a moment.", true);
  }
  const ids = projectsSetup()?.projects.map((p) => p.id).join(", ");
  const hint = e.code === "unknown_project" && ids ? ` The projects: ${ids}.` : e.code === "unknown_process" ? " The process names are in projets_liste." : "";
  return toolText(`${e.message}${hint}`, true);
}

/** Ce que l'agent reçoit quand rien n'a été fait. */
function refusal(outcome: "denied" | "expired", what: string): ToolResult {
  return toolText(
    outcome === "denied"
      ? `Nothing was done: the user declined to let you ${what}. Don't try again; tell them, and ask them how they want to proceed.`
      : `Nothing was done: the user didn't answer in time to let you ${what}. Don't try again on your own; tell them it's waiting for their approval in Orion.`,
  );
}

/** Qui fait l'appel : la réponse en cours, et parmi plusieurs, celle du seul agent du profil des projets. */
async function callerNow(): Promise<Caller | undefined> {
  const callers = await callersNow();
  if (callers.length <= 1) return callers[0];
  const profile = projectsSetup()?.profile;
  const mine: Caller[] = [];
  for (const c of callers) {
    const agent = (await record("agent", c.agentId))?.data as { engine?: { profile?: unknown } } | null | undefined;
    if (agent?.engine?.profile === profile) mine.push(c);
  }
  return mine.length === 1 ? mine[0] : undefined;
}

/**
 * La carte, puis l'action si l'utilisateur l'accepte, et sa ligne au journal. `what` : « redémarrer buy-house » ;
 * `place` : ce qui suit au journal (« (Buy House) ») ; `act` rend ce que l'agent lit, et ce qui a été fait.
 */
async function withApproval(card: Card, project: Project, what: string, place: string, closed: AbortSignal, act: () => Promise<{ result: ToolResult; ok: boolean; done: string }>): Promise<ToolResult> {
  const caller = await callerNow();
  const answer = await askCard(caller, card, closed);
  const line = { caller, byAgent: true, rule: "card", ...(answer.device ? { device: answer.device } : {}), project, tool: card.actions[0]?.tool };
  if (answer.outcome !== "allowed") {
    note({ ...line, summary: `wanted to ${what}${place}`, decision: answer.outcome });
    return refusal(answer.outcome, what);
  }
  const { result, ok, done } = await act();
  note({ ...line, summary: ok ? `${done}${place}` : `couldn't ${what}${place}`, decision: ok ? "approved" : "failed" });
  return result;
}

async function siteTool(args: Record<string, unknown>, closed: AbortSignal): Promise<ToolResult> {
  const project = projectOf(args.projet);
  const action = AGENT_ACTIONS[String(args.action)];
  if (!action) return toolText("action: demarrer (start), arreter (stop) or redemarrer (restart).", true);
  const name = typeof args.process === "string" ? args.process : "";
  if (!project.prod?.processes.includes(name)) {
    const live = project.prod?.processes.join(", ");
    return toolText(`“${name}” isn't a live site of ${project.name}.${live ? ` Its live processes: ${live}.` : " This project has nothing live."} The processes of your copy are managed with PM2 in your terminal.`, true);
  }
  const words = ACTIONS[action];
  const what = `${words.verb} ${name}`;
  const card: Card = {
    kind: "write",
    app: "projets",
    appName: project.name,
    summary: what,
    actions: [
      {
        tool: "projet_site",
        kind: "write",
        label: capitalize(what),
        fields: [{ label: "Project", value: project.name }, { label: "Process", value: name }, { label: "Action", value: capitalize(words.verb) }, ...(project.prod.url ? [{ label: "Address", value: project.prod.url }] : [])],
      },
    ],
    remember: [],
  };
  return withApproval(card, project, what, ` (${project.name})`, closed, async () => {
    try {
      const state = await processAction({ mode: "prod", project, name }, action);
      return { result: toolText(`Done: ${name} ${words.past}. Now: ${processLine(state)}.`), ok: true, done: `${words.past} ${name}` };
    } catch (e) {
      return { result: failText(e), ok: false, done: "" };
    }
  });
}

function deployText(project: Project, run: DeployRun): string {
  const lines = (run.steps ?? []).map((s) => `- [${s.code === 0 ? "ok" : `failed${s.code === null ? "" : `, code ${s.code}`}`}] ${s.command}`);
  const failed = (run.steps ?? []).find((s) => s.code !== 0);
  const seconds = Math.round(((run.finishedAt ?? Date.now()) - run.startedAt) / 1000);
  const took = seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds} s`;
  const head = run.state === "done" ? `Deployment of ${project.name} succeeded (${took}).` : `The deployment of ${project.name} failed${run.error ? `: ${run.error}` : "."}`;
  const output = run.state !== "done" && failed?.output ? `\n\nThe end of the output of “${failed.command}”:\n${failed.output.slice(-6000)}` : "";
  return `${head}${lines.length ? `\n${lines.join("\n")}` : ""}${output}`;
}

async function deployTool(args: Record<string, unknown>, closed: AbortSignal): Promise<ToolResult> {
  const project = projectOf(args.projet);
  const steps = project.prod?.deploy ?? [];
  if (!steps.length) return toolText(`${project.name} has no deployment planned on this server: tell the user.`, true);
  if (deployOf(project.id)?.state === "running") return toolText(`A deployment of ${project.name} is already in progress: wait for it to finish (projets_liste shows it).`, true);
  const what = `mettre en ligne ${project.name}`;
  const card: Card = {
    kind: "write",
    app: "projets",
    appName: project.name,
    summary: what,
    actions: [
      {
        tool: "projet_mettre_en_ligne",
        kind: "write",
        label: capitalize(what),
        fields: [
          { label: "Project", value: project.name },
          ...steps.slice(0, 10).map((s, i) => ({ label: `Step ${i + 1}`, value: s })),
          ...(project.prod?.processes.length ? [{ label: "Process", value: project.prod.processes.join(", ") }] : []),
          ...(project.prod?.url ? [{ label: "Address", value: project.prod.url }] : []),
        ],
      },
    ],
    remember: [],
  };
  return withApproval(card, project, what, "", closed, async () => {
    let started: ReturnType<typeof startDeploy>;
    try {
      started = startDeploy(project, "agent");
    } catch (e) {
      return { result: failText(e), ok: false, done: "" };
    }
    const run = await started.done;
    return { result: toolText(deployText(project, run), run.state !== "done"), ok: run.state === "done", done: `deployed ${project.name}` };
  });
}

async function call(name: string, args: Record<string, unknown>, closed: AbortSignal): Promise<ToolResult> {
  try {
    if (name === "projets_liste") return toolText(listText(await projectsView()));
    if (name === "projet_journal") {
      const project = projectOf(args.projet);
      const where = processOf(project, args.process);
      const lines = typeof args.lignes === "number" ? args.lignes : 200;
      const { out, err } = await processLogs(where, lines);
      const whose = where.mode === "prod" ? `live site of ${project.name}` : `your copy of ${project.name}`;
      const cut = (s: string) => (s.length > 40_000 ? `[…]\n${s.slice(-40_000)}` : s) || "(empty)";
      return toolText(`The log of ${where.name} (${whose}), the last lines:\n\nOutput:\n${cut(out)}\n\nErrors:\n${cut(err)}`);
    }
    if (name === "projet_site") return await siteTool(args, closed);
    return await deployTool(args, closed);
  } catch (e) {
    return failText(e);
  }
}

const SERVER: McpServer = { name: "orion-projets", title: "Orion: the server's projects (Dev agent)", tools: TOOLS, call };

/** `POST /mcp/projets` : pour Hermes seulement, avec la clé ORION_MCP_TOKEN (comme /mcp/mac). */
export function handleProjectsMcp(req: IncomingMessage, res: ServerResponse, read: () => Promise<unknown>): Promise<void> {
  return serveMcp(SERVER, projectsAvailable(), req, res, read);
}
