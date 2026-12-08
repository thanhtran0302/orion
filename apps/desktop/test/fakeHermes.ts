/**
 * Un faux Hermes derrière le faux Orion Sync (fakes.ts) : `/v1/runs`, l'API des sessions, la lecture de la mémoire par le
 * service (`/orion/v1/memory`, fonction « memory ») et les documents (fonction « documents »), juste assez pour l'import
 * de mémoire (ticket #43).
 *
 * - Une tâche discrète (« Tâche technique pour l'app Orion… », main/quiet.ts) : le faux agent appelle l'outil `memory`
 *   avec chaque ligne JSON de la tâche, comme Hermes 0.22.5 (tools/memory_tool.py, memory_tool_store.py) : un lot
 *   `operations` tout ou rien, plafond vérifié sur le total, doublon ignoré, « Operation N » pour un contenu refusé,
 *   `staged` quand le serveur fait valider les écritures, refus de vider une mémoire par un lot. Il lance aussi la commande
 *   de lecture de main/memory.ts quand la tâche la demande.
 * - Tout autre run (le tri, « Faire tenir ») : le modèle répond `answer(input, instructions)` ; null, le run échoue.
 *   Par défaut, un tri qui garde chaque ligne telle quelle, et « Faire tenir » qui coupe chaque ligne à 40 caractères.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";

type Reply = { status: number; body?: unknown };
type Message = { role: string; content?: string; tool_name?: string };
type Run = { id: string; session: string; input: string; instructions?: string; status: "completed" | "failed"; output?: string; error?: string };

export type FakeHermes = {
  /** USER.md et MEMORY.md, entrée par entrée. */
  memory: { user: string[]; memory: string[] };
  limits: { user: number; memory: number };
  /** `memory.write_approval` : chaque écriture est mise en attente. */
  writeApproval: boolean;
  /** Ce que `_scan_memory_content` refuse. */
  blocked: RegExp | null;
  /** Le modèle, pour un run qui n'est pas une tâche discrète. null : le run échoue. */
  answer: (input: string, instructions: string) => string | null;
  /** Le texte d'un run qui échoue (`answer` rend null) ; `OVERLOADED` : tous les moteurs saturés (ticket 21). */
  failure: string;
  /** Le nombre de tâches discrètes où le faux agent oublie d'appeler l'outil. */
  lazy: number;
  runs: Run[];
  sessions: Map<string, Message[]>;
  /** Les sessions supprimées. */
  deleted: string[];
  /** Les documents envoyés (fonction « documents »). */
  documents: { id: string; name: string; text: string; category?: string; description?: string }[];
};

const DELIMITER = "\n§\n";

/** Ce que Hermes 0.22.5 laisse quand toute sa chaîne de moteurs est saturée (ticket 21, `engineBusy`). */
export const OVERLOADED = "Error code: 429 - {'error': {'code': '1305', 'message': 'The service may be temporarily overloaded, please try again later'}}";

export function fakeHermes(): FakeHermes {
  return {
    memory: { user: [], memory: [] },
    limits: { user: 1375, memory: 2200 },
    writeApproval: false,
    blocked: null,
    answer: keepEverything,
    failure: "Le fournisseur du modèle ne répond pas.",
    lazy: 0,
    runs: [],
    sessions: new Map(),
    deleted: [],
    documents: [],
  };
}

/** Le tri par défaut : chaque ligne gardée telle quelle (ou coupée à 40 caractères pour « Faire tenir »). */
export function keepEverything(input: string, instructions: string): string {
  const fit = /raccourcis/i.test(instructions);
  const facts = [...input.matchAll(/^(\d+)\. \[([^\]]+)\](?: → (\w+))? (.*?)(?: \(appris en [^)]*\))?$/gm)].map((m) => {
    const target = m[3] ?? (m[2] === "projets" || m[2] === "habitudes" ? "memory" : "user");
    const text = fit && m[4].length > 40 ? `${m[4].slice(0, 39).trim()}…` : m[4];
    return { i: Number(m[1]), target, text };
  });
  return `Voici le tri.\n\n\`\`\`orion-import\n${JSON.stringify({ facts })}\n\`\`\``;
}

const chars = (n: number) => n.toLocaleString("en-US");

/** L'outil memory de Hermes 0.22.5, pour un appel. */
export function memoryTool(hermes: FakeHermes, args: Record<string, unknown>): Record<string, unknown> {
  const target = args.target === "user" ? "user" : args.target === "memory" ? "memory" : null;
  if (!target) return { success: false, error: `Invalid memory target '${String(args.target)}'. Use 'memory' or 'user'.` };
  const file = target === "user" ? "USER.md" : "MEMORY.md";
  const entries = hermes.memory[target];
  const limit = hermes.limits[target];
  const usage = (list: string[]) => `${Math.min(100, Math.floor((list.join(DELIMITER).length / limit) * 100))}% — ${chars(list.join(DELIMITER).length)}/${chars(limit)} chars`;
  const done = (working: string[], message: string) => {
    if (hermes.writeApproval) return { success: true, staged: true, pending_id: `pend_${randomBytes(3).toString("hex")}`, message: "This memory write was staged for your approval." };
    hermes.memory[target] = working;
    return { success: true, done: true, target, usage: usage(working), entry_count: working.length, message, note: "Write saved. This update is complete — do not repeat it." };
  };
  const batchFail = (message: string) => ({ success: false, error: `${message} No operations were applied (batch is all-or-nothing).`, usage: `${chars(entries.join(DELIMITER).length)}/${chars(limit)}` });
  const find = (list: string[], old: string) => {
    const exact = list.indexOf(old);
    if (exact >= 0) return exact;
    const matches = list.flatMap((e, i) => (e.includes(old) ? [i] : []));
    return matches.length === 1 ? matches[0] : -1;
  };

  if (Array.isArray(args.operations)) {
    const ops = args.operations as Record<string, unknown>[];
    if (!ops.length) return { success: false, error: "operations list is empty." };
    for (const [i, op] of ops.entries()) {
      if (op.action === "add" && typeof op.content === "string" && hermes.blocked?.test(op.content)) {
        return { success: false, error: `Operation ${i + 1}: Blocked: content matches threat pattern 'exfil_instruction'. Memory entries enter the system prompt.` };
      }
    }
    const working = [...entries];
    for (const [i, op] of ops.entries()) {
      const pos = `Operation ${i + 1} (${String(op.action ?? "unknown")})`;
      if (op.action === "add") {
        const content = String(op.content ?? "").trim();
        if (!content) return batchFail(`${pos}: content is required.`);
        if (!working.includes(content)) working.push(content);
      } else if (op.action === "remove") {
        const old = String(op.old_text ?? "").trim();
        const at = old ? find(working, old) : -1;
        if (at < 0) return batchFail(`${pos}: No entry matched '${old}'. Retry the remove with old_text copied verbatim from the intended entry.`);
        working.splice(at, 1);
      } else return batchFail(`${pos}: unknown action. Use add, patch, or remove.`);
    }
    if (entries.length && !working.length) {
      return batchFail(`Refusing to empty ${file}: this batch would remove every entry from a previously non-empty store. To delete the final entry deliberately, use single remove() calls.`);
    }
    const total = working.join(DELIMITER).length;
    if (total > limit) {
      return batchFail(`Applying all ${ops.length} operations would put memory at ${chars(total)}/${chars(limit)} chars: free at least ${chars(total - limit)} chars more. Add removes or shortening patches of other stale entries to the same batch, then retry.`);
    }
    return done(working, `Applied ${ops.length} operation(s).`);
  }

  if (args.action === "add") {
    const content = String(args.content ?? "").trim();
    if (!content) return { success: false, error: "Content is required for 'add' action." };
    if (hermes.blocked?.test(content)) return { success: false, error: "Blocked: content matches threat pattern 'exfil_instruction'." };
    if (entries.includes(content)) return { success: true, done: true, target, usage: usage(entries), entry_count: entries.length, message: "Entry already exists (no duplicate added)." };
    const working = [...entries, content];
    if (working.join(DELIMITER).length > limit) return { success: false, error: `Memory at ${chars(entries.join(DELIMITER).length)}/${chars(limit)} chars. Adding this entry would exceed the limit.`, current_entries: entries };
    return done(working, "Entry added.");
  }
  if (args.action === "remove") {
    const old = String(args.old_text ?? "").trim();
    const at = old ? find(entries, old) : -1;
    if (at < 0) return { success: false, error: `No entry matched '${old}'.` };
    return done(entries.filter((_, i) => i !== at), "Entry removed.");
  }
  return { success: false, error: "Provide either 'action' (single op) or 'operations' (batch list). Got neither." };
}

/** Ce que fait le faux agent d'une tâche discrète : chaque ligne JSON est un appel à l'outil memory. */
function quietTask(hermes: FakeHermes, input: string): Message[] {
  const messages: Message[] = [{ role: "user", content: input }];
  if (hermes.lazy > 0) {
    hermes.lazy--;
    return [...messages, { role: "assistant", content: "OK" }];
  }
  for (const line of input.split("\n")) {
    const text = line.trim();
    if (!text.startsWith("{") || !text.includes('"target"')) continue;
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(text) as Record<string, unknown>;
    } catch {
      continue;
    }
    messages.push({ role: "assistant", content: "" }, { role: "tool", tool_name: "memory", content: JSON.stringify(memoryTool(hermes, args)) });
  }
  // La commande de lecture de main/memory.ts : la sortie du terminal est elle-même en JSON.
  if (input.includes("ORION_MEMORY_BEGIN")) {
    const files = { memory: hermes.memory.memory.join(DELIMITER), user: hermes.memory.user.join(DELIMITER) };
    messages.push({ role: "tool", tool_name: "terminal", content: JSON.stringify({ output: `ORION_MEMORY_BEGIN${JSON.stringify(files)}ORION_MEMORY_END\n`, exit_code: 0 }) });
  }
  return [...messages, { role: "assistant", content: "OK" }];
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  try {
    return (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) ?? {};
  } catch {
    return {};
  }
}

const USAGE = { input_tokens: 1800, output_tokens: 400, cache_read_tokens: 0 };

/**
 * Les routes du faux Hermes (après la clé, dans fakes.ts) : une réponse, null quand la réponse est déjà partie (le flux
 * d'événements), undefined quand la route n'est pas à lui.
 */
export async function hermesRoute(hermes: FakeHermes, features: string[], req: IncomingMessage, res: ServerResponse, path: string): Promise<Reply | null | undefined> {
  if (req.method === "GET" && path === "/orion/v1/memory" && features.includes("memory")) {
    return { status: 200, body: { memory: hermes.memory.memory.join(DELIMITER), user: hermes.memory.user.join(DELIMITER) } };
  }

  if (req.method === "POST" && path === "/v1/runs") {
    const { input, session_id, instructions } = await body(req);
    const text = typeof input === "string" ? input : JSON.stringify(input);
    const session = String(session_id ?? "");
    const run: Run = { id: `run_${randomBytes(6).toString("hex")}`, session, input: text, ...(typeof instructions === "string" ? { instructions } : {}), status: "completed" };
    if (text.startsWith("Tâche technique pour l'app Orion")) {
      hermes.sessions.set(session, quietTask(hermes, text));
      run.output = "OK";
    } else {
      const output = hermes.answer(text, run.instructions ?? "");
      if (output === null) Object.assign(run, { status: "failed", error: hermes.failure });
      else run.output = output;
      hermes.sessions.set(session, [{ role: "user", content: text }, { role: "assistant", content: output ?? "" }]);
    }
    hermes.runs.push(run);
    return { status: 202, body: { run_id: run.id, status: "started" } };
  }

  const runPath = /^\/v1\/runs\/([^/]+)(\/events|\/stop)?$/.exec(path);
  if (runPath) {
    const run = hermes.runs.find((r) => r.id === runPath[1]);
    if (!run) return { status: 404, body: { error: { message: "Run not found" } } };
    if (runPath[2] === "/stop") return { status: 200, body: { status: "stopping" } };
    if (runPath[2] === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      const event = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
      if (run.status === "completed") {
        event({ event: "message.delta", delta: run.output ?? "" });
        event({ event: "run.completed", output: run.output ?? "", usage: USAGE });
      } else event({ event: "run.failed", error: run.error });
      res.end();
      return null;
    }
    return { status: 200, body: { run_id: run.id, status: run.status, output: run.output, usage: USAGE, ...(run.error ? { error: run.error } : {}) } };
  }

  const sessionPath = /^\/api\/sessions\/([^/]+)(\/messages)?$/.exec(path);
  if (sessionPath) {
    const id = decodeURIComponent(sessionPath[1]);
    if (req.method === "DELETE") {
      hermes.deleted.push(id);
      hermes.sessions.delete(id);
      return { status: 200, body: { deleted: true } };
    }
    if (sessionPath[2]) return { status: 200, body: { data: hermes.sessions.get(id) ?? [] } };
    return { status: 200, body: { session: { id } } };
  }

  if (path.startsWith("/orion/v1/documents") && features.includes("documents")) {
    const id = /^\/orion\/v1\/documents\/([^/]+)$/.exec(path)?.[1];
    const doc = id ? hermes.documents.find((d) => d.id === id) : undefined;
    const shown = (d: FakeHermes["documents"][number]) => {
      const size = Buffer.byteLength(d.text);
      return { id: d.id, name: d.name, mime: "text/markdown", size, addedAt: Date.now(), updatedAt: Date.now(), path: `/home/hermes/documents/${d.id}/${d.name}`, textChars: d.text.length, ...(d.category ? { category: d.category } : {}), ...(d.description ? { description: d.description } : {}) };
    };
    if (req.method === "POST" && path === "/orion/v1/documents") {
      const { name, text, data } = await body(req);
      const created = { id: `doc_${randomBytes(4).toString("hex")}`, name: String(name), text: typeof text === "string" ? text : Buffer.from(String(data ?? ""), "base64").toString("utf8") };
      hermes.documents.push(created);
      return { status: 201, body: { document: shown(created) } };
    }
    if (doc && req.method === "PATCH") {
      const { category, description } = await body(req);
      if (typeof category === "string") doc.category = category;
      if (typeof description === "string") doc.description = description;
      return { status: 200, body: { document: shown(doc) } };
    }
    if (doc && req.method === "DELETE") {
      hermes.documents = hermes.documents.filter((d) => d !== doc);
      return { status: 200, body: {} };
    }
    if (req.method === "GET" && path === "/orion/v1/documents") return { status: 200, body: { used: 0, quota: 1_000_000_000, count: hermes.documents.length } };
  }
  return undefined;
}
