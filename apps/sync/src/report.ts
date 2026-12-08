/**
 * Le rapport de ce serveur pour l'espace client (compte.orionspace.app/compte, apps/account/src/rapport.ts) : toutes les
 * 5 minutes, avec la clé de serveur (ACCOUNT_SERVER_KEY), ce que la machine et la base disent d'elles-mêmes. La
 * mémoire, le disque, la taille de la base et des documents, des compteurs, les appareils connectés, Hermes et la
 * dernière sauvegarde : jamais le contenu d'une conversation.
 *
 * Dans Docker, le service voit la mémoire, la charge et le disque de la machine. Le nom du système vient de
 * /host/etc/os-release quand il est monté (bundle/compose.yaml), sinon de /etc/os-release.
 * La dernière sauvegarde vient du fichier qu'écrit orion-backup (BACKUP_STATUS_FILE).
 */
import { readFile, statfs } from "node:fs/promises";
import os from "node:os";
import { activeDevices, databaseSize, documentsStored, messagesPerDay, recordCounts } from "./db.ts";
import { documentsAvailable, documentsUsage } from "./documents.ts";
import { health } from "./hermes/api.ts";

const ISSUER = (process.env.ACCOUNT_ISSUER ?? "").replace(/\/+$/, "");
const SERVER_KEY = process.env.ACCOUNT_SERVER_KEY ?? "";
const INTERVAL_MS = Number(process.env.REPORT_INTERVAL_MS ?? 5 * 60_000);
/** Le premier rapport part peu après le démarrage, une fois le service bien lancé. */
const FIRST_MS = Number(process.env.REPORT_DELAY_MS ?? 30_000);
const DISK_PATH = process.env.REPORT_DISK_PATH ?? "/";
const BACKUP_STATUS_FILE = process.env.BACKUP_STATUS_FILE ?? "/var/lib/orion-backup/last.json";
const OS_RELEASE = ["/host/etc/os-release", "/etc/os-release"];
const STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);

/** Ce serveur peut envoyer son rapport : orionspace.ai et sa clé de serveur sont connus. */
export function reportsAvailable(): boolean {
  return ISSUER !== "" && /^ors_[A-Za-z0-9_-]{20,100}$/.test(SERVER_KEY);
}

async function osName(): Promise<string | null> {
  for (const path of OS_RELEASE) {
    const text = await readFile(path, "utf8").catch(() => null);
    const name = text && /^PRETTY_NAME="?([^"\n]+)"?$/m.exec(text)?.[1];
    if (name) return name;
  }
  return `${os.type()} ${os.release()}`;
}

/** /proc/meminfo, en octets : MemAvailable (pas MemFree, qui ignore le cache que le noyau rend à la demande). */
async function memory(): Promise<{ memory: { total: number; available: number }; swap: { total: number; free: number } } | null> {
  const text = await readFile("/proc/meminfo", "utf8").catch(() => null);
  if (!text) return { memory: { total: os.totalmem(), available: os.freemem() }, swap: { total: 0, free: 0 } };
  const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(text)?.[1] ?? 0) * 1024;
  return { memory: { total: kb("MemTotal"), available: kb("MemAvailable") }, swap: { total: kb("SwapTotal"), free: kb("SwapFree") } };
}

async function disk(): Promise<{ total: number; free: number } | null> {
  try {
    const s = await statfs(DISK_PATH);
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch {
    return null;
  }
}

async function hermes(): Promise<{ ok: boolean; latencyMs: number | null; version: string | null }> {
  const start = Date.now();
  try {
    const { ok, version } = await health(5000);
    return { ok, latencyMs: Date.now() - start, version };
  } catch {
    return { ok: false, latencyMs: null, version: null };
  }
}

async function backup(): Promise<{ at: number; bytes: number | null } | null> {
  const text = await readFile(BACKUP_STATUS_FILE, "utf8").catch(() => null);
  if (!text) return null;
  try {
    const status = JSON.parse(text) as { at?: unknown; bytes?: unknown };
    return typeof status.at === "number" ? { at: status.at, bytes: typeof status.bytes === "number" ? status.bytes : null } : null;
  } catch {
    return null;
  }
}

/** Le rapport, tel qu'il part. */
export async function buildReport(version: string, features: string[]) {
  const [osPretty, mem, space, database, records, activity, devices, hermesState, lastBackup, documents] = await Promise.all([
    osName(),
    memory(),
    disk(),
    databaseSize(),
    recordCounts(),
    messagesPerDay(30),
    activeDevices(),
    hermes(),
    backup(),
    documentsAvailable() ? Promise.all([documentsUsage(), documentsStored()]) : null,
  ]);
  return {
    version,
    features,
    startedAt: STARTED_AT,
    host: {
      name: os.hostname(),
      os: osPretty,
      arch: os.arch(),
      cpus: os.availableParallelism(),
      bootedAt: Date.now() - Math.round(os.uptime() * 1000),
      load: os.loadavg(),
      memory: mem?.memory ?? null,
      swap: mem?.swap ?? null,
      disk: space,
    },
    database: { bytes: database },
    documents: documents && { used: documents[0].used, quota: documents[0].quota, count: documents[1] },
    records,
    activity,
    devices: devices.map((d) => ({ name: d.name, platform: d.platform, lastSeenAt: d.lastSeenAt })),
    hermes: hermesState,
    backup: lastBackup,
  };
}

let failing = false;

async function send(version: string, features: string[]): Promise<void> {
  try {
    const res = await fetch(`${ISSUER}/api/servers/report`, {
      method: "POST",
      headers: { Authorization: `Bearer ${SERVER_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(await buildReport(version, features)),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`orionspace.ai a répondu ${res.status}`);
    if (failing) console.log("Rapport : orionspace.ai le reçoit de nouveau.");
    failing = false;
  } catch (e) {
    // Une fois par panne, pas toutes les 5 minutes.
    if (!failing) console.error(`Rapport : pas envoyé (${(e as Error).message}).`);
    failing = true;
  }
}

/** Le premier rapport peu après le démarrage, puis toutes les 5 minutes. */
export function startReports(version: string, features: string[]): void {
  if (!reportsAvailable()) return;
  setTimeout(() => void send(version, features), FIRST_MS).unref();
  setInterval(() => void send(version, features), INTERVAL_MS).unref();
}
