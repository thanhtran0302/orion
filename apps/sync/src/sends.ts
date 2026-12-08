/**
 * Les envois en ton nom (ticket 5, version courte) : rien ne part par les applications connectées sans que
 * l'utilisateur ait vu exactement ce qui part. Chaque appel d'outil de l'agent passe par le relais MCP du service
 * (`/mcp/apps`, apps.ts) : un appel qui envoie (un mail, une réponse, un message Slack, une publication) y est retenu,
 * le reste passe tel quel.
 *
 * - **L'aperçu exact** : le compte d'envoi, les destinataires, le sujet, le texte, la pièce jointe, tels que l'outil les
 *   recevra. Une fiche `send` (écrite par le service, synchronisée) les montre sur les appareils, avec une notification.
 * - **Pendant que l'agent attend** (4 min 30 au plus, sous le délai de Hermes pour un outil) : « Envoyer » fait partir
 *   l'appel tel quel, une seule fois, et l'agent reçoit la vraie réponse ; « Ne pas envoyer » lui dit que l'utilisateur
 *   a refusé.
 * - **Plus tard** (une routine la nuit, ou pas de réponse à temps) : rien n'est parti, l'agent le sait ; « Envoyer quand
 *   même » reste possible 24 heures, et le service fait alors l'appel lui-même (mail.ts).
 * Le relais garde l'appel tel qu'il est arrivé : ce qui part est exactement ce que l'utilisateur a vu.
 *
 * Les messages envoyés par le Mac (iMessage, SMS : device.ts, `device_send_message`) suivent le même chemin : la même
 * fiche, la même décision ; c'est le Mac qui envoie, une fois le feu vert donné (`holdSend`).
 *
 * Le feu vert intelligent (ticket 42, review.ts, `JEV_SENDS=on`) : avant la fiche, une vérification. Ce que
 * l'utilisateur a demandé lui-même, avec ses mots, part sans fenêtre (`leaving`, 10 secondes pour l'annuler, puis
 * `sent`, avec une notification sans son s'il n'est pas dans Orion) ; un nouvel essai après un refus, sans message de lui
 * depuis, est refusé sans fenêtre (`blocked`) ; le reste attend son feu vert, avec la raison quand elle est utile.
 */
import { randomUUID } from "node:crypto";
import { register } from "./actions.ts";
import { addSend, endSend, force, lastMessages, noteRefusal, pendingSends, record, runningReplies, sendById, sendsToExpire, type Change } from "./db.ts";
import { askDevice, type DeviceKind } from "./device.ts";
import { callApps, sendApps } from "./mail.ts";
import { HttpError } from "./errors.ts";
import { notify, plain } from "./push.ts";
import { jevMode, noteJev } from "./jev.ts";
import { lastUserAt, levelOf, lineOf, recipientKey, replyCaller, review, type Reason, type Reviewed, type Verdict } from "./review.ts";
import { log, type JournalDecision } from "./journal.ts";
import { routinesAtWork } from "./routines.ts";
import { LEVEL_NAMES } from "./trust.ts";
import { appName } from "./access.ts";

const SERVICE_DEVICE = "orion-sync";
/** Sous les 5 minutes que Hermes laisse à un outil d'orion-apps (`timeout: 300`). */
const HOLD_MS = Number(process.env.SENDS_HOLD_MS ?? 270_000);
const LATE_MS = 24 * 3600_000;
/** Le temps pour annuler un envoi parti sans fenêtre (ticket 42). */
const UNDO_MS = Number(process.env.SENDS_UNDO_MS ?? 10_000);

/** Les outils qui envoient, publient ou répondent au nom de l'utilisateur (les noms de Composio). */
export const SENDING = /(^|_)(SEND|SENDS|REPLY|FORWARD|PUBLISH|TWEET)(_|$)|POST_MESSAGE|CREATE_[A-Z_]*_POST$|CREATION_OF_A_POST/;

type Tool = { tool_slug: string; arguments?: Record<string, unknown>; account?: string };
/** Ce que l'utilisateur voit, par outil. */
export type Preview = {
  app: string;
  action: "mail" | "reply" | "forward" | "message" | "post" | "other";
  account?: string;
  to: string[];
  cc: string[];
  subject?: string;
  body?: string;
  attachments: string[];
};
/** `leaving` : part sans fenêtre, encore annulable ; `blocked` : un nouvel essai après un refus, refusé sans fenêtre (ticket 42). */
export type SendState = "pending" | "leaving" | "sent" | "failed" | "cancelled" | "late" | "expired" | "blocked";
/** Un envoi parti sans fenêtre (ticket 42) : par quoi, pourquoi, ta demande, et jusqu'à quand l'annuler. */
export type AutoSend = {
  by: "jev" | "rule" | "level";
  reason: "asked" | "approved" | "rule" | "level";
  rule?: string;
  ruleLabel?: string;
  request?: { at: number; excerpt: string };
  leavesAt: number;
};
/** La fiche `send` des appareils. */
export type SendRecord = {
  previews: Preview[];
  state: SendState;
  createdAt: number;
  /** Jusqu'à quand l'agent attend la réponse. */
  holdUntil: number;
  conversationId?: string;
  agentId?: string;
  agentName?: string;
  decidedAt?: number;
  error?: string;
  /** La réponse en cours qui envoie (ticket 42) : les apps y mettent la ligne « Parti sans te redemander ». */
  messageId?: string;
  auto?: AutoSend;
  /** Pourquoi la fenêtre est là, quand c'est utile (ticket 42). */
  reason?: { code: Reason; detail?: string };
  /** La fenêtre propose, une fois, de laisser partir ce que l'utilisateur a demandé lui-même. */
  offer?: true;
};

/** Un appel d'outil JSON-RPC (`tools/call`) qui envoie quelque chose, ou null. */
export function heldCall(body: string): { rpcId: unknown; tools: Tool[] } | null {
  let msg: { method?: unknown; id?: unknown; params?: { name?: unknown; arguments?: { tools?: unknown } } };
  try {
    msg = JSON.parse(body);
  } catch {
    return null;
  }
  if (!msg || Array.isArray(msg) || msg.method !== "tools/call" || msg.params?.name !== "COMPOSIO_MULTI_EXECUTE_TOOL") return null;
  const tools = (Array.isArray(msg.params.arguments?.tools) ? msg.params.arguments.tools : []) as Tool[];
  return tools.some((t) => typeof t?.tool_slug === "string" && SENDING.test(t.tool_slug)) ? { rpcId: msg.id, tools } : null;
}

const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []).flatMap((x) => (typeof x === "string" ? [x] : typeof (x as { email?: unknown })?.email === "string" ? [(x as { email: string }).email] : []));
const text = (...vs: unknown[]) => vs.find((v): v is string => typeof v === "string" && v.trim() !== "");

/** L'aperçu d'un outil qui envoie : ce qu'il recevra, en clair. */
export function previewOf(t: Tool): Preview {
  const a = t.arguments ?? {};
  const slug = t.tool_slug;
  const app = slug.split("_")[0].toLowerCase();
  const action: Preview["action"] = /REPLY/.test(slug) ? "reply" : /FORWARD/.test(slug) ? "forward" : /POST$|CREATION_OF_A_POST|PUBLISH|TWEET/.test(slug) ? "post" : /MAIL|GMAIL|OUTLOOK/.test(slug) ? "mail" : /MESSAGE/.test(slug) ? "message" : "other";
  const attachment = a.attachment as { name?: unknown; s3key?: unknown } | string | undefined;
  return {
    app,
    action,
    ...(text(a.from_email, t.account) ? { account: text(a.from_email, t.account) } : {}),
    to: [...list(a.recipient_email), ...list(a.extra_recipients), ...list(a.recipients), ...list(a.to), ...list(a.channel)],
    cc: [...list(a.cc), ...list(a.bcc).map((b) => `${b} (copie cachée)`)],
    ...(text(a.subject) ? { subject: text(a.subject) } : {}),
    ...(text(a.body, a.message_body, a.additional_text, a.markdown_text, a.text, a.message, a.content, a.fallback_text) ? { body: text(a.body, a.message_body, a.additional_text, a.markdown_text, a.text, a.message, a.content, a.fallback_text)!.slice(0, 20_000) } : {}),
    attachments: typeof attachment === "string" ? [attachment] : attachment && typeof attachment === "object" ? [text(attachment.name, attachment.s3key) ?? "une pièce jointe"] : [],
  };
}

// ---------------------------------------------------------------- Le compte d'envoi, en clair

type Account = { id: string; alias?: string; label: string; isDefault: boolean };
type Connection = { toolkit?: string; accounts?: { id?: string; alias?: string; user_info?: { email?: unknown }; status?: string; is_default?: boolean }[] };
const ACCOUNTS_MS = 10 * 60_000;
const ACCOUNTS_TIMEOUT_MS = 10_000;
const known = new Map<string, { at: number; list: Promise<Account[]> }>();

/**
 * Les comptes connectés d'une application, tels que Composio les nomme pour l'agent (« gmail_glunch-setae ») : sa
 * recherche d'outils les donne avec leur adresse. Une recherche par application, gardée 10 minutes.
 */
function accountsOf(slug: string): Promise<Account[]> {
  const app = slug.split("_")[0].toLowerCase();
  const cached = known.get(app);
  if (cached && Date.now() - cached.at < ACCOUNTS_MS) return cached.list;
  const list = searchAccounts(app, slug);
  known.set(app, { at: Date.now(), list });
  list.catch(() => known.get(app)?.list === list && known.delete(app));
  return list;
}

async function searchAccounts(app: string, slug: string): Promise<Account[]> {
  const out = (await callApps("COMPOSIO_SEARCH_TOOLS", { queries: [{ use_case: slug }], session: { generate_id: true } })) as { data?: { toolkit_connection_statuses?: Connection[] } } | null;
  const connection = out?.data?.toolkit_connection_statuses?.find((c) => c.toolkit?.toLowerCase() === app);
  return (connection?.accounts ?? []).flatMap((a) =>
    typeof a.id === "string" && a.status === "ACTIVE" ? [{ id: a.id, ...(text(a.alias) ? { alias: a.alias } : {}), label: text(a.user_info?.email, a.alias) ?? a.id, isDefault: a.is_default === true }] : [],
  );
}

/** L'adresse plutôt que le nom que Composio donne au compte ; sans compte précisé, celui que l'outil prendra. */
async function withAccount(preview: Preview, tool: Tool): Promise<Preview> {
  if (preview.account?.includes("@")) return preview;
  try {
    const list = await Promise.race([accountsOf(tool.tool_slug), new Promise<never>((_, reject) => setTimeout(() => reject(new Error("trop long")), ACCOUNTS_TIMEOUT_MS).unref())]);
    const account = preview.account
      ? list.find((a) => a.id === preview.account || a.alias === preview.account)
      : (list.find((a) => a.isDefault) ?? (list.length === 1 ? list[0] : undefined));
    return account ? { ...preview, account: account.label } : preview;
  } catch (e) {
    console.error("Envois : les comptes de", tool.tool_slug, ":", (e as Error).message);
    return preview;
  }
}

// ---------------------------------------------------------------- Retenir, puis envoyer ou non

type Decision = "send" | "cancel";
const waiting = new Map<string, (d: Decision | "timeout") => void>();
type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps;

export function startSends(next: Deps): void {
  deps = next;
  const started = Date.now();
  void recoverStranded(started).catch((e: unknown) => console.error("Envois laissés par le redémarrage :", e));
  const tick = () => {
    void expireLate()
      .catch((e: unknown) => console.error("Envois :", e))
      .finally(() => setTimeout(tick, 10 * 60_000).unref());
  };
  setTimeout(tick, 60_000).unref();
}

async function save(id: string, data: SendRecord | null): Promise<void> {
  const changes: Change[] = [{ kind: "send", id, data: data as unknown as Record<string, unknown> | null, at: Date.now() }];
  const rev = await deps.serialize(() => force(SERVICE_DEVICE, changes));
  deps.broadcast(rev);
}

/** Pourquoi rien n'est parti : refusé, sans réponse à temps, ou un nouvel essai après un refus (ticket 42). */
export type NotSent = "cancelled" | "late" | "blocked";

/** Ce que l'agent apprend quand l'envoi n'est pas parti. */
export function notSentText(why: NotSent): string {
  if (why === "blocked") return "Rien n'est parti : l'utilisateur vient de refuser cet envoi. N'envoie plus rien à cette personne avant son prochain message : termine ta réponse.";
  return why === "cancelled"
    ? "Rien n'est parti : l'utilisateur a refusé cet envoi après en avoir vu l'aperçu. Ne le renvoie pas tel quel ; demande-lui ce qu'il veut changer."
    : "Rien n'est parti : l'utilisateur n'a pas donné son feu vert à temps. L'aperçu reste sur ses appareils, il pourra l'envoyer lui-même ; ne le renvoie pas, dis-lui seulement qu'il l'attend.";
}

/** La réponse JSON-RPC que reçoit l'agent quand l'envoi n'est pas parti. */
export function notSent(rpcId: unknown, why: NotSent): string {
  return JSON.stringify({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: notSentText(why) }], isError: false } });
}

/** Un envoi que fait un appareil (le Mac, par Messages), tel que la fiche le garde pour « Envoyer quand même ». */
type DeviceCall = { device: { kind: DeviceKind; args: Record<string, unknown> } };

/**
 * Retient un appel qui envoie : la fiche, la notification, puis attend la décision de l'utilisateur. `forward` fait
 * l'appel tel quel (vers compte.orionspace.app) et rend sa réponse ; `closed` : Hermes ne l'attend plus.
 */
export async function hold(
  body: string,
  held: { rpcId: unknown; tools: Tool[] },
  forward: () => Promise<{ status: number; text: string; type: string }>,
  closed: AbortSignal,
): Promise<{ status: number; text: string; type: string }> {
  // Le compte en clair d'abord (10 s au plus) : l'attente de l'utilisateur compte ensuite, sous le délai de Hermes.
  const sending = held.tools.filter((t) => SENDING.test(t.tool_slug));
  const previews = await Promise.all(sending.map((t) => withAccount(previewOf(t), t)));
  return holdSend(
    previews,
    body,
    async () => {
      const answer = await forward();
      return { value: answer, failed: answer.status >= 400 || /"successful"\s*:\s*false|"error_count"\s*:\s*[1-9]/.test(answer.text) };
    },
    (why) => ({ status: 200, text: notSent(held.rpcId, why), type: "application/json" }),
    closed,
  );
}

/**
 * Retient un envoi dont on a l'aperçu : la fiche, la notification, puis la décision de l'utilisateur. `forward` fait
 * l'envoi (une seule fois) ; `refused` : ce que l'agent reçoit quand rien ne part. `body` est gardé pour « Envoyer
 * quand même » : l'appel des applications tel qu'il est arrivé, ou l'envoi d'un appareil (`{ device }`).
 */
export async function holdSend<T>(
  previews: Preview[],
  body: string,
  forward: () => Promise<{ value: T; failed: boolean }>,
  refused: (why: NotSent) => T,
  closed?: AbortSignal,
): Promise<T> {
  const id = randomUUID();
  const now = Date.now();
  const running = await runningReplies(now - 15 * 60_000);
  const reply = running.length === 1 ? running[0] : undefined;
  const agentName = reply?.agentId ? ((await record("agent", reply.agentId))?.data as { name?: string } | undefined)?.name : undefined;
  const base: SendRecord = {
    previews,
    state: "pending",
    createdAt: now,
    holdUntil: now + HOLD_MS,
    ...(reply ? { conversationId: reply.conversationId, messageId: reply.id } : {}),
    ...(reply?.agentId ? { agentId: reply.agentId } : {}),
    ...(agentName ? { agentName } : {}),
  };

  // Le feu vert intelligent (review.ts, ticket 42) : `on`, il décide avant la fiche ; `shadow`, il juge à côté.
  // Les niveaux de confiance (ticket 7) : « Me laisser faire » laisse partir, même sans lui (une réponse en cours, ou une
  // routine qui tourne sans doute en ce moment).
  const mode = jevMode("sends");
  const level = await levelOf(reply ? replyCaller(reply) : running.length === 0 ? routinesAtWork(now).map((r) => ({ ...r, via: "routine" as const })) : []);
  const reviewing = mode === "off" && level !== "allow" ? null : review({ previews, running, ...(agentName ? { agentName } : {}), now, measure: mode === "shadow", level });
  const reviewed = mode === "on" || level === "allow" ? await reviewing : null;
  const verdict = reviewed?.verdict;
  if (verdict?.verdict === "blocked") {
    await addSend(id, body, now);
    await endSend(id, "blocked");
    await save(id, { ...base, state: "blocked", decidedAt: now });
    noteSend(id, base, reviewed!, null, "jev");
    journalSend(base, "denied", "card");
    return refused("blocked");
  }
  if (verdict?.verdict === "send") return leave(id, base, body, verdict, reviewed!, forward, refused, closed);
  const data: SendRecord = {
    ...base,
    ...(verdict?.verdict === "card" && verdict.reason ? { reason: { code: verdict.reason, ...(verdict.detail ? { detail: verdict.detail } : {}) } } : {}),
    ...(verdict?.verdict === "card" && verdict.offer ? { offer: true as const } : {}),
  };
  await addSend(id, body, now);
  await save(id, data);
  const first = data.previews[0];
  // Un seul bouton sur la notification (actions.ts) : « Ne pas envoyer ». Pour envoyer, il faut avoir lu l'aperçu.
  const buttons = register({
    kind: "hold",
    alertId: `send-${id}`,
    conversationId: data.conversationId ?? "",
    title: agentName ?? "Ton agent",
    answer: async () => {
      try {
        await decide(id, "cancel");
        return "done";
      } catch (e) {
        if (e instanceof HttpError && (e.status === 404 || e.status === 409)) return "elsewhere";
        throw e;
      }
    },
  });
  void notify({
    id: `send-${id}`,
    conversationId: data.conversationId ?? "",
    title: `${agentName ?? "Ton agent"} veut envoyer ${first?.action === "message" ? "un message" : first?.action === "post" ? "une publication" : "un mail"}`,
    body: [first?.to.length ? `À ${first.to.join(", ")}` : "", first?.subject ? `« ${first.subject} »` : ""].filter(Boolean).join(" : ") || "Vérifie-le avant qu'il parte.",
    ...buttons,
  });

  const decision = await new Promise<Decision | "timeout">((resolve) => {
    // Le délai passe aussi par `done` : sinon l'envoi resterait « en attente » ici, et « Envoyer quand même » le
    // croirait encore attendu par l'agent, sans rien envoyer.
    const done = (d: Decision | "timeout") => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(d);
    };
    const timer = setTimeout(() => done("timeout"), HOLD_MS);
    waiting.set(id, done);
    closed?.addEventListener("abort", () => done("timeout"), { once: true });
  });

  if (decision === "send") {
    const { value, failed } = await forwardOrFail(id, data, forward, () => journalSend(base, "failed", "card", deciders.get(id)));
    await endSend(id, failed ? "failed" : "sent");
    await save(id, { ...data, state: failed ? "failed" : "sent", decidedAt: Date.now() });
    if (reviewing) noteSend(id, base, await reviewing, { decision: "sent", ms: Date.now() - now }, "reference");
    journalSend(base, failed ? "failed" : "approved", "card", deciders.get(id));
    deciders.delete(id);
    return value;
  }
  const state: SendState = decision === "cancel" ? "cancelled" : "late";
  await endSend(id, state);
  await save(id, { ...data, state, ...(decision === "cancel" ? { decidedAt: Date.now() } : {}) });
  journalSend(base, decision === "cancel" ? "denied" : "expired", "card", deciders.get(id));
  deciders.delete(id);
  if (decision === "cancel") await rememberRefusal(data);
  if (reviewing) noteSend(id, base, await reviewing, { decision: state, ms: Date.now() - now }, "reference");
  return refused(decision === "cancel" ? "cancelled" : "late");
}

/**
 * L'envoi lui-même. Quand `forward` jette (le service des applications injoignable, son délai dépassé, une clé refusée),
 * la fiche passe « échoué » au lieu de rester « en attente » : plus aucun bouton n'y répondait, le brief la disait à
 * décider pendant 24 h, et au redémarrage « Envoyer quand même » pouvait renvoyer un mail peut-être déjà parti.
 */
async function forwardOrFail<T>(id: string, data: SendRecord, forward: () => Promise<{ value: T; failed: boolean }>, journal: () => void): Promise<{ value: T; failed: boolean }> {
  try {
    return await forward();
  } catch (e) {
    await endSend(id, "failed").catch(() => {});
    await save(id, { ...data, state: "failed", decidedAt: Date.now(), error: "L'application n'a pas répondu : l'envoi n'a peut-être pas abouti, vérifie avant de le refaire." }).catch(() => {});
    journal();
    deciders.delete(id);
    throw e;
  }
}

// ---------------------------------------------------------------- Partir sans fenêtre (ticket 42)

/**
 * Un envoi que la vérification laisse partir : la fiche `leaving` (pas de notification), 10 secondes pour l'annuler
 * (« Annuler », `decide(id, "cancel")`), puis l'envoi, une seule fois, et une notification sans son, regroupée par
 * conversation, si personne ne regarde Orion. Hermes qui abandonne l'appel (Stop) l'annule aussi.
 */
async function leave<T>(
  id: string,
  base: SendRecord,
  body: string,
  verdict: Extract<Verdict, { verdict: "send" }>,
  reviewed: Reviewed,
  forward: () => Promise<{ value: T; failed: boolean }>,
  refused: (why: NotSent) => T,
  closed?: AbortSignal,
): Promise<T> {
  const leavesAt = Date.now() + UNDO_MS;
  const auto: AutoSend = {
    by: verdict.by,
    reason: verdict.reason,
    ...(verdict.rule ? { rule: verdict.rule.id, ruleLabel: verdict.rule.label } : {}),
    ...(verdict.request ? { request: verdict.request } : {}),
    leavesAt,
  };
  const data: SendRecord = { ...base, state: "leaving", holdUntil: leavesAt, auto };
  await addSend(id, body, base.createdAt);
  await save(id, data);
  const decision = await new Promise<Decision | "timeout" | "closed">((resolve) => {
    const done = (d: Decision | "timeout" | "closed") => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(d);
    };
    const timer = setTimeout(() => done("timeout"), UNDO_MS);
    waiting.set(id, done);
    if (closed?.aborted) done("closed");
    closed?.addEventListener("abort", () => done("closed"), { once: true });
  });
  const rule = verdict.by === "level" ? `level:full` : verdict.by === "rule" && verdict.rule ? `rule:${verdict.rule.id}` : "jev";
  if (decision === "cancel" || decision === "closed") {
    await endSend(id, "cancelled");
    await save(id, { ...data, state: "cancelled", decidedAt: Date.now() });
    if (decision === "cancel") await rememberRefusal(data);
    noteSend(id, base, reviewed, { decision: "cancelled", ms: Date.now() - base.createdAt }, "jev");
    journalSend(base, "cancelled", rule, deciders.get(id), verdict.rule?.label);
    deciders.delete(id);
    return refused("cancelled");
  }
  const { value, failed } = await forwardOrFail(id, data, forward, () => journalSend(base, "failed", rule, undefined, verdict.rule?.label));
  await endSend(id, failed ? "failed" : "sent");
  await save(id, { ...data, state: failed ? "failed" : "sent", decidedAt: Date.now() });
  noteSend(id, base, reviewed, { decision: failed ? "failed" : "sent", ms: Date.now() - base.createdAt }, "jev");
  journalSend(base, failed ? "failed" : "auto", rule, undefined, verdict.rule?.label);
  const first = base.previews[0];
  if (!failed && first) {
    void notify({
      id: `sent-${id}`,
      collapse: `sent-${base.conversationId ?? "orion"}`,
      conversationId: base.conversationId ?? "",
      title: `Parti : ${sentWhat(first)}`,
      body: first.body ? plain(first.body) : (first.subject ?? ""),
      passive: true,
    });
  }
  return value;
}

/** « iMessage à Paul Martin », « mail à rh@hexa.com » : ce qui est parti, pour la notification. */
export function sentWhat(p: Preview): string {
  const to = p.to.map((t) => t.replace(/\s*\([^)]*\)\s*$/, "")).join(", ");
  const what =
    p.app === "messages"
      ? (p.account ?? "iMessage").split(",")[0]
      : p.action === "reply"
        ? "réponse"
        : p.action === "message"
          ? `message ${p.app.charAt(0).toUpperCase()}${p.app.slice(1)}`
          : "mail";
  return to ? `${what} à ${to}` : what;
}

/**
 * Un refus (« Ne pas envoyer », « Annuler ») : la même personne, par la même application, ne recevra rien de cette
 * conversation avant le prochain message de l'utilisateur (review.ts). Seulement quand la vérification est allumée.
 */
async function rememberRefusal(data: SendRecord): Promise<void> {
  if (jevMode("sends") !== "on" || !data.conversationId) return;
  try {
    const lastUser = lastUserAt((await lastMessages(data.conversationId, 20)).map(lineOf));
    for (const p of data.previews) await noteRefusal({ conversationId: data.conversationId, app: p.app, recipientKey: recipientKey(p.to), lastUserAt: lastUser, at: Date.now() });
  } catch (e) {
    console.error("Envois : refus non noté.", e);
  }
}

/** Le jugement de la vérification, à côté de la vraie décision de l'utilisateur (`jev_decisions`, scripts/jev-report.ts). */
function noteSend(id: string, base: SendRecord, reviewed: Reviewed, reference: { decision: string; ms: number } | null, used: "jev" | "reference"): void {
  // Parti par le niveau de l'agent (ticket 7), la vérification coupée : rien à mesurer.
  if (jevMode("sends") === "off") return;
  const v = reviewed.verdict;
  const decision = { verdict: v.verdict, ...(v.verdict === "send" ? { by: v.by, reason: v.reason } : {}), ...(v.verdict === "card" && v.reason ? { reason: v.reason } : {}), ...(v.verdict === "card" && v.offer ? { offer: true } : {}), ms: reviewed.ms };
  noteJev("sends", { conversationId: base.conversationId ?? "", messageId: id }, { decision, ...(reviewed.jev?.asked ? { asked: reviewed.jev.asked } : {}), ...(reviewed.jev?.error ? { error: reviewed.jev.error } : {}) }, reference, used);
}

/**
 * La décision de l'utilisateur (`POST /orion/v1/sends/:id`). Pendant que l'agent attend : elle lui revient. Plus tard
 * (`late`) : « Envoyer » fait l'appel retenu, par le service, une seule fois.
 */
export async function decide(id: string, decision: Decision, device?: string): Promise<SendRecord> {
  const resolve = waiting.get(id);
  if (resolve) {
    if (device) deciders.set(id, device);
    resolve(decision);
    // La fiche se met à jour quand l'appel est fait (hold) : on rend l'état attendu tout de suite.
    const current = (await record("send", id))?.data as SendRecord | undefined;
    return { ...current!, state: decision === "send" ? "sent" : "cancelled", decidedAt: Date.now() };
  }
  const row = await sendById(id);
  const current = (await record("send", id))?.data as SendRecord | null | undefined;
  if (!row || !current) throw new HttpError(404, "Cet envoi n'existe plus.");
  if (row.state !== "late") throw new HttpError(409, row.state === "sent" ? "Il est déjà parti." : "Il n'est plus en attente.");
  if (decision === "cancel") {
    await endSend(id, "cancelled", "late");
    const next = { ...current, state: "cancelled" as const, decidedAt: Date.now() };
    await save(id, next);
    await rememberRefusal(next);
    journalSend(current, "denied", "card", device);
    return next;
  }
  // Une seule fois : l'état passe de « late » à « sent » avant l'appel.
  if (!(await endSend(id, "sent", "late"))) throw new HttpError(409, "Il n'est plus en attente.");
  let next: SendRecord;
  const parsed = JSON.parse(row.body) as Partial<DeviceCall>;
  if (parsed.device) {
    // Un message du Mac : c'est lui qui l'envoie, s'il est là.
    // Le Mac injoignable (ou qui ne répond pas à temps) : la fiche dit l'échec, au lieu de rester « en retard » ici
    // alors que la base la dit partie.
    const reply = await askDevice(parsed.device.kind, parsed.device.args, "mac").catch((e: unknown) => ({ ok: false as const, error: (e as Error).message || "Le Mac n'a pas répondu." }));
    next = { ...current, state: reply.ok ? "sent" : "failed", decidedAt: Date.now(), ...(reply.ok ? {} : { error: reply.error }) };
    await save(id, next);
    journalSend(current, reply.ok ? "approved" : "failed", "card", device);
    return next;
  }
  try {
    const call = JSON.parse(row.body) as { params: { arguments: Record<string, unknown> } };
    const out = (await sendApps("COMPOSIO_MULTI_EXECUTE_TOOL", call.params.arguments)) as { data?: { error_count?: number; results?: { error?: string }[] } } | null;
    const error = out?.data?.results?.find((r) => r.error)?.error;
    next = { ...current, state: error ? "failed" : "sent", decidedAt: Date.now(), ...(error ? { error: "L'application a refusé l'envoi." } : {}) };
  } catch {
    next = { ...current, state: "failed", decidedAt: Date.now(), error: "L'application ne répond pas : rien n'est parti." };
  }
  await save(id, next);
  journalSend(current, next.state === "sent" ? "approved" : "failed", "card", device);
  return next;
}

// ---------------------------------------------------------------- Le journal (ticket 7, journal.ts)

/** L'appareil qui a répondu (« Envoyer », « Ne pas envoyer », « Annuler »), le temps que l'envoi se règle. */
const deciders = new Map<string, string>();

/** « a envoyé un mail à rh@hexa.com (moi@exemple.fr) » : jamais le texte, seulement à qui et par où. */
function journalSend(send: SendRecord, decision: JournalDecision, rule: string, device?: string, ruleLabel?: string): void {
  for (const p of send.previews) {
    const what = sentWhat(p);
    const article = /^réponse/.test(what) ? "une" : "un";
    const where = p.app !== "messages" ? ` (${appName(p.app)}${p.account ? ` « ${p.account} »` : ""})` : "";
    const done = decision === "auto" || decision === "approved";
    void log({
      ...(send.agentId ? { agentId: send.agentId } : {}),
      ...(send.agentName ? { agentName: send.agentName } : {}),
      ...(send.conversationId ? { conversationId: send.conversationId } : {}),
      area: "apps",
      action: "send",
      summary: `${done ? "a envoyé" : "voulait envoyer"} ${article} ${what}${where}`,
      decision,
      rule,
      ...(device ? { device } : {}),
      detail: {
        app: p.app,
        ...(p.account ? { account: p.account } : {}),
        to: p.to,
        ...(p.subject ? { title: p.subject.slice(0, 120) } : {}),
        ...(ruleLabel ? { ruleLabel } : rule === "level:full" ? { ruleLabel: LEVEL_NAMES.full } : {}),
      },
    });
  }
}

/** Après 24 heures, un envoi retenu n'est plus proposé. */
/**
 * Au démarrage : un envoi qui attendait ton feu vert (ou ses 10 secondes avant de partir) quand le service s'est arrêté
 * n'est plus attendu par personne. Il devient « en retard » : « Envoyer quand même » marche, 24 heures, comme après un
 * délai passé. Sans ça, sa carte restait « en attente » pour toujours et ses boutons répondaient « plus en attente ».
 */
async function recoverStranded(started: number): Promise<void> {
  for (const id of await pendingSends(started)) {
    if (waiting.has(id)) continue;
    const current = (await record("send", id))?.data as SendRecord | null | undefined;
    if (!(await endSend(id, "late"))) continue;
    if (current) await save(id, { ...current, state: "late" });
  }
}

async function expireLate(): Promise<void> {
  for (const id of await sendsToExpire(Date.now() - LATE_MS)) {
    const current = (await record("send", id))?.data as SendRecord | null | undefined;
    if (!(await endSend(id, "expired", "late")) || !current) continue;
    await save(id, { ...current, state: "expired" });
  }
}
