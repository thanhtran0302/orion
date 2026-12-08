/**
 * `pnpm test` : lance les tests (`test/*.test.ts`) avec `node --test`. Sans TEST_DATABASE_URL (la CI en donne un),
 * démarre un Postgres jetable dans Docker, le temps des tests. Les tests y créent chacun leur base.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const dir = fileURLToPath(new URL(".", import.meta.url));
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".test.ts"))
  .map((f) => `${dir}${f}`);
const only = process.argv.slice(2);

let url = process.env.TEST_DATABASE_URL;
let container: string | undefined;

if (!url) {
  const password = randomBytes(12).toString("hex");
  try {
    container = execFileSync(
      "docker",
      ["run", "-d", "--rm", "-p", "127.0.0.1::5432", "-e", "POSTGRES_USER=orion", "-e", `POSTGRES_PASSWORD=${password}`, "-e", "POSTGRES_DB=orion", "postgres:17-alpine"],
      { encoding: "utf8" },
    ).trim();
  } catch {
    console.error("Les tests ont besoin de Docker (ou de TEST_DATABASE_URL vers un Postgres où créer des bases).");
    process.exit(1);
  }
  const port = execFileSync("docker", ["port", container, "5432/tcp"], { encoding: "utf8" }).trim().split("\n")[0].split(":").pop();
  url = `postgres://orion:${password}@127.0.0.1:${port}/orion`;
  await ready(url);
}

let status = 1;
try {
  const result = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...(only.length ? only : files)], {
    stdio: "inherit",
    env: { ...process.env, TEST_DATABASE_URL: url },
  });
  status = result.status ?? 1;
} finally {
  if (container) execFileSync("docker", ["stop", container], { stdio: "ignore" });
}
process.exit(status);

/** Postgres de Docker redémarre une fois après son initialisation : on attend qu'il réponde par le réseau. */
async function ready(url: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const sql = postgres(url, { max: 1, connect_timeout: 2, onnotice: () => {} });
    try {
      await sql`select 1`;
      await sql.end();
      return;
    } catch (e) {
      await sql.end({ timeout: 1 }).catch(() => {});
      if (Date.now() > deadline) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
