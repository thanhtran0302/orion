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
  start: { verb: "démarrer", past: "démarré" },
  stop: { verb: "arrêter", past: "arrêté" },
  restart: { verb: "redémarrer", past: "redémarré" },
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
    ...(caller ? { agentId: caller.agentId, ...(caller.conversationId ? { conversationId: caller.conversationId } : {}) } : line.byAgent ? { agentName: "Ton agent" } : {}),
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
    note({ device, summary: `Tu as ${words.done}${place}`, decision: "changed", project, title: words.title });
    return result;
  } catch (e) {
    note({ device, summary: `Échec : ${words.wanted}${place}`, decision: "failed", project, title: words.title });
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
    if (method !== "GET") throw new HttpError(405, "Action inconnue.");
    return { status: 200, data: await projectsView() };
  }
  const m = /^\/orion\/v1\/projects\/([^/]+)\/(diff|revert|commit|push|deploy|processes\/([^/]+)\/(start|stop|restart|logs))$/.exec(path);
  if (!m) throw new HttpError(404, "Route inconnue.");
  const project = projectOf(decoded(m[1]));
  const [, , what, rawName, act] = m;
  const want = (verb: string) => {
    if (method !== verb) throw new HttpError(405, "Action inconnue.");
  };

  if (rawName) {
    const where = processOf(project, decoded(rawName));
    if (act === "logs") {
      want("GET");
      return { status: 200, data: await processLogs(where, Number(query.get("lines") ?? 200)) };
    }
    want("POST");
    const action = act as ProcessAction;
    const words = { done: `${ACTIONS[action].past} ${where.name}`, wanted: `${ACTIONS[action].verb} ${where.name}`, place: where.mode === "dev" ? `copie de travail de ${project.name}` : project.name };
    const process = await byUser(device, project, words, () => processAction(where, action));
    return { status: 200, data: { process } };
  }

  if (what === "diff") {
    want("GET");
    return { status: 200, data: await projectDiff(project) };
  }
  want("POST");
  const copy = `copie de travail de ${project.name}`;
  if (what === "revert") {
    const path = validPath(((await read()) as { path?: unknown } | null)?.path);
    await byUser(device, project, { done: `annulé les changements de « ${path} »`, wanted: `annuler les changements de « ${path} »`, place: copy, title: path }, () => revertFile(project, path));
    return { status: 200, data: { ok: true } };
  }
  if (what === "commit") {
    const message = validMessage(((await read()) as { message?: unknown } | null)?.message);
    const title = message.split("\n")[0].slice(0, 200);
    return { status: 200, data: await byUser(device, project, { done: "enregistré un commit", wanted: "enregistrer un commit", place: copy, title }, () => commitProject(project, message)) };
  }
  if (what === "push") {
    return { status: 200, data: await byUser(device, project, { done: "poussé la branche", wanted: "pousser la branche", place: copy }, () => pushProject(project)) };
  }
  // La mise en ligne : jusqu'à 10 minutes, plus que ce qu'une requête tient derrière Cloudflare. L'app suit `deploy`.
  const { run, done } = startDeploy(project, "user");
  void done.then((r) =>
    note({ device, summary: r.state === "done" ? `Tu as mis en ligne ${project.name}` : `Échec : mettre en ligne ${project.name}${r.error ? ` (${r.error})` : ""}`, decision: r.state === "done" ? "changed" : "failed", project }),
  );
  return { status: 202, data: { deploy: run } };
}

// ---------------------------------------------------------------- Pour l'agent Dev (MCP)

const PROJECT_ARG = { type: "string", description: "L'id du projet (donné par projets_liste)." };

const TOOLS: McpTool[] = [
  {
    name: "projets_liste",
    title: "Les projets du serveur",
    description:
      "Les projets du serveur. Pour chacun : ses sites en ligne (les process PM2, leur état, depuis quand, leurs redémarrages), " +
      "ta copie de travail (son dossier, son port, sa branche, son dernier commit, son avance et son retard, les fichiers changés) " +
      "et sa mise en ligne (les étapes, la dernière). Lis-la avant d'agir sur un site, et pour retrouver l'id d'un projet ou le nom d'un process.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "projet_journal",
    title: "Le journal d'un site ou d'une copie",
    description:
      "Les dernières lignes du journal (sortie et erreurs) d'un process : un site en ligne, que tu ne peux pas lire autrement, " +
      "ou un process de ta copie (<id>-dev). Pour comprendre une panne avant de toucher au code. Ne recopie jamais un secret qui s'y trouverait.",
    inputSchema: {
      type: "object",
      properties: {
        projet: PROJECT_ARG,
        process: { type: "string", description: "Le nom du process PM2 (projets_liste)." },
        lignes: { type: "integer", minimum: 1, maximum: 500, description: "Combien de lignes, de 1 à 500 (200 par défaut)." },
      },
      required: ["projet", "process"],
      additionalProperties: false,
    },
  },
  {
    name: "projet_site",
    title: "Démarrer, arrêter ou redémarrer un site en ligne",
    description:
      "Démarre, arrête ou redémarre un site en ligne (un process PM2 du projet, sous un autre compte que le tien). " +
      "L'utilisateur doit d'abord l'accepter dans Orion : jusqu'à 4 min 30 d'attente ; s'il refuse ou ne répond pas, rien n'est fait. " +
      "Les process de ta copie (<id>-dev) se gèrent avec PM2 dans ton terminal, pas ici.",
    inputSchema: {
      type: "object",
      properties: {
        projet: PROJECT_ARG,
        process: { type: "string", description: "Le nom du process en ligne (projets_liste)." },
        action: { type: "string", enum: ["demarrer", "arreter", "redemarrer"], description: "demarrer, arreter ou redemarrer." },
      },
      required: ["projet", "process", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "projet_mettre_en_ligne",
    title: "Mettre un projet en ligne",
    description:
      "Met le projet en ligne avec les étapes prévues pour lui (projets_liste les montre : récupérer le dépôt, installer, construire…), " +
      "dans le dossier du site : c'est ce qui est sur le dépôt qui part en ligne, pas ta copie. Seulement si l'utilisateur te l'a demandé. " +
      "Il doit encore l'accepter dans Orion (jusqu'à 4 min 30), puis la mise en ligne prend jusqu'à 10 minutes. Renvoie chaque étape et son résultat.",
    inputSchema: { type: "object", properties: { projet: PROJECT_ARG }, required: ["projet"], additionalProperties: false },
  },
];

const STATUS_WORDS: Record<ProcessState["status"], string> = {
  online: "en marche",
  stopped: "arrêté",
  errored: "en erreur",
  launching: "en train de démarrer",
  stopping: "en train de s'arrêter",
  unknown: "dans un état inconnu",
};

function sinceWords(at: number | null, now: number): string {
  if (!at) return "";
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return " depuis moins d'une minute";
  if (minutes < 60) return ` depuis ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return ` depuis ${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
  return ` depuis ${Math.floor(hours / 24)} jours`;
}

const decimal = (n: number) => String(Math.round(n * 10) / 10).replace(".", ",");

function processLine(p: ProcessState, now = Date.now()): string {
  const facts = [`${p.restarts} redémarrage${p.restarts > 1 ? "s" : ""}`, `${decimal(p.cpu)} % de processeur`, `${Math.round(p.memory / 1_048_576)} Mo`];
  return `${p.name} ${STATUS_WORDS[p.status]}${p.status === "online" ? sinceWords(p.since, now) : ""}${p.status === "unknown" ? "" : ` (${facts.join(", ")})`}`;
}

function deployWords(run: DeployRun | undefined, now: number): string {
  if (!run) return "";
  if (run.state === "running") return ` Une mise en ligne est en cours${sinceWords(run.startedAt, now)}.`;
  const when = sinceWords(run.finishedAt ?? run.startedAt, now).replace(" depuis", " il y a");
  return run.state === "done" ? ` Dernière mise en ligne réussie${when}.` : ` Dernière mise en ligne échouée${when}${run.error ? ` : ${run.error}` : ""}.`;
}

/** Ce que projets_liste rend : un paragraphe par projet, puis les process des copies. */
function listText(view: ProjectsView, now = Date.now()): string {
  const setup = projectsSetup();
  const parts: string[] = [];
  if (view.prodError) parts.push(`Les sites en ligne ne répondent pas pour le moment : ${view.prodError}`);
  if (view.devError) parts.push(`Tes copies ne répondent pas pour le moment : ${view.devError}`);
  for (const p of view.projects) {
    const config = setup?.projects.find((c) => c.id === p.id);
    const lines = [`${p.name} (id ${p.id}${p.repo ? `, dépôt ${p.repo}` : ""})${p.url ? ` · ${p.url}` : ""}`];
    if (p.prod) lines.push(`- En ligne : ${p.prod.processes.length ? p.prod.processes.map((s) => processLine(s, now)).join(" ; ") : "aucun process"}.`);
    else lines.push("- Rien en ligne sur ce serveur.");
    if (config?.dev) {
      const where = `${config.dev.dir}${config.dev.port ? `, port ${config.dev.port}` : ""}`;
      const copy = p.dev;
      if (!copy) lines.push(`- Ta copie : ${where}${view.devError ? "" : " (pas encore de dépôt)"}.`);
      else {
        const files = copy.files.slice(0, 30).map((f) => `${f.status} ${f.path} (+${f.added} −${f.removed})`);
        const more = copy.files.length > 30 ? `, et ${copy.files.length - 30} de plus` : "";
        const changed = copy.files.length ? `${copy.files.length} fichier${copy.files.length > 1 ? "s" : ""} changé${copy.files.length > 1 ? "s" : ""} : ${files.join(", ")}${more}` : "aucun changement en cours";
        lines.push(`- Ta copie : ${where} · branche ${copy.branch || "?"}, ${copy.head || "aucun commit"}, ${copy.ahead} commit${copy.ahead > 1 ? "s" : ""} d'avance, ${copy.behind} de retard · ${changed}.`);
      }
    } else lines.push("- Pas de copie de travail.");
    if (config?.prod?.deploy?.length) lines.push(`- Mise en ligne : ${config.prod.deploy.join(" → ")}.${deployWords(p.deploy, now)}`);
    parts.push(lines.join("\n"));
  }
  if (view.devProcesses.length) parts.push(`Les process de tes copies (PM2 du compte dev) : ${view.devProcesses.map((s) => processLine(s, now)).join(" ; ")}.`);
  return parts.join("\n\n") || "Aucun projet sur ce serveur.";
}

/** Une erreur pour l'agent : la phrase, et de quoi se reprendre (les projets connus). */
function failText(e: unknown): ToolResult {
  if (!(e instanceof HttpError)) {
    console.error("Projets (MCP) :", e);
    return toolText("Les projets ne répondent pas pour le moment : réessaie dans un instant.", true);
  }
  const ids = projectsSetup()?.projects.map((p) => p.id).join(", ");
  const hint = e.code === "unknown_project" && ids ? ` Les projets : ${ids}.` : e.code === "unknown_process" ? " Les noms des process sont dans projets_liste." : "";
  return toolText(`${e.message}${hint}`, true);
}

/** Ce que l'agent reçoit quand rien n'a été fait. */
function refusal(outcome: "denied" | "expired", what: string): ToolResult {
  return toolText(
    outcome === "denied"
      ? `Rien n'a été fait : l'utilisateur a refusé de ${what}. Ne réessaie pas ; dis-le-lui, et demande-lui comment il veut faire.`
      : `Rien n'a été fait : l'utilisateur n'a pas répondu à temps pour ${what}. Ne réessaie pas tout seul ; dis-lui que ça attend son accord dans Orion.`,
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
    note({ ...line, summary: `voulait ${what}${place}`, decision: answer.outcome });
    return refusal(answer.outcome, what);
  }
  const { result, ok, done } = await act();
  note({ ...line, summary: ok ? `a ${done}${place}` : `n'a pas pu ${what}${place}`, decision: ok ? "approved" : "failed" });
  return result;
}

async function siteTool(args: Record<string, unknown>, closed: AbortSignal): Promise<ToolResult> {
  const project = projectOf(args.projet);
  const action = AGENT_ACTIONS[String(args.action)];
  if (!action) return toolText("action : demarrer, arreter ou redemarrer.", true);
  const name = typeof args.process === "string" ? args.process : "";
  if (!project.prod?.processes.includes(name)) {
    const live = project.prod?.processes.join(", ");
    return toolText(`« ${name} » n'est pas un site en ligne de ${project.name}.${live ? ` Ses process en ligne : ${live}.` : " Ce projet n'a rien en ligne."} Les process de ta copie se gèrent avec PM2 dans ton terminal.`, true);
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
        fields: [{ label: "Projet", value: project.name }, { label: "Process", value: name }, { label: "Action", value: capitalize(words.verb) }, ...(project.prod.url ? [{ label: "Adresse", value: project.prod.url }] : [])],
      },
    ],
    remember: [],
  };
  return withApproval(card, project, what, ` (${project.name})`, closed, async () => {
    try {
      const state = await processAction({ mode: "prod", project, name }, action);
      return { result: toolText(`C'est fait : ${name} ${words.past}. Maintenant : ${processLine(state)}.`), ok: true, done: `${words.past} ${name}` };
    } catch (e) {
      return { result: failText(e), ok: false, done: "" };
    }
  });
}

function deployText(project: Project, run: DeployRun): string {
  const lines = (run.steps ?? []).map((s) => `- [${s.code === 0 ? "ok" : `échec${s.code === null ? "" : `, code ${s.code}`}`}] ${s.command}`);
  const failed = (run.steps ?? []).find((s) => s.code !== 0);
  const seconds = Math.round(((run.finishedAt ?? Date.now()) - run.startedAt) / 1000);
  const took = seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds} s`;
  const head = run.state === "done" ? `Mise en ligne de ${project.name} réussie (${took}).` : `La mise en ligne de ${project.name} a échoué${run.error ? ` : ${run.error}` : "."}`;
  const output = run.state !== "done" && failed?.output ? `\n\nLa fin de la sortie de « ${failed.command} » :\n${failed.output.slice(-6000)}` : "";
  return `${head}${lines.length ? `\n${lines.join("\n")}` : ""}${output}`;
}

async function deployTool(args: Record<string, unknown>, closed: AbortSignal): Promise<ToolResult> {
  const project = projectOf(args.projet);
  const steps = project.prod?.deploy ?? [];
  if (!steps.length) return toolText(`${project.name} n'a pas de mise en ligne prévue sur ce serveur : dis-le à l'utilisateur.`, true);
  if (deployOf(project.id)?.state === "running") return toolText(`Une mise en ligne de ${project.name} est déjà en cours : attends sa fin (projets_liste la montre).`, true);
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
          { label: "Projet", value: project.name },
          ...steps.slice(0, 10).map((s, i) => ({ label: `Étape ${i + 1}`, value: s })),
          ...(project.prod?.processes.length ? [{ label: "Process", value: project.prod.processes.join(", ") }] : []),
          ...(project.prod?.url ? [{ label: "Adresse", value: project.prod.url }] : []),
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
    return { result: toolText(deployText(project, run), run.state !== "done"), ok: run.state === "done", done: `mis en ligne ${project.name}` };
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
      const whose = where.mode === "prod" ? `site en ligne de ${project.name}` : `ta copie de ${project.name}`;
      const cut = (s: string) => (s.length > 40_000 ? `[…]\n${s.slice(-40_000)}` : s) || "(vide)";
      return toolText(`Le journal de ${where.name} (${whose}), les dernières lignes :\n\nSortie :\n${cut(out)}\n\nErreurs :\n${cut(err)}`);
    }
    if (name === "projet_site") return await siteTool(args, closed);
    return await deployTool(args, closed);
  } catch (e) {
    return failText(e);
  }
}

const SERVER: McpServer = { name: "orion-projets", title: "Orion : les projets du serveur (agent Dev)", tools: TOOLS, call };

/** `POST /mcp/projets` : pour Hermes seulement, avec la clé ORION_MCP_TOKEN (comme /mcp/mac). */
export function handleProjectsMcp(req: IncomingMessage, res: ServerResponse, read: () => Promise<unknown>): Promise<void> {
  return serveMcp(SERVER, projectsAvailable(), req, res, read);
}
