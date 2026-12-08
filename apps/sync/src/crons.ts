/**
 * Les tâches planifiées qu'un agent crée dans une conversation (outil cronjob_manage de Hermes : un rappel à 8 h 45, un
 * résumé chaque matin…) : leur résultat revient dans cette conversation, avec une notification. Hermes ne sait pas l'y
 * envoyer lui-même : son API, par où passe Orion, ne reçoit que les réponses à ses propres demandes. Il se rabat alors
 * sur une messagerie (Discord…), et sans messagerie ne l'envoie nulle part. Le service s'en charge :
 * - à la fin d'une réponse où l'agent en a créé (watch.ts pour une conversation directe, groups.ts pour un groupe), il
 *   lit la session de l'agent et relie chaque tâche à la conversation (table crons). Celles qui devaient revenir là où
 *   elles ont été créées (`deliver` origin) ne partent plus ailleurs : elles passent en `local` ;
 * - toutes les minutes, il regarde quand chacune a tourné (`/api/jobs`). Après un passage, il lit ce qu'elle a produit
 *   par le tableau de bord de Hermes (`hermes serve`, comme les fichiers des agents, files.ts) : les comptes rendus de
 *   la tâche (`/api/fs/list` sur cron/output/<tâche>), puis le dernier (`/api/fs/download`). Il l'écrit dans la
 *   conversation comme un message de l'agent (`reminder`), et prévient (push.ts) ;
 * - une tâche supprimée, finie (un seul passage) ou dont la conversation a été supprimée est oubliée.
 * La session de l'agent n'a pas vu ce message : les apps le lui donnent avec le message suivant de l'utilisateur.
 */
import { devicesAvailable, keyFor } from "./auth.ts";
import { cronLinks, force, linkCron, markCronRun, messagesOf, record, unlinkCron, type CronLink } from "./db.ts";
import { SERVICE_DEVICE } from "./groups.ts";
import { Hermes, type CronJob, type SessionMessage } from "./hermes/api.ts";
import { cronOutputDir, dashboardAvailable, listDir, readText } from "./hermes/dashboard.ts";
import { notify, plain } from "./push.ts";
import { reminderButtons } from "./reminders.ts";
import { knownRoutine, noteAgentChanges, noteOutcome, routineKey, routinesAvailable, type AgentChange } from "./routines.ts";

const POLL_MS = Number(process.env.CRONS_POLL_MS ?? 60_000);
/** Un passage dont le compte rendu n'est pas encore lisible : on le réessaie pendant 10 minutes, puis on le laisse. */
const PATIENCE_MS = 10 * 60_000;
/** Les passages d'avant la liaison ne sont pas repris, à ce délai près (une tâche lancée juste après sa création). */
const BEFORE_LINK_MS = 10 * 60_000;
/** L'outil de Hermes qui crée les tâches (cronjob avant Hermes 0.22). */
const TOOLS = new Set(["cronjob_manage", "cronjob"]);

type Deps = {
  hermesUrl: string;
  serialize: <T>(task: () => Promise<T>) => Promise<T>;
  broadcast: (rev: number) => void;
};

let deps: Deps;

/** Le service ramène les tâches planifiées : il a le tableau de bord de Hermes et sa propre clé. */
export function cronsAvailable(): boolean {
  return dashboardAvailable() && devicesAvailable();
}

export function startCrons(next: Deps): void {
  deps = next;
  if (!cronsAvailable()) return;
  const tick = () => {
    void poll()
      .catch((e: unknown) => console.error("Tâches planifiées :", e))
      .finally(() => setTimeout(tick, POLL_MS).unref());
  };
  setTimeout(tick, Math.min(POLL_MS, 5000)).unref();
}

export function isCronTool(name: string | undefined): boolean {
  return TOOLS.has(name ?? "");
}

// ---------------------------------------------------------------- Relier une tâche à sa conversation

/** Où l'agent vient de parler : de quoi lire sa session. */
export type CronSource = {
  conversationId: string;
  /** Absent : l'assistant d'une conversation libre. */
  agentId?: string;
  agentName?: string;
  profile?: string;
  sessionId: string;
  /** La clé de la requête, et celle du profil qu'envoie encore une app d'avant les comptes : en secours. */
  token?: string;
  key?: string;
  /** Le début de la réponse (ms). */
  since: number;
  /** La réponse : la carte « Programmé » s'y écrit (routines.ts). */
  messageId?: string;
};

/**
 * Relie à la conversation les tâches que l'agent vient de créer, et note sur sa réponse ce qu'il a créé, modifié ou
 * supprimé (la carte « Programmé », routines.ts). Ne rejette jamais.
 */
export async function linkCrons(source: CronSource): Promise<void> {
  if (!cronsAvailable()) return;
  try {
    const client = new Hermes(deps.hermesUrl, await keyFor(source.profile, source.profile ? source.key : source.token), source.profile);
    const changes: { key: string; action: AgentChange["action"]; job?: CronJob; name: string }[] = [];
    for (const { id, name } of createdIn(await client.sessionMessages(source.sessionId, 60), source.since - 60_000)) {
      const key = routineKey(source.profile ?? "", id);
      const job = await client.job(id);
      if (!job) {
        // Elle n'existe plus : l'agent l'a supprimée (si le service la connaissait).
        const before = knownRoutine(key);
        if (before) changes.push({ key, action: "deleted", name: before.name });
        continue;
      }
      const linked = await linkCron({
        profile: source.profile ?? "",
        jobId: id,
        conversationId: source.conversationId,
        agentId: source.agentId ?? null,
        agentName: source.agentName ?? null,
        name: job.name || name || "Tâche planifiée",
        linkedAt: Date.now(),
        lastRunAt: null,
      });
      const deliver = withoutOrigin(job.deliver);
      if (linked && deliver !== undefined) await client.updateJob(id, { deliver });
      const fresh = linked && (Date.parse(job.created_at ?? "") || 0) >= source.since - 60_000;
      changes.push({ key, action: fresh ? "created" : "updated", job, name: job.name || name });
    }
    if (source.messageId && changes.length && routinesAvailable()) await noteAgentChanges(source.conversationId, source.messageId, changes);
  } catch (e) {
    console.error(`Tâches planifiées de la conversation ${source.conversationId} :`, e);
  }
}

/**
 * La session de Hermes où l'agent parle dans cette conversation (`sessionFor` de apps/desktop/src/main/orchestrator.ts) :
 * celle de la conversation pour son titulaire (ou l'assistant d'une conversation libre), sinon la sienne.
 */
export function sessionOf(conversation: Record<string, unknown>, agentId: string | undefined): string | undefined {
  if (typeof conversation.sessionId !== "string" || !conversation.sessionId) return undefined;
  const ids = Array.isArray(conversation.agentIds) ? (conversation.agentIds as string[]) : [];
  const owner = conversation.kind !== "group" && (agentId ? agentId === ids[0] : ids.length === 0);
  if (owner) return conversation.sessionId;
  const key = agentId ?? "assistant";
  return (conversation.sessions as Record<string, string> | undefined)?.[key] ?? `${conversation.sessionId}-${key}`;
}

/**
 * Les tâches que la session dit créées (ou modifiées) depuis `since` (ms), d'après les résultats de cronjob_manage :
 * `{"success": true, "job_id": …, "name": …, "schedule": …}`.
 */
export function createdIn(rows: SessionMessage[], since: number): { id: string; name: string }[] {
  const found: { id: string; name: string }[] = [];
  for (const row of rows) {
    if (row.role !== "tool" || !isCronTool(row.tool_name ?? undefined) || typeof row.content !== "string") continue;
    const at = (row.timestamp ?? 0) * 1000;
    if (at && at < since) continue;
    let data: { success?: unknown; job_id?: unknown; name?: unknown };
    try {
      data = JSON.parse(row.content) as typeof data;
    } catch {
      continue;
    }
    if (data.success !== true || typeof data.job_id !== "string" || found.some((f) => f.id === data.job_id)) continue;
    found.push({ id: data.job_id, name: typeof data.name === "string" ? data.name : "" });
  }
  return found;
}

/**
 * Où la tâche doit envoyer son résultat une fois reliée : sans `origin`, que le service assure (`local` s'il ne reste
 * rien). undefined : elle ne devait pas revenir ici (`local`, `all`, une messagerie précise), on n'y touche pas.
 */
export function withoutOrigin(deliver: CronJob["deliver"]): string | undefined {
  const parts = (Array.isArray(deliver) ? deliver : String(deliver ?? "").split(",")).map((p) => p.trim()).filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === "origin")) return undefined;
  return parts.filter((p) => p.toLowerCase() !== "origin").join(",") || "local";
}

// ---------------------------------------------------------------- Ses passages

async function poll(): Promise<void> {
  const profiles = new Map<string, CronLink[]>();
  for (const link of await cronLinks()) profiles.set(link.profile, [...(profiles.get(link.profile) ?? []), link]);
  for (const [profile, links] of profiles) {
    let jobs: CronJob[];
    try {
      jobs = await new Hermes(deps.hermesUrl, await keyFor(profile || undefined), profile || undefined).jobs();
    } catch {
      continue; // Hermes injoignable un moment : au tour suivant
    }
    for (const link of links) {
      await check(
        link,
        jobs.find((j) => j.id === link.jobId),
      ).catch((e: unknown) => console.error(`Tâche planifiée ${link.jobId} :`, e));
    }
  }
}

async function check(link: CronLink, job: CronJob | undefined): Promise<void> {
  const conversation = (await record("conversation", link.conversationId))?.data as Record<string, unknown> | null | undefined;
  if (!job || !conversation) return unlinkCron(link.profile, link.jobId);
  if (job.last_run_at && job.last_run_at !== link.lastRunAt) {
    const run = await newestRun(link, job.last_run_at);
    // Le compte rendu s'écrit en fin de passage : il arrive d'habitude au tour suivant.
    if (!run && Date.now() - Date.parse(job.last_run_at) < PATIENCE_MS) return;
    if (run) await passed(link, conversation, run.id, run.answer, job.last_run_at);
    await markCronRun(link.profile, link.jobId, job.last_run_at, run?.id ?? null);
  }
  if (job.state === "completed" && !job.next_run_at) await unlinkCron(link.profile, link.jobId);
}

type Answer = { text: string } | { failed: string };

/**
 * Le dernier passage pas encore écrit dans la conversation, s'il y en a un. `answer` null : un passage silencieux.
 * Un compte rendu par passage, dans cron/output/<tâche>/, nommé à l'heure de Hermes (2026-11-02_12-11-31.md) : on liste
 * le dossier. La liste des passages du tableau de bord (`/api/cron/jobs/<id>/runs`) ne sert pas : les passages avec
 * l'agent y sont ses sessions (`local-…`), sans lien vers leur compte rendu. Hermes écrit le compte rendu puis note le
 * passage (`last_run_at`, `lastRunAt` : à son heure, avec son décalage) : celui de ce passage-ci est daté après le
 * passage déjà traité, et un plus ancien n'est jamais repris pour lui.
 */
async function newestRun(link: CronLink, lastRunAt: string): Promise<{ id: string; answer: Answer | null } | undefined> {
  const profile = link.profile || undefined;
  const dir = await cronOutputDir(link.profile, link.jobId);
  const entries = await listDir(dir, profile);
  const zone = /(Z|[+-]\d\d:\d\d)$/.exec(lastRunAt)?.[1] ?? "";
  const since = Math.max(link.lastRunAt ? Date.parse(link.lastRunAt) : -Infinity, link.linkedAt - BEFORE_LINK_MS);
  const newest = entries
    .map((e) => /^(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)\.md$/.exec(e.isDirectory ? "" : (e.name ?? "")))
    .filter((m) => m !== null)
    .map((m) => ({ id: m[0].slice(0, -3), at: Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}${zone}`) }))
    .filter((r) => r.at > since)
    .sort((a, b) => b.at - a.at)[0];
  if (!newest || newest.id === link.delivered) return undefined;
  const path = `${dir}/${newest.id}.md`;
  const doc = await readText(path, profile);
  return { id: newest.id, answer: answerOf(doc) };
}

/**
 * Ce qu'un passage a produit, d'après son compte rendu (cron/scheduler.py de Hermes) : le texte à donner, l'échec, ou
 * null pour un passage silencieux (rien à dire, `[SILENT]`).
 * - avec l'agent : « **Response Characters:** N », « ## Response », puis la réponse (avant : le dernier « ## Response ») ;
 * - sans agent (no_agent, un script) : l'en-tête, « --- », puis ce que le script a écrit ; ou un « **Status:** »
 *   (silencieux, échec du script, bloqué) ;
 * - une erreur avant de commencer : « Error: … ».
 */
export function answerOf(doc: string): Answer | null {
  let text: string;
  const frames = [...doc.matchAll(/^\*\*Response Characters:\*\* \d+\n## Response\n\n/gm)];
  const frame = frames.at(-1);
  if (frame) text = doc.slice(frame.index + frame[0].length);
  else if (doc.includes("## Response")) text = doc.slice(doc.lastIndexOf("## Response") + "## Response".length);
  else {
    const status = /^\*\*Status:\*\* (.*)$/m.exec(doc)?.[1];
    if (status) return /fail|block|error/i.test(status) ? { failed: status } : null;
    const error = /^Error: (.*)$/m.exec(doc)?.[1];
    if (error) return { failed: error };
    const cut = doc.indexOf("\n---\n\n");
    text = cut === -1 ? "" : doc.slice(cut + "\n---\n\n".length);
  }
  text = text.trim();
  const lines = text.split("\n");
  if (!text || [lines[0], lines.at(-1)].some((l) => l?.trim() === "[SILENT]")) return null;
  return { text };
}

/**
 * Un passage : son résultat dans la conversation (avec une notification), son échec (avec une notification), ou rien
 * s'il n'avait rien à dire. Après un échec, un passage silencieux écrit « … est rétabli » ; après « Lancer
 * maintenant », « rien à signaler pour l'instant » (des lignes, sans notification).
 */
async function passed(link: CronLink, conversation: Record<string, unknown>, runId: string, answer: Answer | null, lastRunAt: string): Promise<void> {
  const name = knownRoutine(routineKey(link.profile, link.jobId))?.name ?? link.name;
  // Un identifiant par passage : réécrit tel quel si le service redémarre avant d'avoir noté qu'il l'a fait.
  const id = `cron-${link.profile || "default"}-${link.jobId}-${runId}`;
  const outcome = answer === null ? "quiet" : "failed" in answer ? "failed" : "done";
  const { previous, manual } = routinesAvailable() ? await noteOutcome(link.profile, link.jobId, lastRunAt, outcome) : { previous: null, manual: false };
  if (answer && "text" in answer) return postReminder(link, conversation, { id, text: answer.text, notify: true });
  if (answer) return postReminder(link, conversation, { id, text: `Je n'ai pas pu faire « ${name} » comme prévu. Dis-moi si tu veux que je regarde pourquoi.`, outcome: "failed", notify: true });
  if (previous === "failed") return postReminder(link, conversation, { id, text: `« ${name} » est rétabli : le dernier passage s'est bien passé.`, outcome: "recovered", notify: false });
  if (manual) return postReminder(link, conversation, { id, text: `« ${name} » : rien à signaler pour l'instant.`, outcome: "quiet", notify: false });
}

/**
 * Écrit un message d'une routine dans sa conversation, au nom de son agent, la fait remonter en tête, et prévient
 * (`notify`) : une notification sur l'iPhone par le service, et sur le Mac par l'app (le message est frais). `outcome` :
 * absent pour un résultat ; une ligne discrète pour `recovered`, `missed`, `quiet`, `limited` et `paused`.
 */
export async function postReminder(
  link: Pick<CronLink, "profile" | "jobId" | "conversationId" | "agentId" | "agentName" | "name">,
  conversation: Record<string, unknown>,
  post: {
    id: string;
    text: string;
    /** `limited` (une routine sur événement qui attend l'heure suivante, ou le lendemain) et `paused` (mise en pause toute seule) : triggers.ts. */
    outcome?: "failed" | "recovered" | "missed" | "quiet" | "limited" | "paused";
    notify: boolean;
    /** La clé de la routine, quand elle n'est pas une tâche de Hermes (`@trigger:…`, triggers.ts). */
    key?: string;
  },
): Promise<void> {
  const { id, text } = post;
  const key = post.key ?? routineKey(link.profile, link.jobId);
  const name = knownRoutine(key)?.name ?? link.name;
  const newest = Math.max(0, ...(await messagesOf(link.conversationId)).map((m) => Number(m.data.createdAt) || 0));
  const now = Date.now();
  const message = {
    id,
    role: "assistant",
    ...(link.agentId ? { agentId: link.agentId } : {}),
    ...(link.profile ? { profile: link.profile } : {}),
    text,
    createdAt: Math.max(now, newest + 1),
    status: "done",
    reminder: { jobId: link.jobId, name, key, ...(post.outcome ? { outcome: post.outcome } : {}) },
  };
  const rev = await deps.serialize(async () => {
    // Relue au dernier moment : un appareil a pu la renommer, ou la supprimer, pendant la lecture du compte rendu.
    const latest = (await record("conversation", link.conversationId))?.data as Record<string, unknown> | null | undefined;
    if (!latest) return null;
    return force(SERVICE_DEVICE, [
      { kind: "message", id, parent: link.conversationId, data: message, at: now },
      { kind: "conversation", id: link.conversationId, data: { ...latest, updatedAt: now }, at: now },
    ]);
  });
  if (rev === null) return;
  deps.broadcast(rev);
  if (!post.notify) return;
  const agent = link.agentId ? ((await record("agent", link.agentId))?.data as { name?: string } | null | undefined) : undefined;
  const subtitle = conversation.kind === "group" && typeof conversation.title === "string" ? conversation.title : undefined;
  const body = post.outcome === "failed" ? `« ${name} » n'a pas pu se faire` : plain(text);
  // Un rappel arrive avec « Fait » et « Plus tard » (reminders.ts, tickets 31 et 8).
  const buttons = post.outcome ? undefined : reminderButtons(key, id);
  void notify({ id, conversationId: link.conversationId, title: agent?.name ?? link.agentName ?? "Orion", subtitle, body, ...buttons });
}

