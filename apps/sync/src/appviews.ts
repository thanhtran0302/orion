/**
 * Les vues des applications connectées (ticket 34). Quand l'agent lit une application par le relais (`/mcp/apps`,
 * apps.ts) et qu'elle répond par une liste (des messages Slack, des tickets GitHub, des pages Notion, des fichiers
 * Drive…), le service en fait une vue : une fiche `view` pas encore rattachée à une conversation, avec seulement ce
 * qu'elle montre. La réponse que reçoit l'agent garde le résultat tel quel, et gagne une ligne : le bloc
 * ```orion-show {"id": "v_…"}``` à écrire pour montrer la vue. L'app, en lisant ce bloc, la rattache à la conversation
 * (apps/desktop/src/shared/views.ts) : le service n'a pas besoin de savoir de quelle conversation venait l'appel.
 *
 * Une vue jamais montrée est effacée au bout d'une heure. Aucun jeton, identifiant technique ni lien autre que https
 * n'est gardé. Une erreur ici laisse passer la réponse d'origine, sans vue.
 */
import { randomUUID } from "node:crypto";
import { force, recordsOf, type Change } from "./db.ts";
import { SENDING } from "./sends.ts";

const SERVICE_DEVICE = "orion-sync";
const UNSHOWN_MS = 60 * 60_000;
const MAX_ITEMS = 50;
/** Ce qui ne doit jamais sortir d'un résultat : les secrets, et ce qui ne sert qu'aux machines. */
const HIDDEN = /token|secret|password|passwd|cookie|auth|api_?key|signature|etag|hash|cursor|scope|payload|raw|html|css|base64|thumbnail_?link|icon_?link/i;

type Deps = { serialize: <T>(task: () => Promise<T>) => Promise<T>; broadcast: (rev: number) => void };
let deps: Deps | null = null;

export function startAppViews(next: Deps): void {
  deps = next;
  setInterval(() => void sweep().catch(() => {}), 15 * 60_000).unref();
}

type Tool = { tool_slug?: unknown; arguments?: unknown; account?: unknown };

/** Un appel à lire des applications (pas un envoi, que sends.ts retient) : les outils, dans l'ordre. */
export function readingCall(body: string): Tool[] | null {
  let msg: { method?: unknown; params?: { name?: unknown; arguments?: { tools?: unknown } } };
  try {
    msg = JSON.parse(body);
  } catch {
    return null;
  }
  if (!msg || Array.isArray(msg) || msg.method !== "tools/call" || msg.params?.name !== "COMPOSIO_MULTI_EXECUTE_TOOL") return null;
  const tools = (Array.isArray(msg.params.arguments?.tools) ? msg.params.arguments.tools : []) as Tool[];
  return tools.length && !tools.some((t) => typeof t?.tool_slug === "string" && SENDING.test(t.tool_slug)) ? tools : null;
}

/** La forme d'une vue, d'après l'application. */
export type Form = "messages" | "tickets" | "pages" | "files" | "events" | "people" | "mails" | "generic";

function formOf(slug: string): Form {
  const app = slug.split("_")[0];
  if (/^(SLACK|DISCORD|MICROSOFT|TEAMS|WHATSAPP|TELEGRAM|INTERCOM)/.test(app)) return "messages";
  if (/^(GMAIL|OUTLOOK)/.test(app) && /MAIL|MESSAGE|THREAD/.test(slug)) return "mails";
  if (/^(GITHUB|GITLAB|LINEAR|JIRA|TRELLO|ASANA|TODOIST|CLICKUP|MONDAY|BASECAMP|SHORTCUT|NOTION)/.test(app) && /ISSUE|TICKET|TASK|CARD|PULL|PR_|ITEM|TODO/.test(slug)) return "tickets";
  if (/^(NOTION|CONFLUENCE|GOOGLEDOCS|CODA|EVERNOTE)/.test(app)) return "pages";
  if (/^(GOOGLEDRIVE|DROPBOX|ONEDRIVE|BOX|SHAREPOINT)/.test(app)) return "files";
  if (/CALENDAR|CALENDLY|EVENT/.test(slug)) return "events";
  if (/^(HUBSPOT|PIPEDRIVE|SALESFORCE|ZOHO|ATTIO)/.test(app) || /CONTACT|PEOPLE|PERSON/.test(slug)) return "people";
  return "generic";
}

const APP_NAMES: Record<string, string> = {
  SLACK: "Slack", GITHUB: "GitHub", LINEAR: "Linear", NOTION: "Notion", GOOGLEDRIVE: "Google Drive", GMAIL: "Gmail",
  GOOGLECALENDAR: "Google Agenda", JIRA: "Jira", TRELLO: "Trello", ASANA: "Asana", TODOIST: "Todoist", DROPBOX: "Dropbox",
  ONEDRIVE: "OneDrive", HUBSPOT: "HubSpot", DISCORD: "Discord", GOOGLEDOCS: "Google Docs", GOOGLESHEETS: "Google Sheets",
  OUTLOOK: "Outlook", CONFLUENCE: "Confluence", CLICKUP: "ClickUp", GITLAB: "GitLab", CALENDLY: "Calendly",
};
const appName = (slug: string) => APP_NAMES[slug.split("_")[0]] ?? slug.split("_")[0].charAt(0) + slug.split("_")[0].slice(1).toLowerCase();

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const short = (v: unknown, max = 300): string | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") return undefined;
  const s = v.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : undefined;
};
function https(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** La plus grande liste d'objets d'un résultat, à trois niveaux au plus. */
function mainList(data: unknown, depth = 0): Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter(isObj).length >= Math.min(1, data.length) && data.some(isObj) ? (data.filter(isObj) as Record<string, unknown>[]) : [];
  if (!isObj(data) || depth > 3) return [];
  let best: Record<string, unknown>[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (HIDDEN.test(k)) continue;
    const found = mainList(v, depth + 1);
    if (found.length > best.length) best = found;
  }
  return best;
}

const pick = (o: Record<string, unknown>, keys: string[], max = 300): string | undefined => {
  for (const k of keys) {
    const parts = k.split(".");
    let v: unknown = o;
    for (const p of parts) v = isObj(v) ? v[p] : undefined;
    const s = short(v, max);
    if (s) return s;
  }
  return undefined;
};

/** Une date lisible par l'app (ISO), d'une date ISO, de secondes ou de millisecondes (les `ts` de Slack). */
function dateOf(o: Record<string, unknown>): string | undefined {
  for (const k of ["updated_at", "updatedAt", "modifiedTime", "last_edited_time", "created_at", "createdAt", "createdTime", "created_time", "date", "timestamp", "messageTimestamp", "ts", "start.dateTime", "start.date", "dueDate", "due_date", "due"]) {
    let v: unknown = o;
    for (const p of k.split(".")) v = isObj(v) ? v[p] : undefined;
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return v;
    const n = typeof v === "number" ? v : typeof v === "string" && /^\d{9,13}(\.\d+)?$/.test(v) ? Number(v) : NaN;
    if (Number.isFinite(n) && n > 0) return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  }
  return undefined;
}

export type AppItem = { title: string; subtitle?: string; state?: string; date?: string; url?: string; meta?: string[] };

/** Un élément du résultat, avec ce qui se lit : un titre, qui ou quel état, une date, un lien. */
function itemOf(o: Record<string, unknown>, form: Form): AppItem | null {
  const title =
    form === "messages"
      ? pick(o, ["text", "message", "content", "body", "subject"], 600)
      : pick(o, ["title", "name", "subject", "summary", "properties.Name.title.0.plain_text", "properties.title.title.0.plain_text", "displayName", "full_name", "email", "text", "message"]);
  if (!title) return null;
  const subtitle = pick(o, ["user_name", "username", "user.name", "user.login", "author.name", "author.login", "sender", "from", "creator.name", "owner.login", "assignee.name", "assignee.login", "assignee.displayName", "organizer.email", "company", "mimeType", "repository.full_name", "team.name"], 120);
  const state = pick(o, ["state.name", "state", "status.name", "status", "priorityLabel", "stage"], 60);
  const url = https(o.url) ?? https(o.html_url) ?? https(o.permalink) ?? https(o.webViewLink) ?? https(o.web_url) ?? https(o.link) ?? https(o.htmlLink) ?? https(o.webUrl) ?? https(o.public_url);
  const meta: string[] = [];
  const replies = typeof o.reply_count === "number" ? o.reply_count : undefined;
  if (replies) meta.push(`${replies} réponse${replies > 1 ? "s" : ""}`);
  const identifier = pick(o, ["identifier", "key", "number"], 30);
  if (identifier && form === "tickets") meta.push(identifier.startsWith("#") || /[A-Z]+-\d+/.test(identifier) ? identifier : `#${identifier}`);
  const date = dateOf(o);
  return { title, ...(subtitle && subtitle !== title ? { subtitle } : {}), ...(state ? { state } : {}), ...(date ? { date } : {}), ...(url ? { url } : {}), ...(meta.length ? { meta } : {}) };
}

/** Le titre d'une vue : « Slack · 12 messages ». */
function titleOf(slug: string, form: Form, n: number, args: Record<string, unknown>): string {
  const what = { messages: "message", tickets: "élément", pages: "page", files: "fichier", events: "rendez-vous", people: "personne", mails: "mail", generic: "résultat" }[form];
  const plural = n > 1 && what !== "rendez-vous" ? "s" : "";
  const where = short(args.channel_name ?? args.channel ?? args.repo ?? args.repository ?? args.query ?? args.q, 60);
  return `${appName(slug)}${where ? ` · ${where.startsWith("#") || form !== "messages" ? where : `#${where}`}` : ""} · ${n} ${what}${plural}`;
}

type Result = { tool_slug?: unknown; error?: unknown; response?: { data?: unknown } };

/** Les vues d'une réponse de l'outil de Composio, écrites ; et la réponse, avec le bloc à écrire pour chacune. */
export async function withViews(tools: Tool[], responseText: string): Promise<string> {
  if (!deps) return responseText;
  try {
    const sse = !responseText.trimStart().startsWith("{");
    const lines = sse ? responseText.split("\n") : [];
    const index = sse ? lines.findIndex((l) => l.startsWith("data:") && l.includes('"result"')) : -1;
    const rpc = JSON.parse(sse ? (index >= 0 ? lines[index].slice(5) : "null") : responseText) as { result?: { content?: { type?: string; text?: string }[] } } | null;
    const content = rpc?.result?.content;
    const text = content?.[0]?.text;
    if (!content || typeof text !== "string") return responseText;
    const out = JSON.parse(text) as { data?: { results?: Result[] } };
    const results = out?.data?.results ?? [];
    const changes: Change[] = [];
    const shown: string[] = [];
    const now = Date.now();
    results.forEach((r, i) => {
      const slug = typeof r.tool_slug === "string" ? r.tool_slug : typeof tools[i]?.tool_slug === "string" ? String(tools[i].tool_slug) : "";
      if (!slug || r.error || !r.response) return;
      const form = formOf(slug);
      const items = mainList(r.response.data).slice(0, MAX_ITEMS).flatMap((o) => (itemOf(o, form) ? [itemOf(o, form)!] : []));
      if (!items.length) return;
      const args = isObj(tools[i]?.arguments) ? (tools[i].arguments as Record<string, unknown>) : {};
      const id = `v_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const account = short(tools[i]?.account, 80);
      changes.push({
        kind: "view",
        id,
        parent: null,
        at: now,
        data: {
          type: "app",
          key: id,
          conversationId: "",
          messageId: "",
          lastMessageId: "",
          title: titleOf(slug, form, items.length, args),
          spec: { app: appName(slug), toolkit: slug.split("_")[0].toLowerCase(), form, items, ...(account ? { account } : {}) },
          createdAt: now,
          updatedAt: now,
        },
      });
      shown.push(id);
    });
    if (!changes.length) return responseText;
    const rev = await deps.serialize(() => force(SERVICE_DEVICE, changes));
    deps.broadcast(rev);
    const hint = shown
      .map((id) => `\`\`\`orion-show\n{"id": "${id}"}\n\`\`\``)
      .join("\n");
    content.push({
      type: "text",
      text: `[Orion] ${shown.length > 1 ? "Ces résultats sont aussi des vues prêtes" : "Ce résultat est aussi une vue prête"} pour l'utilisateur. Pour ${shown.length > 1 ? "les" : "la"} lui montrer, écris dans ta réponse, tel quel :\n${hint}\nPuis dis en deux phrases ce qui compte, sans recopier la liste.`,
    });
    const next = JSON.stringify(rpc);
    if (!sse) return next;
    lines[index] = `data: ${next}`;
    return lines.join("\n");
  } catch {
    return responseText;
  }
}

/** Les vues jamais montrées s'effacent au bout d'une heure. */
async function sweep(): Promise<void> {
  if (!deps) return;
  const old = (await recordsOf("view")).filter((r) => r.parent === null && r.data?.type === "app" && Date.now() - Number(r.data?.createdAt ?? r.at) > UNSHOWN_MS);
  if (!old.length) return;
  const rev = await deps.serialize(() => force(SERVICE_DEVICE, old.map((r) => ({ kind: "view", id: r.id, parent: null, data: null, at: Date.now() }))));
  deps.broadcast(rev);
}
