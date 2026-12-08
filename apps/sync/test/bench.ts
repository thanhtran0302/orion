/**
 * Le banc des tests : une base neuve dans le Postgres de TEST_DATABASE_URL (`pnpm test` en démarre un dans Docker),
 * un faux Hermes (`fake-hermes.ts`), et le service lancé comme sur le serveur (`node src/server.ts`), qu'on peut
 * arrêter et relancer. Plus quelques aides pour jouer le rôle d'une app.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { startFakeHermes, type FakeHermes } from "./fake-hermes.ts";

export const KEY = "cle-de-test";
export const PROFILE_KEY = "cle-du-profil-lea";

const APP = fileURLToPath(new URL("..", import.meta.url));

export type Reply<T> = { status: number; data: T };
/** Une réponse complète : avec ses en-têtes. */
export type Answer<T> = Reply<T> & { headers: Headers };

export type Bench = {
  /** http://127.0.0.1:<port>/orion/v1 */
  url: string;
  /** http://127.0.0.1:<port> : ce que le service relaie vers Hermes (/v1/…, /p/<profil>/…). */
  root: string;
  /** La clé que `call` envoie par défaut (celle de Hermes, ou une clé d'appareil). */
  key: string;
  /** La base de ce banc, pour les scripts (scripts/*.ts). */
  database: string;
  hermes: FakeHermes;
  call: <T = any>(path: string, body?: unknown, key?: string | null) => Promise<Reply<T>>;
  /** N'importe quelle requête, depuis la racine du service (`/v1/runs`, `/orion/v1/devices`…). */
  request: <T = any>(method: string, path: string, body?: unknown, key?: string | null) => Promise<Answer<T>>;
  /** Envoie un signal au service et attend qu'il s'arrête. Renvoie son code de sortie. */
  stop: (signal?: NodeJS.Signals) => Promise<number | null>;
  /** Envoie un signal sans attendre. */
  signal: (signal: NodeJS.Signals) => void;
  exited: () => Promise<number | null>;
  start: (env?: Record<string, string>) => Promise<void>;
  logs: () => string;
  close: () => Promise<void>;
};

export async function bench(env: Record<string, string> = {}): Promise<Bench> {
  const admin = process.env.TEST_DATABASE_URL;
  if (!admin) throw new Error("TEST_DATABASE_URL manque : lance les tests avec « pnpm test ».");
  const name = `orion_test_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const root = postgres(admin, { max: 1, onnotice: () => {} });
  await root.unsafe(`create database ${name}`);
  const database = new URL(admin);
  database.pathname = `/${name}`;

  const hermes = await startFakeHermes({ main: KEY, profiles: { lea: PROFILE_KEY } });
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const url = `${origin}/orion/v1`;
  let child: ChildProcess | null = null;
  let exit: Promise<number | null> = Promise.resolve(null);
  let output = "";

  const b: Bench = {
    url,
    root: origin,
    key: KEY,
    database: database.toString(),
    hermes,
    async call(path, body, key = b.key) {
      const res = await fetch(url + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, data: text ? JSON.parse(text) : null };
    },
    async request(method, path, body, key = b.key) {
      const res = await fetch(origin + path, {
        method,
        headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      let data: any = text;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        /* pas du JSON : le texte tel quel */
      }
      return { status: res.status, data, headers: res.headers };
    },
    async start(extra = {}) {
      child = spawn(process.execPath, ["src/server.ts"], {
        cwd: APP,
        env: {
          ...process.env,
          PORT: String(port),
          HOST: "127.0.0.1",
          DATABASE_URL: database.toString(),
          HERMES_URL: hermes.url,
          HERMES_SERVE_URL: "",
          HERMES_SERVE_TOKEN: "",
          // Comme un service d'avant les comptes : sans la clé de Hermes, la clé de Hermes acceptée de l'extérieur.
          HERMES_API_KEY: "",
          ACCEPT_HERMES_KEY: "",
          ACCOUNT_ISSUER: "",
          ACCOUNT_SERVER_ID: "",
          ACCOUNT_OWNER: "",
          ACCOUNT_SERVER_KEY: "",
          ...env,
          ...extra,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout!.on("data", (d) => (output += d));
      child.stderr!.on("data", (d) => (output += d));
      const running = child;
      exit = new Promise((resolve) => running.on("exit", (code) => resolve(code)));
      await until(async () => (await fetch(`${url}/health`).catch(() => null))?.ok === true, 15_000, () => output);
    },
    async stop(signal = "SIGTERM") {
      if (!child || child.exitCode !== null) return child?.exitCode ?? null;
      child.kill(signal);
      return exit;
    },
    signal(signal) {
      child?.kill(signal);
    },
    exited: () => exit,
    logs: () => output,
    async close() {
      if (child && child.exitCode === null) {
        child.kill("SIGKILL");
        await exit;
      }
      await hermes.close();
      await root.unsafe(`drop database if exists ${name} with (force)`);
      await root.end();
    },
  };
  await b.start();
  return b;
}

/** Attend que `test` soit vrai (toutes les 100 ms), au plus `ms`. `explain` : ce qu'on montre en cas d'échec. */
export async function until(test: () => Promise<boolean> | boolean, ms = 10_000, explain?: () => unknown): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await test()) return;
    if (Date.now() > deadline) {
      const detail = explain?.();
      throw new Error(`Délai dépassé${detail === undefined ? "" : ` :\n${typeof detail === "string" ? detail : JSON.stringify(detail, null, 2)}`}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

// ---------------------------------------------------------------- Le rôle d'une app

export type Stored = { kind: string; id: string; parent: string | null; data: any; at: number; rev: number; device: string };

/** Tout ce que la base garde, page par page, comme le fait une app (`apps/desktop/src/main/sync.ts`). */
export async function everything(b: Bench): Promise<Stored[]> {
  const all: Stored[] = [];
  let since = 0;
  for (;;) {
    const { status, data } = await b.call<{ changes: Stored[]; more: boolean }>(`/changes?since=${since}`);
    if (status !== 200) throw new Error(`/changes a répondu ${status} : ${JSON.stringify(data)}`);
    all.push(...data.changes);
    if (!data.more || data.changes.length === 0) return all;
    since = data.changes[data.changes.length - 1].rev;
  }
}

/** Les messages d'une conversation, dans l'ordre où les apps les affichent. */
export async function messages(b: Bench, conversationId: string): Promise<any[]> {
  const latest = new Map<string, Stored>();
  for (const c of await everything(b)) latest.set(`${c.kind}:${c.id}`, c);
  return [...latest.values()]
    .filter((c) => c.kind === "message" && c.parent === conversationId && c.data)
    .map((c) => ({ ...c.data, id: c.id, device: c.device }))
    .sort((x, y) => x.createdAt - y.createdAt);
}

/** Attend que les messages de la conversation vérifient `test`, et les renvoie. */
export async function waitMessages(b: Bench, conversationId: string, test: (list: any[]) => boolean, ms = 15_000): Promise<any[]> {
  let list: any[] = [];
  await until(
    async () => test((list = await messages(b, conversationId))),
    ms,
    () => list,
  );
  return list;
}

/** Les membres d'un groupe de test : Orion (maître), Léa (profil dédié) et Marc. */
export const MEMBERS = [
  { id: "orion", name: "Orion", role: "", master: true, instructions: "Tu es Orion." },
  { id: "lea", name: "Léa", role: "Budget", profile: "lea", key: PROFILE_KEY, instructions: "Tu es Léa." },
  { id: "marc", name: "Marc", role: "Voyages", instructions: "Tu es Marc." },
];

export function group(extra: Record<string, unknown> = {}) {
  const id = randomUUID();
  const now = Date.now();
  return { id, kind: "group", title: "Week-end", agentIds: MEMBERS.map((m) => m.id), sessionId: `orion-g-${id.slice(0, 8)}`, mode: "round", maxTurns: 6, createdAt: now, updatedAt: now, ...extra };
}

export function userMessage(text: string, extra: Record<string, unknown> = {}) {
  return { id: randomUUID(), role: "user", text, createdAt: Date.now(), ...extra };
}

/** Confie un message de groupe au service, comme `apps/desktop/src/main/groups.ts`. */
export function turn(b: Bench, conversation: ReturnType<typeof group>, user: ReturnType<typeof userMessage>, addressed: string[] = []) {
  return b.call("/groups/turn", { conversation, user, members: MEMBERS, addressed, payload: { images: [], documents: [] } });
}

/** Les réponses d'agents terminées. */
export const replies = (list: any[]) => list.filter((m) => m.role === "assistant" && m.status !== "running");
