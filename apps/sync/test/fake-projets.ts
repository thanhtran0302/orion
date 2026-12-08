/**
 * Un faux `orion-projets` pour les tests (PROJECTS_RUNNER) : appelé `<prod|dev> <action> <mots…>`, il lit le JSON de
 * l'entrée standard et rend une réponse toute prête, comme le script du serveur.
 *
 * - Chaque appel est noté (une ligne JSON : mode, action, mots, entrée) dans `calls.jsonl` du dossier `PROJETS_STATE`.
 * - Un fichier `fail-<mode>-<action>` dans ce dossier fait échouer l'action (`{ ok: false, error: <son contenu> }`),
 *   `crash-<mode>-<action>` rend une sortie illisible, `slow-<mode>-<action>` dure le nombre de millisecondes écrit dedans.
 * - `fakeProjets()` (pour les tests) prépare le dossier, la configuration et le petit script que le service lance.
 *
 * Les données : Buy House (`buyhouse`, en ligne avec `buy-house` et une mise en ligne, copie sur `orion/titre` avec deux
 * fichiers changés) et Notes (`notes`, une copie seulement).
 */
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type Call = { mode: string; action: string; args: string[]; input: unknown };

const SINCE = Date.now() - 2 * 3600_000;

export const CONFIG = (profile: string) => ({
  profile,
  devUser: "dev",
  prodUser: "ubuntu",
  projects: [
    {
      id: "buyhouse",
      name: "Buy House",
      repo: "exemple/buyhouse",
      dev: { dir: "/home/dev/projets/buyhouse", port: 4101 },
      prod: { dir: "/home/ubuntu/Projects/buyhouse", processes: ["buy-house"], url: "https://buyhouse.example.com", deploy: ["git pull --ff-only", "pnpm install --frozen-lockfile", "pnpm build"] },
    },
    { id: "notes", name: "Notes", repo: "exemple/notes", dev: { dir: "/home/dev/projets/notes", port: 4102 } },
  ],
});

const pm2 = (name: string, project: string | null, status = "online") => ({ project, name, status, restarts: 3, since: SINCE, cpu: 1.5, memory: 123_456_789 });

function answer(mode: string, action: string, args: string[], input: Record<string, unknown> | null): unknown {
  if (mode === "prod") {
    if (action === "etat") return { ok: true, processes: [pm2("buy-house", "buyhouse")] };
    if (["demarrer", "arreter", "redemarrer"].includes(action)) return { ok: true, process: { ...pm2(args[0], "buyhouse", action === "arreter" ? "stopped" : "online"), restarts: 4 } };
    if (action === "journal") return { ok: true, out: `GET / 200\nlignes demandées : ${args[1]}`, err: "Avertissement : lent" };
    if (action === "mettre-en-ligne") {
      return { ok: true, steps: [{ command: "git pull --ff-only", code: 0, output: "Déjà à jour." }, { command: "pnpm install --frozen-lockfile", code: 0, output: "" }, { command: "pnpm build", code: 0, output: "Construit." }] };
    }
  }
  if (mode === "dev") {
    if (action === "etat") {
      return {
        ok: true,
        projects: [
          { project: "buyhouse", branch: "orion/titre", head: "abc1234 Un titre plus clair", ahead: 1, behind: 0, files: [{ path: "src/a.ts", status: "M", added: 3, removed: 1 }, { path: "src/nouveau.ts", status: "?", added: 10, removed: 0 }] },
          { project: "notes", branch: "main", head: "def5678 Début", ahead: 0, behind: 2, files: [] },
        ],
        processes: [pm2("buyhouse-dev", "buyhouse"), pm2("autre", null, "stopped")],
      };
    }
    if (action === "diff") {
      return {
        ok: true,
        files: [
          { path: "src/a.ts", status: "M", added: 3, removed: 1, binary: false, patch: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,3 @@\n-ancien\n+nouveau\n" },
          { path: "public/logo.png", status: "A", added: 0, removed: 0, binary: true, patch: "" },
        ],
        truncated: false,
      };
    }
    if (action === "annuler") return { ok: true };
    if (action === "committer") return { ok: true, commit: "fed9876", subject: String(input?.message ?? "").split("\n")[0] };
    if (action === "pousser") return { ok: true, branch: "orion/titre", output: "To github.com:exemple/buyhouse.git\n * [new branch] orion/titre -> orion/titre" };
    if (["demarrer", "arreter", "redemarrer"].includes(action)) return { ok: true, process: pm2(args[0], args[0].split("-dev")[0], action === "arreter" ? "stopped" : "online") };
    if (action === "journal") return { ok: true, out: "prêt sur 127.0.0.1:4101", err: "" };
  }
  return { ok: false, error: "Action inconnue." };
}

async function main(): Promise<void> {
  const state = process.env.PROJETS_STATE ?? "";
  const [mode, action, ...args] = process.argv.slice(2);
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  const input = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  appendFileSync(join(state, "calls.jsonl"), `${JSON.stringify({ mode, action, args, input })}\n`);
  const flag = (kind: string) => join(state, `${kind}-${mode}-${action}`);
  if (existsSync(flag("slow"))) await new Promise((r) => setTimeout(r, Number(readFileSync(flag("slow"), "utf8"))));
  if (existsSync(flag("crash"))) return void process.stdout.write("Segmentation fault\n");
  if (existsSync(flag("fail"))) return void process.stdout.write(JSON.stringify({ ok: false, error: readFileSync(flag("fail"), "utf8"), steps: [{ command: "pnpm build", code: 1, output: "Erreur de type dans src/a.ts" }] }));
  process.stdout.write(JSON.stringify(answer(mode, action, args, input)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

// ---------------------------------------------------------------- Pour les tests

export type FakeProjets = {
  dir: string;
  /** Les variables du service : la configuration et le faux script. */
  env: Record<string, string>;
  calls: () => Call[];
  /** Fait échouer (`fail`), rendre illisible (`crash`) ou ralentir (`slow`) une action ; `null` : comme avant. */
  set: (kind: "fail" | "crash" | "slow", mode: string, action: string, value: string | null) => void;
  close: () => void;
};

export function fakeProjets(profile: string): FakeProjets {
  const dir = mkdtempSync(join(tmpdir(), "orion-projets-"));
  const config = join(dir, "orion-projets.json");
  const runner = join(dir, "orion-projets");
  writeFileSync(config, JSON.stringify(CONFIG(profile)));
  writeFileSync(join(dir, "calls.jsonl"), "");
  // Le service ne passe au script que PATH et LANG : le dossier est écrit dedans.
  writeFileSync(runner, `#!/bin/sh\nPROJETS_STATE='${dir}' exec '${process.execPath}' '${fileURLToPath(import.meta.url)}' "$@"\n`, { mode: 0o755 });
  return {
    dir,
    env: { PROJECTS_CONFIG: config, PROJECTS_RUNNER: runner },
    calls: () =>
      readFileSync(join(dir, "calls.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Call),
    set: (kind, mode, action, value) => {
      const file = join(dir, `${kind}-${mode}-${action}`);
      if (value === null) rmSync(file, { force: true });
      else writeFileSync(file, value);
    },
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}
