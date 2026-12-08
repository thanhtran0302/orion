/**
 * Mises à jour, version iOS (remplace apps/desktop/src/main/updates.ts) : elles passent par TestFlight. Rien ne
 * s'installe depuis l'app ; elle sait seulement qu'une version plus récente existe, et ouvre TestFlight pour l'installer.
 *
 * `pnpm testflight` (scripts/testflight.sh) écrit le numéro du dernier build envoyé dans `ios.json`, dans le dépôt
 * public des versions (orion-releases), là où l'app Mac lit déjà les siennes. L'app le compare au sien (la date et
 * l'heure de son build) : plus récent, elle propose la mise à jour (`ready`), une fois laissé à Apple le temps de le
 * traiter.
 */
import type { UpdateStatus } from "@shared/types";
import { bootInfo, OrionNative } from "../native";

const LATEST = "https://raw.githubusercontent.com/thanhtran0302/orion-releases/main/ios.json";
/** Apple traite un build envoyé une dizaine de minutes avant qu'il apparaisse dans TestFlight. */
const PROCESSING_MS = 20 * 60_000;
const CHECK_EVERY_MS = 60 * 60_000;

type Latest = { build?: unknown; version?: unknown; uploadedAt?: unknown };

let status: UpdateStatus = { state: "idle" };
let notify: (status: UpdateStatus) => void = () => {};

function set(next: UpdateStatus): void {
  status = next;
  notify(status);
}

export function updateStatus(): UpdateStatus {
  return status;
}

/** Vérifie au démarrage, puis toutes les heures (tant que l'app est ouverte). */
export function startUpdates(onChange: (status: UpdateStatus) => void): void {
  notify = onChange;
  void checkForUpdates();
  setInterval(() => void checkForUpdates(), CHECK_EVERY_MS);
}

export async function checkForUpdates(): Promise<UpdateStatus> {
  if (status.state === "ready") return status;
  try {
    const res = await fetch(LATEST, { cache: "no-store" });
    if (!res.ok) throw new Error(`orion-releases a répondu ${res.status}.`);
    const latest = (await res.json()) as Latest;
    const build = Number(latest.build);
    const uploadedAt = Number(latest.uploadedAt);
    const mine = Number(bootInfo().build);
    const processed = Number.isFinite(uploadedAt) && Date.now() - uploadedAt > PROCESSING_MS;
    if (Number.isFinite(build) && Number.isFinite(mine) && build > mine && processed) {
      set({ state: "ready", version: typeof latest.version === "string" ? `${latest.version} (${build})` : String(build) });
    } else {
      set({ state: "idle", checkedAt: Date.now() });
    }
  } catch (e) {
    set({ state: "error", error: (e as Error)?.message ?? String(e) });
  }
  return status;
}

/** Ouvre TestFlight, où la nouvelle version attend (« Mettre à jour »). */
export function installUpdate(): void {
  if (status.state === "ready") void OrionNative.open({ url: "itms-beta://" });
}
