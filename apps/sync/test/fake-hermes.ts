/**
 * Un faux Hermes pour les tests : l'API des runs telle qu'orion-sync s'en sert (création, état, flux SSE, arrêt,
 * approbation, question clarify, sessions), avec la clé principale et les profils dédiés (`/p/<profil>/`).
 *
 * Ce que fait un run dépend de ce qu'il reçoit :
 * - le choix des participants (consigne « Tu répartis la parole ») : « merci » → personne ; « budget » ou « voyage »
 *   → les deux premiers spécialistes, le premier rédige ; « triage cassé » → une réponse illisible ; sinon le premier ;
 * - un apport de concertation : « rien à dire » → PASS ; « lentement » → 4 s de travail ; sinon un chiffre ;
 * - une réponse : « supprime » → une approbation (une commande) ; « nettoie » → une approbation décrite en mots simples ;
 *   « question » → une question à choix ; « patience » → 4 s ;
 *   « délègue » → deux sous-tâches en arrière-plan (delegate_task), revenues dans la session 1,5 s plus tard
 *   (« délègue lentement » : 8 s) ; « rappelle-moi » → une tâche planifiée (cronjob_manage), à faire tourner par le
 *   test (`jobs`, comme `/api/jobs` la montre) ; sinon une phrase qui dit si elle a eu l'apport du groupe ;
 * - la relance après les sous-tâches : « Voici la synthèse » ; la demande d'arrêt : les sous-tâches de la session
 *   reviennent interrompues ;
 * - une mission (« [Mission confiée… ») : « Voici le tableau des devis. » (« patience » : 4 s ; « demande-moi » : une
 *   question à l'utilisateur, « BESOIN DE TOI : »), la réponse de l'utilisateur (« [Réponse de l'utilisateur… ») : le
 *   tableau, ou une autre question si elle dit « encore » ; son compte rendu (une ligne « [Compte rendu de mission… »,
 *   en tête ou après le fil d'un groupe) : « Voici ce que Marc a trouvé. », sans regarder les autres mots.
 * - un passage de routine sur événement (« [Orion] Ta routine… ») : « rien à dire » dans les données → [SILENT] ;
 *   « en panne » → un échec ; « supprime » → une approbation, comme une réponse ; sinon « Résumé : » et les sujets reçus.
 * Les réponses commencent par « Prénom : », que le service doit retirer.
 */
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { GUARD, ONGOING_HEAD } from "../src/guard.ts";

export type FakeRun = {
  id: string;
  input: string;
  /** La consigne reçue, sans les règles de la plateforme que le service met devant (`guarded` dit si elles y étaient). */
  instructions: string;
  guarded: boolean;
  /** La consigne telle qu'elle est arrivée, règles comprises (celles de l'agent Dev ne sont pas `GUARD`). */
  received: string;
  /** Ce qui est en cours (les attentes des agents), que le service met à la fin de la consigne ; vide sinon. */
  ongoing: string;
  /** Les champs du corps reçu : le service ne doit relayer que ceux des apps. */
  fields: string[];
  session: string;
  profile?: string;
  status: string;
  output: string;
  events: Record<string, unknown>[];
  pending: Record<string, unknown>[];
  listeners: Set<ServerResponse>;
  /** Débloque une approbation ou une question en attente (ou l'arrêt). */
  resume?: (answer: string) => void;
};

/** Un message d'une session, comme `GET /api/sessions/{id}/messages` le renvoie (`timestamp` en secondes). */
export type FakeRow = { role: string; content: string; timestamp: number; display_kind?: string; tool_name?: string };

/** Des sous-tâches en arrière-plan : leur retour arrive dans la session à `due`, sauf arrêt. */
type FakeDelegation = { id: string; session: string; goals: string[]; timer: ReturnType<typeof setTimeout>; done: boolean };

/** Une tâche planifiée, comme `/api/jobs` la montre (`profile` : celui où elle a été créée). */
export type FakeJob = {
  id: string;
  name: string;
  deliver: string;
  enabled: boolean;
  state: string;
  created_at: string;
  last_run_at: string | null;
  last_status: string | null;
  next_run_at: string | null;
  profile?: string;
};

/** Une requête reçue, avec la clé qui l'accompagnait : elle ne doit jamais être celle d'un appareil. */
export type FakeRequest = { method: string; path: string; key?: string };

/** Un contrôleur du navigateur inscrit (`/v1/browser-control/ws`) : les trames qu'il a envoyées. */
export type FakeController = {
  session: string;
  frames: { method: string; params: Record<string, unknown> }[];
  detached: boolean;
  closed: boolean;
  send: (frame: unknown) => void;
  /** Hermes coupe le WebSocket (redémarrage). */
  end: () => void;
};

/**
 * Le contrôle du navigateur par un tiers, comme `gateway/browser_control_broker.py` : `enabled` (le réglage
 * `browser.extension_control.enabled`), les inscriptions reçues, et `command`, qui envoie une commande au contrôleur
 * d'une session et rend les paramètres de son résultat.
 */
export type FakeBrowserControl = {
  enabled: boolean;
  registrations: Record<string, unknown>[];
  tickets: Map<string, string>;
  controllers: FakeController[];
  command: (session: string, action: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;
};

export type FakeHermes = {
  url: string;
  requests: FakeRequest[];
  runs: FakeRun[];
  sessions: Map<string, FakeRow[]>;
  delegations: FakeDelegation[];
  jobs: FakeJob[];
  stops: string[];
  approvals: Record<string, unknown>[];
  answers: Record<string, unknown>[];
  /** Le temps que met `/v1/health` à répondre (ms) : un Hermes lent pendant une tâche lourde. */
  healthDelayMs: number;
  /**
   * Tous les moteurs saturés (ticket 21) : les `busy` prochaines réponses (hors choix des participants) échouent comme
   * Hermes après ses moteurs de secours, sur « 429 … overloaded ».
   */
  busy: number;
  /** Le modèle de l'agent (`/api/model/options`), et celui qui a fait la dernière réponse de chaque session (secours). */
  mainModel: string;
  servedBy: Map<string, string>;
  browser: FakeBrowserControl;
  /**
   * L'outil memory, pour les écritures du service (apps/sync/src/memoryJournal.ts) : chaque ligne JSON de la tâche est
   * un appel, que le test applique à ses fichiers ; il rend `false` pour un appel refusé (texte introuvable, plein).
   */
  memoryTool?: (call: { target: string; action: string; content?: string; old_text?: string }, profile?: string) => boolean;
  /**
   * Le rêve de nuit, ce qu'il retient (apps/sync/src/facts.ts) : la réponse de la tâche d'après le texte reçu ; null :
   * la tâche échoue. Sans lui, rien n'est trouvé.
   */
  facts?: (input: string) => string | null;
  /**
   * Les brouillons de réponse du brief (apps/sync/src/drafts.ts) : la réponse de la tâche d'après le texte reçu ; null :
   * la tâche échoue ; « OUTIL » : elle lance un outil (le service doit l'arrêter et jeter sa réponse). Sans lui, une réponse
   * signée « Thanh ».
   */
  drafts?: (input: string) => string | null;
  /**
   * Le cerveau rempli la nuit avec les mails (apps/sync/src/brainMail.ts) : la réponse de la tâche d'après le texte reçu ;
   * null : la tâche échoue ; « OUTIL » : elle lance un outil. Sans lui, rien n'est trouvé.
   */
  brainMail?: (input: string) => string | null;
  close: () => Promise<void>;
};

const USAGE = { input_tokens: 1000, output_tokens: 100, cache_read_tokens: 10 };

/** `keys.main` : la clé principale (« * » : n'importe laquelle) ; `keys.profiles` : la clé de chaque profil dédié. */
export async function startFakeHermes(keys: { main: string; profiles: Record<string, string> }): Promise<FakeHermes> {
  const browser: FakeBrowserControl = {
    enabled: false,
    registrations: [],
    tickets: new Map(),
    controllers: [],
    async command(session, action, args = {}) {
      const controller = browser.controllers.find((c) => c.session === session && !c.closed && !c.detached);
      if (!controller) throw new Error(`Aucun contrôleur pour la session ${session}`);
      const id = randomUUID();
      controller.send({ method: "browser.controller.command", params: { command_id: id, action, arguments: args, controller_id: "orion-mac", browser_profile_id: "default", tool_call_id: "call_1" } });
      const deadline = Date.now() + 35_000;
      for (;;) {
        const result = controller.frames.find((f) => f.method === "browser.controller.result" && f.params.command_id === id);
        if (result) return result.params;
        if (Date.now() > deadline) throw new Error(`Pas de résultat pour ${action}`);
        await sleep(50);
      }
    },
  };
  const fake: FakeHermes = { url: "", requests: [], runs: [], sessions: new Map(), delegations: [], jobs: [], stops: [], approvals: [], answers: [], healthDelayMs: 0, busy: 0, mainModel: "glm-5.3", servedBy: new Map(), browser, close: async () => {} };

  const server = createServer((req, res) => {
    handle(fake, keys, req, res).catch((e: unknown) => send(res, 500, { error: { message: String(e) } }));
  });
  server.on("upgrade", (req, socket) => upgrade(fake, req, socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () =>
    new Promise<void>((resolve) => {
      for (const d of fake.delegations) clearTimeout(d.timer);
      for (const run of fake.runs) for (const res of run.listeners) res.end();
      for (const c of browser.controllers) c.end();
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return fake;
}

async function handle(fake: FakeHermes, keys: { main: string; profiles: Record<string, string> }, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const profile = /^\/p\/([^/]+)/.exec(url.pathname)?.[1];
  const path = url.pathname.replace(/^\/p\/[^/]+/, "");
  const key = req.headers.authorization?.replace(/^Bearer /, "");
  fake.requests.push({ method: req.method ?? "GET", path: url.pathname, key });
  if (path === "/v1/health") {
    if (fake.healthDelayMs) await new Promise((resolve) => setTimeout(resolve, fake.healthDelayMs));
    return send(res, 200, { status: "ok", version: "faux" });
  }
  const expected = profile ? keys.profiles[profile] : keys.main;
  if (expected !== "*" && key !== expected) return send(res, 401, { error: { message: "unauthorized" } });

  if (path === "/v1/toolsets") return send(res, 200, { data: [{ name: "web", enabled: true }] });
  if (path === "/v1/capabilities") {
    const control = { enabled: fake.browser.enabled, protocol_version: 1, capabilities: ["browser_navigate", "browser_snapshot"] };
    return send(res, 200, { object: "hermes.api_server.capabilities", features: { browser_extension_control: control } });
  }
  if (req.method === "POST" && path === "/v1/browser-control/register") {
    if (!fake.browser.enabled) return send(res, 404, { error: { code: "browser_control_disabled" } });
    const b = (await body(req)) as Record<string, unknown>;
    if (b.protocol_version !== 1) return send(res, 400, { error: { code: "browser_control_protocol_unsupported" } });
    const known = fake.runs.some((r) => r.session === b.session_id) || fake.sessions.has(String(b.session_id));
    if (!known) return send(res, 403, { error: { code: "browser_control_session_forbidden" } });
    fake.browser.registrations.push(b);
    const ticket = randomUUID().replace(/-/g, "");
    fake.browser.tickets.set(ticket, String(b.session_id));
    return send(res, 201, { protocol_version: 1, ticket, ticket_expires_in_seconds: 30, ws_path: "/v1/browser-control/ws" });
  }
  if (path === "/v1/models") return send(res, 200, { object: "list", data: [{ id: "hermes-agent", object: "model" }] });
  const session = /^\/api\/sessions\/([^/]+)\/messages$/.exec(path);
  if (req.method === "GET" && session) {
    const rows = fake.sessions.get(decodeURIComponent(session[1])) ?? [];
    const limit = Number(url.searchParams.get("limit") ?? 500);
    return send(res, 200, { object: "list", data: rows.slice(-limit) });
  }
  const oneSession = /^\/api\/sessions\/([^/]+)$/.exec(path);
  if (req.method === "GET" && oneSession) {
    const id = decodeURIComponent(oneSession[1]);
    return send(res, 200, { object: "hermes.session", session: { id, model: fake.servedBy.get(id) ?? fake.mainModel } });
  }
  if (path.startsWith("/api/sessions/")) return send(res, 200, { ok: true });
  if (req.method === "GET" && path === "/api/model/options") return send(res, 200, { model: fake.mainModel, provider: "zai", providers: [] });

  const mine = (j: FakeJob) => j.profile === profile;
  if (req.method === "GET" && path === "/api/jobs") {
    const all = url.searchParams.get("include_disabled") === "true";
    return send(res, 200, { jobs: fake.jobs.filter((j) => mine(j) && (all || j.enabled)) });
  }
  const jobPath = /^\/api\/jobs\/([^/]+)$/.exec(path);
  const job = jobPath ? fake.jobs.find((j) => mine(j) && j.id === decodeURIComponent(jobPath[1])) : undefined;
  if (jobPath && !job) return send(res, 404, { error: "Job not found" });
  if (req.method === "GET" && job) return send(res, 200, { job });
  if (req.method === "PATCH" && job) {
    Object.assign(job, (await body(req)) as Partial<FakeJob>);
    return send(res, 200, { job });
  }

  if (req.method === "POST" && path === "/v1/runs") {
    const b = (await body(req)) as { input: unknown; instructions?: string; session_id: string };
    const received = b.instructions ?? "";
    const guarded = received.startsWith(GUARD);
    const own = guarded ? received.slice(GUARD.length).replace(/^\n\n/, "") : received;
    const cut = own.startsWith(ONGOING_HEAD) ? 0 : own.indexOf(`\n\n${ONGOING_HEAD}`);
    const run: FakeRun = {
      id: `run_${randomUUID().slice(0, 8)}`,
      input: textOf(b.input),
      instructions: cut < 0 ? own : own.slice(0, cut),
      guarded,
      received,
      ongoing: cut < 0 ? "" : own.slice(cut).trim(),
      fields: Object.keys(b).sort(),
      session: b.session_id,
      profile,
      status: "started",
      output: "",
      events: [],
      pending: [],
      listeners: new Set(),
    };
    fake.runs.push(run);
    setTimeout(() => void play(fake, run), 50);
    return send(res, 202, { run_id: run.id, status: "started" });
  }

  const m = /^\/v1\/runs\/([^/]+)(?:\/([a-z]+))?$/.exec(path);
  const run = m ? fake.runs.find((r) => r.id === m[1]) : undefined;
  if (!m || !run) return send(res, 404, { error: { message: "not_found" } });
  const action = m[2];
  const done = run.status === "completed";

  if (req.method === "GET" && !action) {
    const error = run.status === "failed" ? run.events.findLast((e) => e.event === "run.failed")?.error : undefined;
    return send(res, 200, { run_id: run.id, status: run.status, output: done ? run.output : undefined, pending_controls: run.pending, usage: done ? USAGE : undefined, ...(error ? { error } : {}) });
  }
  if (req.method === "GET" && action === "events") {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const e of run.events) res.write(`data: ${JSON.stringify(e)}\n\n`);
    if (["completed", "failed", "cancelled"].includes(run.status)) return void res.end();
    run.listeners.add(res);
    req.on("close", () => run.listeners.delete(res));
    return;
  }
  if (req.method === "POST" && action === "stop") {
    fake.stops.push(run.id);
    if (!["completed", "failed", "cancelled"].includes(run.status)) {
      run.status = "cancelled";
      run.pending = [];
      emit(run, { event: "run.cancelled" });
      run.resume?.("");
    }
    return send(res, 200, { ok: true });
  }
  if (req.method === "POST" && action === "approval") {
    const b = (await body(req)) as Record<string, unknown>;
    fake.approvals.push({ run: run.id, ...b });
    run.resume?.(String(b.choice));
    return send(res, 200, { ok: true });
  }
  if (req.method === "POST" && action === "clarify") {
    const b = (await body(req)) as Record<string, unknown>;
    fake.answers.push({ run: run.id, ...b });
    if (!run.pending.some((p) => p.prompt_id === b.request_id)) return send(res, 200, { status: "already_resolved" });
    run.resume?.(String(b.answer));
    return send(res, 200, { status: "ok" });
  }
  send(res, 404, { error: { message: "not_found" } });
}

// ---------------------------------------------------------------- Ce que fait un run

/** Ce que Hermes 0.22.5 laisse quand toute sa chaîne de moteurs est saturée (relevé sur le serveur, ticket 21). */
export const OVERLOADED = "Error code: 429 - {'error': {'code': '1305', 'message': 'The service may be temporarily overloaded, please try again later'}}";

async function play(fake: FakeHermes, run: FakeRun): Promise<void> {
  run.status = "running";
  const t = run.input;
  const name = /À toi, ([^ :]+)/.exec(t)?.[1] ?? "Agent";

  if (fake.busy > 0 && !run.instructions.startsWith("Tu répartis la parole") && !t.startsWith("Appelle ton outil memory")) {
    fake.busy--;
    run.status = "failed";
    emit(run, { event: "run.failed", error: OVERLOADED });
    return;
  }

  if (t.startsWith("Appelle ton outil memory")) {
    // Ticket #19 : le service fait écrire la mémoire par l'outil memory, un appel par ligne.
    for (const line of t.split("\n").filter((l) => l.startsWith("{"))) {
      const ok = fake.memoryTool?.(JSON.parse(line), run.profile) ?? false;
      addRow(fake, run.session, { role: "tool", tool_name: "memory", content: JSON.stringify(ok ? { success: true } : { success: false, error: "No entry matched." }) });
    }
    run.output = "Fait.";
  } else if (t.startsWith("[Orion] L'utilisateur demande d'arrêter")) {
    for (const d of fake.delegations.filter((x) => x.session === run.session && !x.done)) finishDelegation(fake, d, "interrupted");
    run.output = "Arrêtées.";
  } else if (t.startsWith("[Orion] Ta routine") && !/supprime/i.test(t)) {
    if (/en panne/i.test(t)) {
      run.status = "failed";
      emit(run, { event: "run.failed", error: "Le modèle ne répond pas." });
      return;
    }
    const subjects = [...t.matchAll(/sujet « ([^»]*) »/g)].map((m) => m[1]);
    run.output = /rien à dire/i.test(t) ? "[SILENT]" : `Résumé : ${subjects.join(" ; ") || "c'est arrivé"}.`;
  } else if (/sous-tâches que tu as lancées/.test(t)) {
    run.output = `${name} : Voici la synthèse des sous-tâches.`;
  } else if (t.startsWith("[Mission confiée")) {
    if (/patience/i.test(t) && !(await work(run, 4000))) return;
    emit(run, { event: "tool.started", tool: "web_search", preview: "devis déménagement" });
    emit(run, { event: "tool.completed", tool: "web_search", duration: 0.5 });
    run.output = /demande-moi/i.test(t) ? "J'ai trois devis, mais il me manque une chose.\n\n**BESOIN DE TOI :** Quel est ton budget maximum ?" : "Voici le tableau des devis.";
  } else if (t.startsWith("[Réponse de l'utilisateur à ta question]")) {
    if (/patience/i.test(t) && !(await work(run, 4000))) return;
    const said = /^« (.*) »$/m.exec(t)?.[1] ?? "";
    run.output = /encore/i.test(said) ? "Merci.\nBESOIN DE TOI : Et pour quelle date ?" : `Voici le tableau des devis, avec ton budget (${said}).`;
  } else if (/^\[Compte rendu de mission/m.test(t)) {
    run.output = "Voici ce que Marc a trouvé.";
  } else if (run.instructions.startsWith("Tu relis les demandes")) {
    // Le rêve de nuit : une idée sur les messages qui parlent de factures, et une sans preuve, que le service doit écarter.
    const refs = [...t.matchAll(/^\[(m\d+)\][^\n]*factures/gim)].map((m) => m[1]);
    const ideas = refs.length >= 2 ? [{ nom: "Point des factures", consigne: "Fais le point sur les factures à payer.", horaire: "0 8 * * 1", reperes: refs, raison: "Tu me demandes chaque lundi le point sur tes factures." }] : [];
    ideas.push({ nom: "Idée inventée", consigne: "Rien.", horaire: "0 9 * * *", reperes: ["m999"], raison: "Sans preuve." });
    run.output = JSON.stringify({ idees: ideas });
  } else if (run.instructions.startsWith("Tu relis des échanges")) {
    // Le carnet d'erreurs, la nuit : une leçon sur l'échange où l'utilisateur dit « HT », et une sans échange, que le
    // service doit écarter.
    const ref = /^\[(e\d+)\][^\n]*\nRéponse : [^\n]*\nUtilisateur : [^\n]*\bHT\b/m.exec(t)?.[1];
    const lessons = ref ? [{ repere: ref, erreur: "J'ai donné le prix TTC.", pourquoi: "Tu factures en HT.", lecon: "Pour un devis, je donne d'abord le HT." }] : [];
    lessons.push({ repere: "e999", erreur: "Inventée.", pourquoi: "Sans échange.", lecon: "Rien." });
    run.output = JSON.stringify({ lecons: lessons });
  } else if (run.instructions.startsWith("Tu relis des conversations récentes")) {
    const answer = fake.facts ? fake.facts(t) : JSON.stringify({ learned: [], outdated: [] });
    if (answer === null) {
      run.status = "failed";
      emit(run, { event: "run.failed", error: "Le modèle ne répond pas." });
      return;
    }
    run.output = answer;
  } else if (run.instructions.startsWith("Tu lis des mails pour tenir à jour le cerveau")) {
    const answer = fake.brainMail ? fake.brainMail(t) : JSON.stringify({ notes: [], done: [] });
    if (answer === null) {
      run.status = "failed";
      emit(run, { event: "run.failed", error: "Le modèle ne répond pas." });
      return;
    }
    if (answer === "OUTIL") {
      emit(run, { event: "tool.started", tool: "mcp_orion_brain_brain_note", preview: "brain_note" });
      addRow(fake, run.session, { role: "tool", tool_name: "mcp_orion_brain_brain_note", content: "{}" });
      if (!(await work(run, 3000))) return;
      emit(run, { event: "tool.completed", tool: "mcp_orion_brain_brain_note", duration: 3 });
      run.output = JSON.stringify({ notes: [], done: [] });
    } else run.output = answer;
  } else if (run.instructions.startsWith("Tu prépares un brouillon de réponse")) {
    const answer = fake.drafts ? fake.drafts(t) : "Bonjour,\n\nC'est noté, je vous envoie ça.\n\nThanh";
    if (answer === null) {
      run.status = "failed";
      emit(run, { event: "run.failed", error: "Le modèle ne répond pas." });
      return;
    }
    if (answer === "OUTIL") {
      emit(run, { event: "tool.started", tool: "mcp_orion_apps_COMPOSIO_MULTI_EXECUTE_TOOL", preview: "GMAIL_SEND_EMAIL" });
      addRow(fake, run.session, { role: "tool", tool_name: "mcp_orion_apps_COMPOSIO_MULTI_EXECUTE_TOOL", content: "{}" });
      if (!(await work(run, 3000))) return;
      emit(run, { event: "tool.completed", tool: "mcp_orion_apps_COMPOSIO_MULTI_EXECUTE_TOOL", duration: 3 });
      run.output = "C'est envoyé.";
    } else run.output = answer;
  } else if (run.instructions.startsWith("Tu écris des titres de fiches")) {
    // Les titres en français des savoir-faire (skills.ts) : « Titre de <nom> », sauf pour un nom qui contient « muet ».
    const names = [...t.matchAll(/^- ([a-z0-9-]+) : /gm)].map((m) => m[1]).filter((n) => !n.includes("muet"));
    run.output = JSON.stringify(Object.fromEntries(names.map((n) => [n, { title: `Titre de ${n}.`, summary: `Sert à ${n}.` }])));
  } else if (run.instructions.startsWith("Tu répartis la parole")) {
    run.output = "```json\n" + JSON.stringify(decide(t)) + "\n```";
    if (/triage cassé/i.test(t)) run.output = "Je ne sais pas trop.";
  } else if ((/préviens-moi quand la mairie/i.test(t) && !t.includes("[Orion]")) || t.includes("[Orion] C'est le moment prévu : relancer la mairie")) {
    // Une attente (waits.ts) : un bloc orion-wait sur une date, dans 5 jours ; relancé, il attend de nouveau.
    const until = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const wait = { what: "relancer la mairie", until, then: "Relance-la et dis-le au groupe." };
    run.output = `${name} : Je relance la mairie dans 5 jours si elle n'a pas répondu.\n\n\`\`\`orion-wait\n${JSON.stringify(wait)}\n\`\`\``;
  } else if (/délègue/i.test(t)) {
    emit(run, { event: "tool.started", tool: "delegate_task", preview: "2 tasks: Chercher A | Chercher B" });
    const d: FakeDelegation = { id: `deleg_${randomUUID().slice(0, 8)}`, session: run.session, goals: ["Chercher A. Avec des détails.", "Chercher B"], done: false, timer: undefined as never };
    const dispatch = { status: "dispatched", mode: "background", count: 2, delegation_id: d.id, goals: d.goals };
    addRow(fake, run.session, { role: "tool", tool_name: "delegate_task", content: JSON.stringify(dispatch) });
    d.timer = setTimeout(() => finishDelegation(fake, d, "completed"), /lentement/i.test(t) ? 8000 : 1500);
    fake.delegations.push(d);
    emit(run, { event: "tool.completed", tool: "delegate_task", duration: 0 });
    run.output = `${name} : C'est parti, je reviens vers toi.`;
  } else if (/rappelle-moi/i.test(t)) {
    emit(run, { event: "tool.started", tool: "cronjob_manage", preview: "create" });
    const job: FakeJob = {
      id: randomUUID().replace(/-/g, "").slice(0, 12),
      name: "Rappel de test",
      deliver: "origin",
      enabled: true,
      state: "scheduled",
      created_at: new Date().toISOString(),
      last_run_at: null,
      last_status: null,
      next_run_at: new Date(Date.now() + 60_000).toISOString(),
      profile: run.profile,
    };
    fake.jobs.push(job);
    const created = { success: true, job_id: job.id, name: job.name, schedule: "once in 1m", deliver: job.deliver, message: `Cron job '${job.name}' created.` };
    addRow(fake, run.session, { role: "tool", tool_name: "cronjob_manage", content: JSON.stringify(created) });
    emit(run, { event: "tool.completed", tool: "cronjob_manage", duration: 0 });
    run.output = `${name} : C'est noté, je te le rappellerai.`;
  } else if (t.includes("Concertation avant de répondre")) {
    emit(run, { event: "message.interim", text: "Je vérifie les prix" });
    emit(run, { event: "tool.started", tool: "web_search", preview: "prix des trains" });
    if (/lentement/i.test(t) && !(await work(run, 4000))) return;
    emit(run, { event: "tool.completed", tool: "web_search", duration: 0.5 });
    run.output = /rien à dire/i.test(t) ? "PASS" : `${name} : Le train coûte **35 €**.`;
  } else if (/supprime|nettoie/i.test(t)) {
    // « nettoie » : une demande que Hermes décrit en mots simples, sans commande (actions.ts, `readable`).
    const what = /nettoie/i.test(t) ? { description: "Supprimer les fichiers temporaires du téléchargement" } : { command: "rm -rf /tmp/essai" };
    const control = { kind: "approval", prompt_id: `prm_${randomUUID().slice(0, 6)}`, execution_generation: 1, ...what, choices: ["once", "deny"] };
    run.status = "waiting_for_approval";
    run.pending = [control];
    emit(run, { event: "approval.request", ...control });
    const choice = await waitFor(run);
    if (run.status === "cancelled") return;
    run.status = "running";
    run.pending = [];
    run.output = `${name} : ${choice === "deny" ? "Rien supprimé." : "C'est supprimé."}`;
  } else if (/question/i.test(t)) {
    const control = {
      kind: "clarify",
      prompt_id: `clr_${randomUUID().slice(0, 6)}`,
      execution_generation: 1,
      question: 'Quel jour ?\nReply "skip" to skip this question.',
      choices: ["Samedi (Recommended)", "Dimanche"],
    };
    run.pending = [control];
    emit(run, { event: "clarify.request", ...control });
    const answer = await waitFor(run);
    if (run.status === "cancelled") return;
    run.pending = [];
    emit(run, { event: "clarify.settled", prompt_id: control.prompt_id });
    run.output = `${name} : Va pour ${answer}.`;
  } else {
    if (/patience/i.test(t) && !(await work(run, 4000))) return;
    const helped = t.includes("Concertation du groupe") ? "avec l'apport du groupe" : "seule";
    const said = [...t.matchAll(/L'utilisateur : (.*)/g)].at(-1)?.[1] ?? "";
    run.output = `${name} : Réponse ${helped} à « ${said} ».`;
  }

  for (const word of run.output.split(/(?<= )/)) {
    if (run.status === "cancelled") return;
    emit(run, { event: "message.delta", delta: word });
    await sleep(5);
  }
  if (run.status === "cancelled") return;
  run.status = "completed";
  emit(run, { event: "run.completed", output: run.output, usage: USAGE });
}

function addRow(fake: FakeHermes, session: string, row: Omit<FakeRow, "timestamp">): void {
  const rows = fake.sessions.get(session) ?? [];
  rows.push({ ...row, timestamp: Date.now() / 1000 });
  fake.sessions.set(session, rows);
}

/** Le retour des sous-tâches, rangé dans la session comme le fait Hermes (sans relancer l'agent). */
function finishDelegation(fake: FakeHermes, d: FakeDelegation, status: string): void {
  if (d.done) return;
  d.done = true;
  clearTimeout(d.timer);
  const tasks = d.goals.map((goal, i) => [``, `--- ${status === "completed" ? "✓" : "✗"} TASK ${i + 1}/${d.goals.length}: ${goal}  (status=${status}, api_calls=3, ${12.5 + i}s) ---`, `Résultat ${i + 1}`]);
  const content = [`[ASYNC DELEGATION BATCH COMPLETE — ${d.id}]`, "A background fan-out unit you dispatched earlier has finished.", ...tasks.flat()].join("\n");
  addRow(fake, d.session, { role: "user", content, display_kind: "async_delegation_complete" });
}

/** La décision du choix des participants, d'après la liste des membres (« - id : nom, rôle ») et le message. */
function decide(t: string): Record<string, unknown> {
  const members = [...t.matchAll(/^- (\S+) : [^,\n]+, (.*)$/gm)].map((m) => ({ id: m[1], master: m[2].startsWith("agent maître") }));
  const experts = members.filter((m) => !m.master);
  const message = /Nouveau message de l'utilisateur : « ([\s\S]*?) »/.exec(t)?.[1] ?? "";
  const scores = Object.fromEntries(members.map((m) => [m.id, 0.2]));
  if (/merci/i.test(message)) return { reply: false, scores: {}, why: "Un simple merci." };
  const first = experts[0] ?? members[0];
  if (/budget|voyage/i.test(message) && experts.length >= 2) {
    scores[experts[0].id] = 0.9;
    scores[experts[1].id] = 0.75;
    return { reply: true, scores, lead: experts[0].id, why: "Deux rôles concernés." };
  }
  scores[first.id] = 0.85;
  return { reply: true, scores, lead: first.id, why: "Un seul rôle concerné." };
}

/** Travaille `ms` ; renvoie false si le run a été arrêté entre-temps. */
async function work(run: FakeRun, ms: number): Promise<boolean> {
  await Promise.race([sleep(ms), waitFor(run)]);
  return run.status !== "cancelled";
}

function waitFor(run: FakeRun): Promise<string> {
  return new Promise((resolve) => {
    run.resume = (answer) => {
      run.resume = undefined;
      resolve(answer);
    };
  });
}

function emit(run: FakeRun, data: Record<string, unknown>): void {
  run.events.push(data);
  for (const res of run.listeners) res.write(`data: ${JSON.stringify(data)}\n\n`);
  if (/^run\.(completed|failed|cancelled)$/.test(String(data.event))) for (const res of run.listeners) res.end();
}

function textOf(input: unknown): string {
  if (typeof input === "string") return input;
  if (!Array.isArray(input)) return JSON.stringify(input);
  return input
    .map((m: { content?: { text?: string; image_url?: { url: string } }[] }) => (m.content ?? []).map((p) => p.text ?? `[image ${p.image_url?.url.length ?? 0}]`).join(" "))
    .join("\n");
}

async function body(req: IncomingMessage): Promise<unknown> {
  let s = "";
  for await (const chunk of req as AsyncIterable<Buffer>) s += chunk.toString("utf8");
  return s ? JSON.parse(s) : {};
}

function send(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
}

// ---------------------------------------------------------------- Le WebSocket du contrôleur du navigateur

const TICKET_PREFIX = "hermes-browser-control-ticket.";

/** `GET /v1/browser-control/ws` : le ticket dans `Sec-WebSocket-Protocol`, échangé une fois, comme chez Hermes. */
function upgrade(fake: FakeHermes, req: IncomingMessage, socket: Duplex): void {
  const protocols = String(req.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((p) => p.trim());
  const ticket = protocols.find((p) => p.startsWith(TICKET_PREFIX))?.slice(TICKET_PREFIX.length) ?? "";
  const session = fake.browser.tickets.get(ticket);
  if (new URL(req.url ?? "/", "http://localhost").pathname !== "/v1/browser-control/ws" || !protocols.includes("hermes-browser-control-v1") || !session) {
    socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return;
  }
  fake.browser.tickets.delete(ticket);
  const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(
    ["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, "Sec-WebSocket-Protocol: hermes-browser-control-v1", "", ""].join("\r\n"),
  );
  const controller: FakeController = {
    session,
    frames: [],
    detached: false,
    closed: false,
    send: (frame) => socket.write(wsFrame(JSON.stringify(frame))),
    end: () => socket.destroy(),
  };
  fake.browser.controllers.push(controller);
  let buffer = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let frame = wsRead(buffer); frame; frame = wsRead(buffer)) {
      buffer = buffer.subarray(frame.length);
      if (frame.opcode === 8) {
        controller.closed = true;
        socket.end();
        return;
      }
      if (frame.opcode !== 1) continue;
      const message = JSON.parse(frame.payload.toString("utf8"));
      controller.frames.push(message);
      if (message.method === "browser.controller.detach") controller.detached = true;
    }
  });
  socket.on("close", () => (controller.closed = true));
  socket.on("error", () => (controller.closed = true));
}

/** Une trame texte du serveur (sans masque). */
export function wsFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const n = payload.length;
  const header = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 0xff]) : Buffer.concat([Buffer.from([0x81, 127]), bigLength(n)]);
  return Buffer.concat([header, payload]);
}

function bigLength(n: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
}

/** Une trame complète du client (masquée), ou null s'il en manque encore. */
export function wsRead(buffer: Buffer): { opcode: number; payload: Buffer; length: number } | null {
  if (buffer.length < 2) return null;
  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  let size = buffer[1] & 0x7f;
  let offset = 2;
  if (size === 126) {
    if (buffer.length < 4) return null;
    size = buffer.readUInt16BE(2);
    offset = 4;
  } else if (size === 127) {
    if (buffer.length < 10) return null;
    size = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }
  const maskSize = masked ? 4 : 0;
  if (buffer.length < offset + maskSize + size) return null;
  const mask = buffer.subarray(offset, offset + maskSize);
  const payload = Buffer.from(buffer.subarray(offset + maskSize, offset + maskSize + size));
  if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
  return { opcode, payload, length: offset + maskSize + size };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
