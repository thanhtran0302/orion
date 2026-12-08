/**
 * Les réponses que les appareils mènent eux-mêmes (conversations directes) : l'appareil qui lance le run demande au
 * service de le suivre (`/runs/watch`), en lecture seule. Le service prévient (push.ts) quand la réponse est prête,
 * ou qu'un agent attend un feu vert ou pose une question, même si l'iPhone qui l'a lancée dort.
 *
 * Si l'appareil n'a pas écrit la fin 15 s après (iPhone en veille, app fermée), le service l'écrit à sa place : les
 * autres appareils la voient. Il n'écrit rien d'autre : la réponse reste à l'appareil qui la mène, qui la reprend
 * à son retour. Un run que Hermes ne connaît plus, ou un Hermes muet pendant 10 minutes, a aussi sa fin écrite :
 * jamais une bulle en cours pour toujours. La clé de Hermes (ou du profil) est celle que garde le service (auth.ts) ; celle qu'envoie encore une
 * app d'avant les comptes sert en secours, en mémoire le temps du suivi, jamais écrite.
 * Un redémarrage du service arrête les suivis : l'appareil les redemande quand il reprend un run.
 * Un feu vert ou une question annoncés portent une référence (actions.ts) : un bouton de la notification y répond, par
 * le service, avec la clé du suivi.
 * Les niveaux de confiance (ticket 7, trust.ts) : une approbation que le niveau de l'agent ou une autorisation règle,
 * le service y répond lui-même (`once`, jamais `always`), sans notification, et l'écrit (`answer`) : la carte devient
 * « Autorisé seul ». Les autres vont au journal quand elles quittent l'attente, avec la réponse de l'appareil.
 */
import { answeredIn, deadline, readable, register, type Outcome, type PushAction, type Reply } from "./actions.ts";
import { keyFor } from "./auth.ts";
import { linkCrons, sessionOf } from "./crons.ts";
import { record, write } from "./db.ts";
import { FORGOTTEN, INTERRUPTED, SERVICE_DEVICE } from "./groups.ts";
import { AgentError, Hermes, type HermesRun } from "./hermes/api.ts";
import { notify, plain } from "./push.ts";
import { memoryAfter, memoryBefore, memoryForget } from "./memoryJournal.ts";
import { log } from "./journal.ts";
import { deviceNameOf, writerOf } from "./db.ts";
import { answerByTrust, approvalDetail, commandWord, decide, MASTER, trustAvailable, type Caller } from "./trust.ts";

export type WatchRequest = {
  conversationId: string;
  messageId: string;
  runId: string;
  /** Le nom de l'agent qui répond, pour la notification. */
  agentName: string;
  /** Le nom du groupe, pour une réponse de groupe menée par l'appareil. */
  title?: string;
  profile?: string;
  /** La clé du profil, qu'envoie encore une app d'avant les comptes. */
  key?: string;
  /**
   * L'agent qui répond : pour son niveau de confiance (ticket 7), et pour que l'historique de la mémoire dise qui a
   * retenu quoi (ticket #19). Une app d'avant ne l'envoie pas : celui de la conversation.
   */
  agentId?: string;
};

type Deps = {
  hermesUrl: string;
  serialize: <T>(task: () => Promise<T>) => Promise<T>;
  broadcast: (rev: number) => void;
};

const POLL_MS = Number(process.env.WATCH_POLL_MS ?? 3000);
/** Le temps laissé à l'appareil pour écrire lui-même la fin de la réponse. */
const GRACE_MS = Number(process.env.WATCH_GRACE_MS ?? 15_000);
const MAX_MS = 12 * 3600_000;
/** Hermes injoignable aussi longtemps : la réponse ne reviendra pas. */
const SILENT_MS = Number(process.env.WATCH_SILENT_MS ?? 10 * 60_000);
const SILENT = "L'agent de ton serveur ne répond plus depuis 10 minutes : cette réponse est perdue. Réessaie.";
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);

let deps: Deps;
/** Les runs suivis, par message : un run plus récent pour le même message (reprise) remplace l'ancien. */
const watching = new Map<string, string>();

export function startWatching(next: Deps): void {
  deps = next;
}

export function watchedRuns(): number {
  return watching.size;
}

export function watchRun(token: string | undefined, request: WatchRequest): void {
  if (watching.get(request.messageId) === request.runId) return;
  watching.set(request.messageId, request.runId);
  // La mémoire de Hermes au départ de la réponse : à la fin, ce qui a changé entre dans l'historique (ticket #19).
  memoryBefore(request.runId, request.profile ?? "");
  void keyFor(request.profile, request.profile ? request.key : token)
    .then((key) => follow(new Hermes(deps.hermesUrl, key, request.profile), request, token))
    .catch((e: unknown) => console.error(`Suivi du run ${request.runId} :`, e))
    .finally(() => {
      if (watching.get(request.messageId) === request.runId) watching.delete(request.messageId);
      memoryForget(request.runId);
    });
}

async function follow(client: Hermes, request: WatchRequest, token: string | undefined): Promise<void> {
  const started = Date.now();
  const announced = new Set<string>();
  /** Les approbations laissées à l'utilisateur, encore en attente : leur texte, pour le journal. */
  const asked = new Map<string, string>();
  let unknown = 0;
  let heard = Date.now();
  while (Date.now() - started < MAX_MS) {
    await sleep(POLL_MS);
    if (watching.get(request.messageId) !== request.runId) return;
    let run: HermesRun;
    try {
      run = await client.getRun(request.runId);
      unknown = 0;
      heard = Date.now();
    } catch (e) {
      // Inconnu deux fois de suite : Hermes l'a perdu (redémarré sans le garder). Injoignable : il redémarre sans doute,
      // et dira ensuite `interrupted` ; au bout de 10 minutes de silence, la réponse ne reviendra plus.
      if (e instanceof AgentError && e.status === 404 && ++unknown >= 2) return finish(request, { status: "lost", error: FORGOTTEN }, token, started);
      if (Date.now() - heard > SILENT_MS) return finish(request, { status: "lost", error: SILENT }, token, started);
      continue;
    }
    const controls = run.pending_controls ?? [];
    // Une approbation qui n'attend plus (réglée par un appareil, ou son délai passé) : au journal (ticket 7).
    for (const [prompt, detail] of asked) {
      if (controls.some((c) => str(c.prompt_id ?? c.request_id ?? c.id) === prompt)) continue;
      asked.delete(prompt);
      void journalApproval(request, prompt, detail).catch((e: unknown) => console.error("Journal d'une approbation :", e));
    }
    for (const control of controls) {
      const prompt = str(control.prompt_id ?? control.request_id ?? control.id) ?? String(announced.size);
      if (announced.has(prompt)) continue;
      announced.add(prompt);
      const question = control.kind === "clarify";
      // Les niveaux de confiance (ticket 7) : le service la règle lui-même si le niveau ou une autorisation le permet.
      if (!question && trustAvailable()) {
        if (await settledByTrust(client, request, control)) continue;
        asked.set(prompt, approvalDetail(control));
      }
      const id = `${request.messageId}:${prompt}`;
      void notify({
        id,
        conversationId: request.conversationId,
        title: question ? `${request.agentName} te pose une question` : `${request.agentName} attend ton feu vert`,
        subtitle: request.title,
        // Une demande de feu vert est technique (une commande) : la notification ne la montre que si Hermes la décrit
        // en entier, en mots simples (actions.ts).
        body: question ? plain(str(control.question) ?? "") : (readable(control) ?? "Ouvre Orion pour voir ce qu'il veut faire."),
        ...buttons(client, request, control, id),
      });
    }
    if (run.status && TERMINAL.has(run.status)) return finish(request, run, token, started);
  }
}

/**
 * Le run est fini : on prévient, puis on écrit la fin si l'appareil ne l'a pas fait. Les tâches planifiées que l'agent
 * a créées pendant la réponse sont reliées à la conversation (crons.ts). `lost` : Hermes ne le connaît plus, ou ne
 * répond plus (`error` dit lequel).
 */
async function finish(request: WatchRequest, run: HermesRun, token: string | undefined, started: number): Promise<void> {
  const completed = run.status === "completed";
  // Ce que la réponse a changé dans la mémoire de Hermes : écrit dans l'historique, défait si elle a été arrêtée.
  void memoryAfter(request.runId, run.status, { conversationId: request.conversationId, messageId: request.messageId, agentId: request.agentId });
  const output = typeof run.output === "string" ? stripSpeakerName(run.output, request.agentName) : "";
  const passed = completed && /^\W*pass\W*$/i.test(output.trim());
  if (completed && output && !passed) {
    void notify({ id: request.messageId, conversationId: request.conversationId, title: request.agentName, subtitle: request.title, body: plain(output) });
  }

  await sleep(GRACE_MS);
  const stored = await record("message", request.messageId);
  const m = stored?.data as Record<string, any> | null | undefined;
  if (completed && m) void scheduled(request, m, token, started).catch((e: unknown) => console.error("Tâches planifiées d'une réponse :", e));
  if (!m || m.status !== "running" || m.runId !== request.runId) return;
  // Un Stop donne `cancelled` ; `interrupted` est un redémarrage de Hermes, pas un arrêt voulu.
  m.status = passed ? "passed" : completed ? "done" : run.status === "cancelled" ? "stopped" : "error";
  if (completed && output) m.text = output;
  if (m.status === "error") m.error = run.status === "interrupted" ? INTERRUPTED : (str(run.error) ?? "La tâche a échoué.");
  const usage = run.usage;
  if (usage) m.usage = { input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cache_read_tokens };
  delete m.interim;
  for (const tool of m.tools ?? []) if (tool.status === "running") tool.status = completed ? "done" : "unknown";
  for (const question of m.questions ?? []) if (question.state === "pending") question.state = "closed";
  const rev = await deps.serialize(async () => (await write(SERVICE_DEVICE, [{ kind: "message", id: request.messageId, parent: request.conversationId, data: m, at: Date.now() }])).rev);
  deps.broadcast(rev);
}

/** Les tâches planifiées créées pendant cette réponse reviendront dans la conversation. */
async function scheduled(request: WatchRequest, reply: Record<string, any>, token: string | undefined, since: number): Promise<void> {
  const conversation = (await record("conversation", request.conversationId))?.data as Record<string, unknown> | null | undefined;
  const agentId = typeof reply.agentId === "string" ? reply.agentId : undefined;
  const sessionId = conversation ? sessionOf(conversation, agentId) : undefined;
  if (!sessionId) return;
  await linkCrons({ conversationId: request.conversationId, agentId, agentName: request.agentName, profile: request.profile, sessionId, token, key: request.key, since, messageId: request.messageId });
}

/**
 * Les boutons de la notification (actions.ts, ticket 8) : une demande que Hermes nomme (`prompt_id` et génération,
 * Hermes 0.22). La réponse part à Hermes avec la clé du suivi, comme celle de l'app.
 */
function buttons(client: Hermes, request: WatchRequest, control: Record<string, unknown>, alertId: string): { category?: string; action?: PushAction } {
  const question = control.kind === "clarify";
  const requestId = str(question ? (control.prompt_id ?? control.request_id) : (control.prompt_id ?? control.request_id ?? control.id));
  const generation = typeof control.execution_generation === "number" ? control.execution_generation : undefined;
  if (!requestId || generation === undefined) return {};
  const raw = Array.isArray(control.choices) ? control.choices.filter((c): c is string => typeof c === "string" && c.trim() !== "") : [];
  return register({
    kind: question ? "question" : "approval",
    alertId,
    conversationId: request.conversationId,
    title: request.agentName,
    subtitle: request.title,
    expiresAt: deadline(control),
    approvable: !question && readable(control) !== undefined,
    // Plusieurs choix à cocher, ou plus de 3 : seulement dans l'app.
    ...(question && control.multi_select !== true && raw.length >= 1 && raw.length <= 3 ? { choices: raw } : {}),
    target: { messageId: request.messageId, requestId, generation },
    answer: (reply) => answerRun(client, request, requestId, generation, reply),
  });
}

/** Répond à Hermes, si la demande attend encore : sinon, réglée ailleurs (la réponse le dit) ou plus attendue. */
async function answerRun(client: Hermes, request: WatchRequest, requestId: string, generation: number, reply: Reply): Promise<Outcome> {
  let run: HermesRun;
  try {
    run = await client.getRun(request.runId);
  } catch (e) {
    if (e instanceof AgentError && e.status === 404) return "gone";
    throw e;
  }
  const waiting = (run.pending_controls ?? []).some((c) => str(c.prompt_id ?? c.request_id ?? c.id) === requestId);
  if (!waiting || (run.status && TERMINAL.has(run.status))) return (await answeredIn(request.messageId, requestId)) ? "elsewhere" : "gone";
  if (reply.action === "approve" || reply.action === "deny") {
    await client.approve(request.runId, requestId, generation, reply.action === "approve" ? "once" : "deny");
    return "done";
  }
  const taken = await client.clarify(request.runId, requestId, generation, reply.action === "choice" ? reply.label : reply.text);
  if (taken) return "done";
  return (await answeredIn(request.messageId, requestId)) ? "elsewhere" : "gone";
}

function str(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}

// ---------------------------------------------------------------- Les niveaux de confiance (ticket 7)

/** L'agent de la réponse : celui que l'app nomme, sinon celui de la conversation directe, sinon Orion. */
async function callerOf(request: WatchRequest): Promise<Caller> {
  let agentId = request.agentId;
  if (!agentId) {
    const conversation = (await record("conversation", request.conversationId))?.data as { kind?: unknown; agentIds?: unknown } | null | undefined;
    const ids = Array.isArray(conversation?.agentIds) ? conversation.agentIds : [];
    agentId = conversation?.kind === "direct" && typeof ids[0] === "string" ? ids[0] : MASTER;
  }
  return { agentId, conversationId: request.conversationId, messageId: request.messageId, via: "reply" };
}

/**
 * Une approbation que le niveau ou une autorisation règle : `once` à Hermes, un enregistrement `answer` pour les
 * appareils, une ligne au journal, pas de notification. Faux s'il faut demander (ou si Hermes ne la nomme pas).
 */
async function settledByTrust(client: Hermes, request: WatchRequest, control: Record<string, unknown>): Promise<boolean> {
  const requestId = str(control.prompt_id ?? control.request_id ?? control.id);
  const generation = typeof control.execution_generation === "number" ? control.execution_generation : undefined;
  if (!requestId || generation === undefined) return false;
  const caller = await callerOf(request);
  const detail = approvalDetail(control);
  const decision = await decide("agent.approval", caller, { command: detail });
  if (decision.verdict !== "allow") return false;
  try {
    await client.approve(request.runId, requestId, generation, "once");
  } catch (e) {
    console.error(`Approbation par le niveau de confiance (${request.runId}) :`, e instanceof Error ? e.message : e);
    return false;
  }
  await answerByTrust({ conversationId: request.conversationId, messageId: request.messageId, requestId, generation }, decision).catch((e: unknown) => console.error("Approbation, enregistrement :", e));
  const word = commandWord(detail);
  void log({
    agentId: caller.agentId,
    agentName: request.agentName,
    conversationId: request.conversationId,
    area: "agent",
    action: "command",
    summary: `a fait une action sur son ordinateur${word ? ` (« ${word} »)` : ""}`,
    decision: "auto",
    rule: decision.rule,
    ...(decision.grant ? { detail: { ruleLabel: decision.grant.label } } : {}),
  });
  return true;
}

/** Une approbation laissée à l'utilisateur qui n'attend plus : sa réponse, lue dans la réponse quelques secondes après. */
async function journalApproval(request: WatchRequest, requestId: string, detail: string): Promise<void> {
  await sleep(5000);
  const m = (await record("message", request.messageId))?.data as { approvals?: { requestId?: string; state?: string; answer?: string; deviceName?: string }[] } | null | undefined;
  const approval = m?.approvals?.find((a) => a.requestId === requestId);
  const answered = approval?.state === "answered";
  const writer = answered && !approval?.deviceName ? await writerOf("message", request.messageId) : undefined;
  const device = approval?.deviceName ?? (writer ? await deviceNameOf(writer) : undefined);
  const word = commandWord(detail);
  const caller = await callerOf(request);
  await log({
    agentId: caller.agentId,
    agentName: request.agentName,
    conversationId: request.conversationId,
    area: "agent",
    action: "command",
    summary: `${answered && approval?.answer !== "deny" ? "a fait" : "voulait faire"} une action sur son ordinateur${word ? ` (« ${word} »)` : ""}`,
    decision: !answered ? "expired" : approval?.answer === "deny" ? "denied" : "approved",
    rule: "card",
    ...(device ? { device } : {}),
  });
}

function stripSpeakerName(text: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`^\\s*(\\*\\*)?${escaped}(\\*\\*)?\\s*[:：]\\s*`, "i"), "");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
