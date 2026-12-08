/**
 * Le terminal du Mac pour les agents (voir apps/sync/src/mac.ts) : quand « Les agents peuvent utiliser ce Mac » est
 * activé, l'app garde un flux ouvert avec le service, reçoit les commandes que les agents demandent par l'outil
 * `mac_terminal`, les juge (macCommand.ts), demande ton feu vert quand il le faut, les lance et rend le résultat.
 *
 * - Seulement sur le Mac (jamais sur iOS), et seulement quand l'app est ouverte : sinon l'agent apprend que le Mac
 *   n'est pas joignable.
 * - Une commande : zsh de connexion (le PATH de ton Terminal), dans ton dossier personnel par défaut, sans saisie,
 *   2 minutes au plus, sortie coupée au-delà de 50 000 caractères. Les variables qui ressemblent à des secrets
 *   (TOKEN, KEY, SECRET, PASSWORD…) ne lui sont pas transmises.
 * - Feu vert : 5 minutes pour répondre, sinon la commande n'est pas lancée. « Toujours » ajoute une règle, que tu
 *   retires dans les Réglages ; « Tout demander » les met toutes de côté.
 * - Journal : les 100 dernières commandes et ce qui a été décidé (userData/mac-terminal.json).
 */
import { app } from "electron";
import { spawn } from "node:child_process";
import { existsSync, globSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { MacAccess, MacChoice, MacEntry, MacRequest, MacState } from "../shared/types";
import { getAgent } from "./agents";
import { allConversations } from "./conversations";
import { getConversation } from "./conversations";
import { effectiveTrust } from "../shared/trust";
import { MASTER_ID } from "../shared/types";
import { judge } from "./macCommand";
import { resolveSettings } from "./settings";
import { readSse } from "./sse";
import { callService, deviceId, onServiceReady, serviceHas } from "./sync";

const ANSWER_MS = 5 * 60_000;
const RUN_MS = 2 * 60_000;
const OUTPUT_MAX = 50_000;
const JOURNAL_MAX = 100;
const RETRY_MS = 10_000;

type Run = { id: string; command: string; cwd?: string; reason?: string };
type Result = { status: "done" | "denied" | "timeout" | "error"; exitCode?: number | null; stdout?: string; stderr?: string; truncated?: boolean; error?: string };
type Saved = { access: MacAccess; journal: MacEntry[] };

export type MacDeps = {
  /** L'état a changé : l'interface suit. */
  changed: (state: MacState) => void;
  /** Une commande attend ton feu vert : prévenir si Orion n'est pas au premier plan. */
  ask: (request: MacRequest) => void;
};

const file = () => join(app.getPath("userData"), "mac-terminal.json");

let deps: MacDeps = { changed: () => {}, ask: () => {} };
let saved: Saved | null = null;
let stream: AbortController | null = null;
let connected = false;
let retry: ReturnType<typeof setTimeout> | undefined;
const pending = new Map<string, { request: MacRequest; answer: (choice: MacChoice | "timeout") => void }>();

export function startMac(next: MacDeps): void {
  deps = next;
  // Le service vient d'être joint, ou relu : on s'y abonne s'il sait relayer les commandes.
  onServiceReady(() => {
    if (!stream || !shouldListen()) reconnect();
  });
}

export function macState(): MacState {
  const { access, journal } = load();
  for (const { request } of pending.values()) request.agent ??= agentAtWork();
  return { access, available: serviceHas("mac"), connected, pending: [...pending.values()].map((p) => p.request), journal };
}

export function setMacAccess(patch: Partial<Pick<MacAccess, "enabled" | "level">>): MacState {
  const s = load();
  if (typeof patch.enabled === "boolean") s.access.enabled = patch.enabled;
  if (patch.level === "read" || patch.level === "ask") s.access.level = patch.level;
  save();
  // Coupé : ce qui attendait ton feu vert est refusé.
  if (!s.access.enabled) for (const p of pending.values()) p.answer("deny");
  reconnect();
  return publish();
}

export function forgetMacRule(rule: string): MacState {
  const s = load();
  s.access.always = s.access.always.filter((r) => r !== rule);
  save();
  return publish();
}

export function answerMac(id: string, choice: MacChoice): void {
  pending.get(id)?.answer(choice);
}

function publish(): MacState {
  const state = macState();
  deps.changed(state);
  return state;
}

// ---------------------------------------------------------------- Le flux du service

function shouldListen(): boolean {
  const { url, token } = resolveSettings();
  return process.platform === "darwin" && load().access.enabled && serviceHas("mac") && Boolean(url && token && deviceId());
}

function reconnect(): void {
  clearTimeout(retry);
  stream?.abort();
  stream = null;
  if (connected) {
    connected = false;
    publish();
  }
  if (shouldListen()) listen();
}

function listen(): void {
  const { url, token } = resolveSettings();
  const abort = new AbortController();
  stream = abort;
  const address = `${url!.replace(/\/+$/, "")}/orion/v1/mac/channel?device=${encodeURIComponent(deviceId()!)}&name=${encodeURIComponent(hostname().replace(/\.local$/, ""))}`;
  void (async () => {
    const res = await fetch(address, { headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" }, signal: abort.signal });
    if (!res.ok || !res.body) throw new Error(`Le service a répondu ${res.status}.`);
    connected = true;
    publish();
    for await (const event of readSse(res.body)) {
      const run = JSON.parse(event.data) as Run & { type?: string };
      if (run.type === "run" && typeof run.id === "string" && typeof run.command === "string") void handle(run);
    }
  })()
    .catch((e: unknown) => {
      if (!abort.signal.aborted) console.error(`Terminal du Mac : ${(e as Error).message}`);
    })
    .finally(() => {
      if (stream !== abort) return;
      stream = null;
      connected = false;
      publish();
      if (shouldListen()) retry = setTimeout(() => !stream && shouldListen() && listen(), RETRY_MS);
    });
}

// ---------------------------------------------------------------- Une commande

async function handle(run: Run): Promise<void> {
  const { access } = load();
  // Les niveaux de confiance (ticket 7) : un agent à « Me demander » fait demander même la lecture. Les autres niveaux
  // gardent le réglage « Ce Mac », qui reste le plafond : « Me laisser faire » ne fait jamais passer une écriture.
  const worker = workerAtWork();
  const asks = serviceHas("trust") && worker !== undefined && effectiveTrust(getConversation(worker.conversationId), getAgent(worker.agentId ?? MASTER_ID)) === "ask";
  const verdict = judge(run.command, asks ? "ask" : access.level, access.always, expander(run.cwd));
  if (verdict.auto) {
    const agent = agentAtWork()?.name;
    return finish(run, await execute(run), verdict.why === "lecture" ? "lecture" : "toujours", agent, worker);
  }

  const request: MacRequest = {
    id: run.id,
    command: run.command,
    ...(run.cwd ? { cwd: run.cwd } : {}),
    ...(run.reason ? { reason: run.reason } : {}),
    why: verdict.why as MacRequest["why"],
    rules: verdict.rules,
    agent: agentAtWork(),
    expiresAt: Date.now() + ANSWER_MS,
  };
  const choice = await new Promise<MacChoice | "timeout">((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), ANSWER_MS);
    pending.set(run.id, {
      request,
      answer: (c) => {
        clearTimeout(timer);
        resolve(c);
      },
    });
    publish();
    deps.ask(request);
  });
  pending.delete(run.id);
  publish();

  if (choice === "deny") return finish(run, { status: "denied" }, "refusée", request.agent?.name, worker);
  if (choice === "timeout") return finish(run, { status: "timeout" }, "sans réponse", request.agent?.name, worker);
  if (choice === "always" && request.rules.length) {
    const s = load();
    s.access.always = [...new Set([...s.access.always, ...request.rules])];
    save();
  }
  return finish(run, await execute(run), choice === "always" ? "toujours" : "une fois", request.agent?.name, worker);
}

async function finish(run: Run, result: Result, decision: MacEntry["decision"], agent?: string, worker?: Worker): Promise<void> {
  const s = load();
  s.journal = [
    { at: Date.now(), command: run.command, ...(run.cwd ? { cwd: run.cwd } : {}), decision: result.status === "error" ? "erreur" : decision, ...(result.status === "done" ? { exitCode: result.exitCode } : {}), ...(agent ? { agent } : {}) },
    ...s.journal,
  ].slice(0, JOURNAL_MAX);
  save();
  publish();
  try {
    // Pour le journal du service (ticket 7) : ce que le Mac a décidé, et pour quel agent ; le programme, jamais la commande.
    const program = run.command.trim().split(/\s+/)[0] ?? "";
    const journal = { decision: result.status === "error" ? "erreur" : decision, ...(agent ? { agentName: agent } : {}), ...(worker?.agentId ? { agentId: worker.agentId } : {}), ...(worker ? { conversationId: worker.conversationId } : {}), program };
    await callService("/mac/result", { id: run.id, device: deviceId(), ...result, ...journal });
  } catch (e) {
    // L'agent a abandonné (délai du service passé) : rien à faire de plus.
    console.error(`Terminal du Mac : ${(e as Error).message}`);
  }
}

function execute(run: Run): Promise<Result> {
  const cwd = folder(run.cwd);
  if (!cwd) return Promise.resolve({ status: "error", error: `Dossier introuvable sur le Mac : ${run.cwd}` });
  return new Promise((done) => {
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let killed = false;
    const add = (current: string, chunk: Buffer): string => {
      if (current.length >= OUTPUT_MAX) {
        truncated = true;
        return current;
      }
      const next = current + chunk.toString("utf8");
      if (next.length > OUTPUT_MAX) truncated = true;
      return next.slice(0, OUTPUT_MAX);
    };
    // Un groupe de processus à part : à la fin du délai, on arrête la commande et tout ce qu'elle a lancé.
    const child = spawn("/bin/zsh", ["-l", "-c", run.command], { cwd, env: safeEnv(), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      killed = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        /* déjà finie */
      }
    }, RUN_MS);
    child.stdout.on("data", (c: Buffer) => (stdout = add(stdout, c)));
    child.stderr.on("data", (c: Buffer) => (stderr = add(stderr, c)));
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ status: "error", error: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (killed) stderr += `${stderr ? "\n" : ""}(arrêtée au bout de ${RUN_MS / 60_000} minutes)`;
      done({ status: "done", exitCode: killed ? null : code, stdout, stderr, truncated });
    });
  });
}

/** Ce qu'un motif de la commande (`~/Library/Messag?s/*`) désigne sur ce Mac, depuis le dossier de la commande. */
function expander(cwd: string | undefined): (word: string) => string[] {
  const home = homedir();
  const from = folder(cwd) ?? home;
  return (word) => {
    const path = word === "~" ? home : word.startsWith("~/") ? join(home, word.slice(2)) : word;
    return globSync(path, { cwd: from }).map((found) => (isAbsolute(found) ? found : join(from, found)));
  };
}

/** Le dossier de la commande : le dossier personnel par défaut, `~/…` développé. Undefined s'il n'existe pas. */
function folder(cwd: string | undefined): string | undefined {
  const home = homedir();
  if (!cwd) return home;
  const path = cwd === "~" ? home : cwd.startsWith("~/") ? join(home, cwd.slice(2)) : isAbsolute(cwd) ? cwd : resolve(home, cwd);
  try {
    return statSync(path).isDirectory() ? path : undefined;
  } catch {
    return undefined;
  }
}

/** L'environnement de l'app, sans ce qui ressemble à un secret, et sans couleurs ni pager (rien d'interactif). */
function safeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|_KEY$|CREDENTIAL|^ELECTRON_|^ORION_|^HERMES_/i.test(key)) continue;
    env[key] = value;
  }
  return { ...env, TERM: "dumb", NO_COLOR: "1", PAGER: "cat", GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0" };
}

/** L'agent dont la réponse en cours utilise l'outil, et sa conversation : de quoi lire son niveau de confiance (ticket 7). */
type Worker = { agentId?: string; conversationId: string };

function workerAtWork(): Worker | undefined {
  let found: (Worker & { at: number }) | undefined;
  for (const conversation of allConversations()) {
    for (const m of conversation.messages) {
      if (m.role !== "assistant" || m.status !== "running") continue;
      if (!m.tools?.some((t) => t.status === "running" && /mac_terminal/.test(t.tool))) continue;
      if (found && found.at > m.createdAt) continue;
      found = { at: m.createdAt, ...(m.agentId ? { agentId: m.agentId } : {}), conversationId: conversation.id };
    }
  }
  return found ? { ...(found.agentId ? { agentId: found.agentId } : {}), conversationId: found.conversationId } : undefined;
}

/** L'agent dont la réponse en cours utilise l'outil, pour dire qui demande (le plus récent s'il y en a plusieurs). */
function agentAtWork(): MacRequest["agent"] {
  let found: { at: number; name: string; conversationId: string } | undefined;
  for (const conversation of allConversations()) {
    for (const m of conversation.messages) {
      if (m.role !== "assistant" || m.status !== "running") continue;
      if (!m.tools?.some((t) => t.status === "running" && /mac_terminal/.test(t.tool))) continue;
      if (found && found.at > m.createdAt) continue;
      found = { at: m.createdAt, name: (m.agentId && getAgent(m.agentId)?.name) || "Orion", conversationId: conversation.id };
    }
  }
  return found ? { name: found.name, conversationId: found.conversationId } : undefined;
}

// ---------------------------------------------------------------- Réglages et journal

function load(): Saved {
  if (saved) return saved;
  const fresh: Saved = { access: { enabled: false, level: "read", always: [] }, journal: [] };
  try {
    if (existsSync(file())) {
      const data = JSON.parse(readFileSync(file(), "utf8")) as Partial<Saved>;
      const a = data.access ?? fresh.access;
      saved = {
        access: { enabled: a.enabled === true, level: a.level === "ask" ? "ask" : "read", always: Array.isArray(a.always) ? a.always.filter((r) => typeof r === "string") : [] },
        journal: Array.isArray(data.journal) ? data.journal.slice(0, JOURNAL_MAX) : [],
      };
      return saved;
    }
  } catch {
    /* fichier abîmé : on repart des réglages prudents */
  }
  saved = fresh;
  return saved;
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(saved), { mode: 0o600 });
  renameSync(tmp, file());
}
