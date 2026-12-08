/**
 * Les cartes de lecture et de modification (ticket 7) : chaque appel d'outil des applications connectées (`/mcp/apps`,
 * apps.ts) est classé en lecture, modification ou envoi. Les envois suivent leur chemin (sends.ts, review.ts) ; une
 * lecture ou une modification que le niveau de l'agent (trust.ts) ne laisse pas passer attend la réponse de
 * l'utilisateur, comme un envoi retenu :
 *
 * - une fiche `access` (écrite par le service seul, synchronisée) : « Orion veut créer un événement · Google Agenda
 *   « Perso » », avec ce qu'il va créer (titre, date, invités) ; une notification avec « Autoriser une fois » et
 *   « Refuser » (actions.ts) ;
 * - `POST /orion/v1/access/:id` { decision } : `once`, `conversation` (une autorisation pour cette conversation),
 *   `always` (une autorisation pour cet agent : l'outil exact sur ce compte, ou la lecture de cette application sur ce
 *   compte), `deny` ; 4 min 30 au plus (`ACCESS_HOLD_MS`), sous le délai de Hermes pour un outil ;
 * - une carte affichée attend sa réponse : monter le niveau entre-temps ne la règle pas (question 3 du ticket).
 *
 * Un appel dont on ne connaît pas l'auteur (personne en train de répondre, aucune routine) passe comme avant. Chaque
 * appel classé laisse une ligne au journal (journal.ts), avec la règle qui a décidé.
 *
 * La même carte sert aux modifications des appareils (device.ts) et aux sites en ligne de l'agent Dev (projectsApi.ts),
 * par `askCard`.
 */
import { randomUUID } from "node:crypto";
import { register } from "./actions.ts";
import { record } from "./db.ts";
import { HttpError } from "./errors.ts";
import { log } from "./journal.ts";
import { notify } from "./push.ts";
import { SENDING } from "./sends.ts";
import { callersNow, decideFor, writeAsService, type Caller, type Decision, type Grant } from "./trust.ts";

/** Sous les 5 minutes que Hermes laisse à un outil d'orion-apps (`timeout: 300`). */
const HOLD_MS = Number(process.env.ACCESS_HOLD_MS ?? 270_000);

export type AccessChoice = "once" | "conversation" | "always" | "deny";
export type AccessKind = "read" | "write";

/** Une action de l'appel, en mots simples, avec ce qui sert à décider (titre, date, invités). */
export type AccessAction = { tool: string; kind: AccessKind; label: string; fields: { label: string; value: string }[] };

/** La fiche `access` des appareils. */
export type AccessRecord = {
  kind: AccessKind;
  state: "pending" | "allowed" | "denied" | "expired";
  createdAt: number;
  holdUntil: number;
  conversationId?: string;
  messageId?: string;
  agentId?: string;
  agentName?: string;
  /** L'application (`gmail`) et son nom (« Gmail »), le compte tel que l'agent l'a nommé. */
  app: string;
  appName: string;
  account?: string;
  /** Ce qu'il veut faire, sans son nom : « lire tes e-mails », « créer un événement ». */
  summary: string;
  actions: AccessAction[];
  /** Les réponses proposées : « pour cette conversation » et « toujours » seulement quand on sait qui le demande. */
  choices: AccessChoice[];
  decision?: AccessChoice;
  decidedAt?: number;
  deviceName?: string;
  /**
   * Fait sans demander (les données des appareils, device.ts) : la règle qui l'a permis, « Me demander seulement pour
   * les envois », « ton autorisation « … » ». La carte n'a jamais attendu : seule sa ligne s'affiche sous la réponse.
   */
  auto?: string;
};

/** Ce que « pour cette conversation » et « toujours » retiennent pour une action (une fiche `grant` chacune). */
export type Remember = { type: "app_read" | "app_tool"; toolkit: string; tool?: string; account: string; label: string };

/**
 * Une carte à montrer : ce que l'agent veut faire, où, et ce qu'une autorisation retiendrait. Sans rien à retenir, ni
 * « pour cette conversation » ni « toujours » : la carte revient à chaque fois.
 */
export type Card = {
  kind: AccessKind;
  app: string;
  appName: string;
  account?: string;
  /** Sans le nom de l'agent : « ajouter un rappel ». */
  summary: string;
  actions: AccessAction[];
  remember: Remember[];
};

// ---------------------------------------------------------------- Lire, modifier, envoyer

/** Les mots d'un outil qui lisent (Composio : `GMAIL_FETCH_EMAILS`, `GOOGLECALENDAR_EVENTS_LIST`…). */
const READ = new Set(["FETCH", "GET", "LIST", "SEARCH", "FIND", "QUERY", "READ", "RETRIEVE", "DOWNLOAD", "VIEW", "CHECK", "COUNT", "LOOKUP", "DESCRIBE", "BROWSE", "SHOW", "PREVIEW", "EXPORT", "FREE", "BUSY"]);

/** Les verbes qui changent quelque chose : l'infinitif (la carte) et le passé (le journal). */
const WRITE: Record<string, [string, string]> = {
  CREATE: ["Create", "created"],
  ADD: ["Add", "added"],
  INSERT: ["Add", "added"],
  QUICK: ["Add", "added"],
  UPDATE: ["Edit", "edited"],
  EDIT: ["Edit", "edited"],
  PATCH: ["Edit", "edited"],
  MODIFY: ["Edit", "edited"],
  REPLACE: ["Replace", "replaced"],
  SET: ["Set", "set"],
  DELETE: ["Delete", "deleted"],
  REMOVE: ["Remove", "removed"],
  TRASH: ["Move to trash", "moved to trash"],
  ARCHIVE: ["Archive", "archived"],
  MOVE: ["Move", "moved"],
  COPY: ["Copy", "copied"],
  DUPLICATE: ["Duplicate", "duplicated"],
  RENAME: ["Rename", "renamed"],
  UPLOAD: ["Upload", "uploaded"],
  SHARE: ["Share", "shared"],
  INVITE: ["Invite", "invited"],
  ACCEPT: ["Accept", "accepted"],
  DECLINE: ["Decline", "declined"],
  CANCEL: ["Cancel", "cancelled"],
  MARK: ["Mark", "marked"],
  STAR: ["Star", "starred"],
  PIN: ["Pin", "pinned"],
  REACT: ["React to", "reacted to"],
  CLOSE: ["Close", "closed"],
  REOPEN: ["Reopen", "reopened"],
  MERGE: ["Merge", "merged"],
  ASSIGN: ["Assign", "assigned"],
  SCHEDULE: ["Schedule", "scheduled"],
  COMPLETE: ["Complete", "completed"],
  APPROVE: ["Approve", "approved"],
  EMPTY: ["Empty", "emptied"],
};

const OBJECTS: Record<string, string> = {
  DRAFT: "a draft",
  DRAFTS: "drafts",
  EMAIL: "an email",
  EMAILS: "emails",
  MAIL: "an email",
  MESSAGE: "a message",
  MESSAGES: "messages",
  THREAD: "a conversation",
  LABEL: "a label",
  LABELS: "labels",
  EVENT: "an event",
  EVENTS: "events",
  CALENDAR: "a calendar",
  ATTENDEE: "a guest",
  FILE: "a file",
  FILES: "files",
  FOLDER: "a folder",
  DOCUMENT: "a document",
  DOC: "a document",
  SPREADSHEET: "a spreadsheet",
  SHEET: "a sheet",
  ROW: "a row",
  ROWS: "rows",
  VALUES: "cells",
  PAGE: "a page",
  DATABASE: "a database",
  BLOCK: "a block",
  BLOCKS: "blocks",
  COMMENT: "a comment",
  TASK: "a task",
  TASKS: "tasks",
  ISSUE: "an issue",
  PROJECT: "a project",
  CONTACT: "a contact",
  REPOSITORY: "a repository",
  REPO: "a repository",
  BRANCH: "a branch",
  PULL: "a pull request",
  CHANNEL: "a channel",
  REACTION: "a reaction",
  REMINDER: "a reminder",
  NOTE: "a note",
  PERMISSION: "a share",
  FILTER: "a filter",
  SIGNATURE: "a signature",
  LIST: "a list",
};

/** Ce qu'on lit, par application : « lire tes e-mails ». */
const READS: Record<string, string> = {
  gmail: "your emails",
  outlook: "your emails",
  googlecalendar: "your calendar",
  outlookcalendar: "your calendar",
  googledrive: "your documents",
  onedrive: "your documents",
  dropbox: "your documents",
  googledocs: "your documents",
  googlesheets: "your spreadsheets",
  notion: "your pages",
  slack: "your messages",
  discord: "your messages",
  whatsapp: "your messages",
  telegram: "your messages",
  github: "your repositories",
  linear: "your issues",
  googletasks: "your tasks",
  todoist: "your tasks",
};

const NAMES: Record<string, string> = {
  gmail: "Gmail",
  googlecalendar: "Google Calendar",
  googledrive: "Google Drive",
  googledocs: "Google Docs",
  googlesheets: "Google Sheets",
  googletasks: "Google Tasks",
  notion: "Notion",
  slack: "Slack",
  github: "GitHub",
  linear: "Linear",
  outlook: "Outlook",
  outlookcalendar: "Outlook Calendar",
  onedrive: "OneDrive",
  dropbox: "Dropbox",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  discord: "Discord",
  todoist: "Todoist",
};

export const toolkitOf = (slug: string) => slug.split("_")[0].toLowerCase();
export const appName = (toolkit: string) => NAMES[toolkit] ?? toolkit.charAt(0).toUpperCase() + toolkit.slice(1);

/** Lecture, modification ou envoi. Un outil qu'on ne sait pas lire comme une lecture est une modification (le côté prudent). */
export function classify(slug: string): "read" | "write" | "send" {
  if (SENDING.test(slug)) return "send";
  const words = slug.toUpperCase().split("_").slice(1);
  if (words.some((w) => w in WRITE)) return "write";
  return words.some((w) => READ.has(w)) ? "read" : "write";
}

/** Ce que fait l'outil, en mots simples : pour la carte (« Créer un événement ») et pour le journal (« a créé un événement »). */
export function toolWords(slug: string): { label: string; done: string } {
  const toolkit = toolkitOf(slug);
  const app = appName(toolkit);
  if (classify(slug) === "read") {
    const what = READS[toolkit] ?? `your ${app} account`;
    return { label: `Read ${what}`, done: `read ${what}` };
  }
  const words = slug.toUpperCase().split("_").slice(1);
  const at = words.findIndex((w) => w in WRITE);
  if (at === -1) return { label: `Change something in ${app}`, done: `changed something in ${app}` };
  const [verb, past] = WRITE[words[at]];
  let object = words.slice(at + 1).find((w) => w in OBJECTS);
  // Gmail : un « message » est un e-mail.
  const said = object ? (toolkit === "gmail" || toolkit === "outlook" ? OBJECTS[object].replace("a message", "an email").replace(/^messages$/, "emails") : OBJECTS[object]) : undefined;
  if (!said) return { label: `${verb} in ${app}`, done: `${past} something in ${app}` };
  object = said;
  return { label: `${verb} ${object}`, done: `${past} ${object}` };
}

const words = (v: unknown, max = 120): string | undefined => {
  if (typeof v === "string" && v.trim()) return v.replace(/\s+/g, " ").trim().slice(0, max);
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) {
    const list = v.flatMap((x) => (typeof x === "string" ? [x] : typeof (x as { email?: unknown })?.email === "string" ? [(x as { email: string }).email] : []));
    return list.length ? list.slice(0, 5).join(", ").slice(0, max) : undefined;
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return words(o.dateTime ?? o.date ?? o.email);
  }
  return undefined;
};

/** Les champs utiles d'une modification : le titre, la date, avec qui, où. Jamais le corps d'un texte. */
export function fieldsOf(args: Record<string, unknown> | undefined): { label: string; value: string }[] {
  const a = args ?? {};
  const out: { label: string; value: string }[] = [];
  const add = (label: string, ...keys: string[]) => {
    for (const k of keys) {
      const value = words(a[k]);
      if (value) return void out.push({ label, value });
    }
  };
  add("Title", "summary", "title", "subject", "name", "event_name", "file_name", "folder_name");
  add("Date", "start_datetime", "start_time", "start", "date", "due", "due_date", "when");
  add("With", "attendees", "recipient_email", "to", "email", "email_address", "user_email", "emails", "invitees");
  add("Where", "location");
  return out;
}

// ---------------------------------------------------------------- Le relais

type Tool = { tool_slug: string; arguments?: Record<string, unknown>; account?: string };

/** Les outils d'un appel (`tools/call`) : ceux de COMPOSIO_MULTI_EXECUTE_TOOL. Les autres outils de Composio cherchent. */
function toolsOf(body: string): { rpcId: unknown; tools: Tool[] } | null {
  let msg: { method?: unknown; id?: unknown; params?: { name?: unknown; arguments?: Record<string, unknown> } };
  try {
    msg = JSON.parse(body);
  } catch {
    return null;
  }
  if (!msg || Array.isArray(msg) || msg.method !== "tools/call" || typeof msg.params?.name !== "string") return null;
  const name = msg.params.name;
  if (name === "COMPOSIO_MULTI_EXECUTE_TOOL") {
    const list = Array.isArray(msg.params.arguments?.tools) ? (msg.params.arguments.tools as Tool[]) : [];
    return { rpcId: msg.id, tools: list.filter((t) => typeof t?.tool_slug === "string") };
  }
  // Chercher un outil, lire son mode d'emploi : rien de l'utilisateur.
  if (name.startsWith("COMPOSIO_")) return null;
  return { rpcId: msg.id, tools: [{ tool_slug: name, arguments: msg.params.arguments }] };
}

type Asked = { tool: Tool; kind: AccessKind; decision: Decision };

/** La réponse JSON-RPC que reçoit l'agent quand rien n'a été fait. */
function refusal(rpcId: unknown, why: "denied" | "late", kind: AccessKind): string {
  const what = kind === "read" ? "read" : "make this change";
  const text =
    why === "denied"
      ? `Nothing was done: the user declined to let you ${what}. Don't try again; tell them, and ask them how they want to proceed.`
      : `Nothing was done: the user didn't answer in time to let you ${what}. Don't try again on your own; tell them it's waiting for their approval.`;
  return JSON.stringify({ jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text }], isError: false } });
}

/**
 * Le niveau de confiance d'un appel des applications, avant de le relayer : null s'il peut partir (les envois restent à
 * sends.ts), sinon ce que l'agent reçoit (refusé, ou sans réponse à temps). `closed` : Hermes ne l'attend plus.
 */
export async function guardApps(body: string, closed: AbortSignal): Promise<string | null> {
  const call = toolsOf(body);
  if (!call) return null;
  const tools = call.tools.filter((t) => classify(t.tool_slug) !== "send");
  if (tools.length === 0) return null;
  const callers = await callersNow();
  const decided: Asked[] = await Promise.all(
    tools.map(async (tool) => {
      const kind = classify(tool.tool_slug) as AccessKind;
      const target = { toolkit: toolkitOf(tool.tool_slug), tool: tool.tool_slug, account: tool.account ?? "" };
      return { tool, kind, decision: await decideFor(kind === "read" ? "app.read" : "app.write", callers, target) };
    }),
  );
  const caller = callers.length === 1 ? callers[0] : undefined;
  for (const d of decided.filter((d) => d.decision.verdict === "allow")) note(caller, d, "auto");
  const asked = decided.filter((d) => d.decision.verdict === "ask");
  if (asked.length === 0) return null;
  const { outcome, device } = await askCard(caller, cardOf(asked), closed);
  for (const a of asked) note(caller, a, outcome === "allowed" ? "approved" : outcome, outcome === "expired" ? undefined : device, "card");
  if (outcome === "allowed") return null;
  return refusal(call.rpcId, outcome === "denied" ? "denied" : "late", asked.some((a) => a.kind === "write") ? "write" : "read");
}

/** La carte des actions des applications que le niveau ne laisse pas passer. */
function cardOf(asked: Asked[]): Card {
  const kind: AccessKind = asked.some((a) => a.kind === "write") ? "write" : "read";
  const first = asked.find((a) => a.kind === kind)!;
  const toolkit = toolkitOf(first.tool.tool_slug);
  const label = toolWords(first.tool.tool_slug).label;
  const seen = new Set<string>();
  const remember: Remember[] = [];
  for (const a of asked) {
    const tk = toolkitOf(a.tool.tool_slug);
    const account = a.tool.account ?? "";
    const key = a.kind === "read" ? `read:${tk}:${account}` : `tool:${a.tool.tool_slug}:${account}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const where = `${appName(tk)}${account ? ` “${account}”` : ""}`;
    remember.push({
      type: a.kind === "read" ? "app_read" : "app_tool",
      toolkit: tk,
      ...(a.kind === "write" ? { tool: a.tool.tool_slug.toUpperCase() } : {}),
      account,
      label: `${toolWords(a.tool.tool_slug).label} in ${where}`,
    });
  }
  return {
    kind,
    app: toolkit,
    appName: appName(toolkit),
    ...(first.tool.account ? { account: first.tool.account } : {}),
    summary: `${label.charAt(0).toLowerCase()}${label.slice(1)}`,
    actions: asked.map((a) => ({ tool: a.tool.tool_slug, kind: a.kind, label: toolWords(a.tool.tool_slug).label, fields: a.kind === "write" ? fieldsOf(a.tool.arguments) : [] })),
    remember,
  };
}

/** Une ligne au journal pour une action de l'appel. */
function note(caller: Caller | undefined, a: Asked, decision: "auto" | "approved" | "denied" | "expired", device?: string, rule?: string): void {
  const toolkit = toolkitOf(a.tool.tool_slug);
  const where = `${appName(toolkit)}${a.tool.account ? ` “${a.tool.account}”` : ""}`;
  const { done, label } = toolWords(a.tool.tool_slug);
  const fields = a.kind === "write" ? fieldsOf(a.tool.arguments) : [];
  const title = fields.find((f) => f.label === "Title")?.value;
  const to = fields.find((f) => f.label === "With")?.value;
  const summary = decision === "auto" || decision === "approved" ? `${done} (${where})` : `wanted to ${label.charAt(0).toLowerCase()}${label.slice(1)} (${where})`;
  void log({
    ...(caller ? { agentId: caller.agentId, ...(caller.conversationId ? { conversationId: caller.conversationId } : {}) } : {}),
    area: "apps",
    action: a.kind,
    summary,
    decision,
    rule: rule ?? a.decision.rule,
    ...(device ? { device } : {}),
    detail: {
      app: appName(toolkit),
      tool: a.tool.tool_slug,
      ...(a.tool.account ? { account: a.tool.account } : {}),
      ...(title ? { title } : {}),
      ...(to ? { to: to.split(", ") } : {}),
      ...(a.decision.grant ? { ruleLabel: a.decision.grant.label } : {}),
    },
  });
}

// ---------------------------------------------------------------- Attendre la réponse

type Answer = { choice: AccessChoice; device?: string } | "timeout" | "closed";
const waiting = new Map<string, (a: Answer) => void>();

async function save(id: string, data: AccessRecord): Promise<void> {
  await writeAsService([{ kind: "access", id, parent: data.conversationId ?? null, data }]);
}

async function agentNameOf(caller: Caller | undefined): Promise<string | undefined> {
  if (!caller) return undefined;
  return ((await record("agent", caller.agentId))?.data as { name?: string } | null)?.name ?? (caller.agentId === "orion" ? "Orion" : undefined);
}

/** La fiche d'une carte, avant sa réponse. */
async function recordOf(caller: Caller | undefined, card: Card, now: number): Promise<AccessRecord> {
  const agentName = await agentNameOf(caller);
  return {
    kind: card.kind,
    state: "pending",
    createdAt: now,
    holdUntil: now + HOLD_MS,
    ...(caller?.conversationId ? { conversationId: caller.conversationId } : {}),
    ...(caller?.messageId ? { messageId: caller.messageId } : {}),
    ...(caller ? { agentId: caller.agentId } : {}),
    ...(agentName ? { agentName } : {}),
    app: card.app,
    appName: card.appName,
    ...(card.account ? { account: card.account } : {}),
    summary: card.summary,
    actions: card.actions,
    // Rien à retenir (les sites en ligne, projectsApi.ts) : « Autoriser une fois » ou « Refuser », à chaque fois.
    choices: ["once", ...(caller?.conversationId && card.remember.length ? (["conversation"] as const) : []), ...(caller && card.remember.length ? (["always"] as const) : []), "deny"],
  };
}

/**
 * Une action faite sans demander, que la conversation doit quand même montrer (les données des appareils) : une carte
 * déjà réglée, avec la règle qui l'a permise. Seulement sous une réponse : ailleurs, personne ne la verrait.
 */
export async function showAuto(caller: Caller | undefined, card: Card, rule: string): Promise<void> {
  if (!caller?.messageId) return;
  const now = Date.now();
  const data = await recordOf(caller, card, now);
  await save(randomUUID(), { ...data, state: "allowed", holdUntil: now, decidedAt: now, ...(rule ? { auto: rule } : {}) });
}

/**
 * La fiche, la notification, puis la réponse. Les autorisations « pour cette conversation » et « toujours » s'écrivent
 * ici ; le journal, chez l'appelant (il sait ce qui a été demandé). `device` : l'appareil qui a répondu.
 */
export async function askCard(caller: Caller | undefined, card: Card, closed: AbortSignal): Promise<{ outcome: "allowed" | "denied" | "expired"; device?: string }> {
  const id = randomUUID();
  const now = Date.now();
  const data = await recordOf(caller, card, now);
  const agentName = data.agentName;
  const label = card.actions[0]?.label ?? `${card.summary.charAt(0).toUpperCase()}${card.summary.slice(1)}`;
  await save(id, data);
  const where = `${data.appName}${data.account ? ` “${data.account}”` : ""}`;
  const detail = (card.actions[0]?.fields ?? []).map((f) => f.value).join(" · ");
  const body = `${label} · ${where}${detail ? `: ${detail}` : ""}`.slice(0, 200);
  // « Autoriser une fois » et « Refuser » sur la notification : elle dit l'action en entier (actions.ts).
  const buttons = register({
    kind: "approval",
    alertId: `access-${id}`,
    conversationId: data.conversationId ?? "",
    title: agentName ?? "Your agent",
    expiresAt: data.holdUntil,
    approvable: true,
    answer: async (reply, by) => {
      if (reply.action !== "approve" && reply.action !== "deny") return "gone";
      const resolve = waiting.get(id);
      if (!resolve) return "elsewhere";
      resolve({ choice: reply.action === "approve" ? "once" : "deny", device: by.deviceName });
      return "done";
    },
  });
  void notify({ id: `access-${id}`, conversationId: data.conversationId ?? "", title: `${agentName ?? "Your agent"} wants to ${data.summary}`, body, ...buttons });

  const answer = await new Promise<Answer>((resolve) => {
    const done = (a: Answer) => {
      clearTimeout(timer);
      waiting.delete(id);
      resolve(a);
    };
    const timer = setTimeout(() => done("timeout"), HOLD_MS);
    waiting.set(id, done);
    if (closed.aborted) done("closed");
    closed.addEventListener("abort", () => done("closed"), { once: true });
  });

  if (answer === "timeout" || answer === "closed") {
    await save(id, { ...data, state: "expired" });
    return { outcome: "expired" };
  }
  const { choice, device } = answer;
  const allowed = choice !== "deny";
  if (allowed && (choice === "conversation" || choice === "always") && caller) await remember(caller, card.remember, choice, device);
  await save(id, { ...data, state: allowed ? "allowed" : "denied", decision: choice, decidedAt: Date.now(), ...(device ? { deviceName: device } : {}) });
  return { outcome: allowed ? "allowed" : "denied", ...(device ? { device } : {}) };
}

/** « Pour toute cette conversation », « Toujours… » : une autorisation par action, écrite par le service. */
async function remember(caller: Caller, wanted: Remember[], choice: "conversation" | "always", device?: string): Promise<void> {
  const changes: { kind: string; id: string; parent: string; data: Omit<Grant, "id"> }[] = [];
  for (const r of wanted) {
    const data: Omit<Grant, "id"> = {
      scope: choice === "always" ? "agent" : "conversation",
      agentId: caller.agentId,
      ...(choice === "conversation" && caller.conversationId ? { conversationId: caller.conversationId } : {}),
      type: r.type,
      toolkit: r.toolkit,
      ...(r.tool ? { tool: r.tool } : {}),
      account: r.account,
      label: r.label,
      createdAt: Date.now(),
      createdBy: "orion-sync",
    };
    changes.push({ kind: "grant", id: `g_${randomUUID().replace(/-/g, "").slice(0, 16)}`, parent: data.scope === "agent" ? caller.agentId : caller.conversationId!, data });
  }
  await writeAsService(changes);
  for (const c of changes) {
    void log({
      agentId: caller.agentId,
      ...(caller.conversationId ? { conversationId: caller.conversationId } : {}),
      area: "settings",
      action: "grant",
      summary: `You allowed ${choice === "always" ? "always" : "for this conversation"}: “${c.data.label}”`,
      decision: "changed",
      ...(device ? { device } : {}),
      detail: { ruleLabel: c.data.label },
    });
  }
}

/** `POST /orion/v1/access/:id` : la réponse d'un appareil, pendant que l'agent attend. */
export async function answerAccess(id: string, choice: AccessChoice, device?: string): Promise<AccessRecord> {
  const current = (await record("access", id))?.data as AccessRecord | null | undefined;
  if (!current) throw new HttpError(404, "This request no longer exists.");
  const resolve = waiting.get(id);
  if (!resolve || current.state !== "pending") throw new HttpError(409, "This request is no longer waiting for an answer.");
  if (!current.choices.includes(choice)) throw new HttpError(400, "This answer doesn't fit this request.");
  resolve({ choice, ...(device ? { device } : {}) });
  return { ...current, state: choice === "deny" ? "denied" : "allowed", decision: choice, decidedAt: Date.now(), ...(device ? { deviceName: device } : {}) };
}

export const ACCESS_CHOICES: readonly AccessChoice[] = ["once", "conversation", "always", "deny"];
