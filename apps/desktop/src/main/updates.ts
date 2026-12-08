/**
 * Mises à jour automatiques (electron-updater). L'app lit `latest-mac.yml` dans la dernière release publiée,
 * télécharge le `.zip` en arrière-plan, puis l'installe au prochain redémarrage.
 *
 * Seulement dans l'app empaquetée : en développement, rien ne se passe. Sur macOS, la mise à jour exige une app
 * signée (voir docs/empaquetage.md) ; sans signature, l'état passe à « error » et l'app continue normalement.
 */
import { app } from "electron";
import electronUpdater from "electron-updater";
import type { UpdateStatus } from "../shared/types";

const { autoUpdater } = electronUpdater;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

let status: UpdateStatus = { state: app.isPackaged ? "idle" : "unsupported" };
let notify: (status: UpdateStatus) => void = () => {};

function set(next: UpdateStatus): void {
  status = next;
  notify(status);
}

export function updateStatus(): UpdateStatus {
  return status;
}

/** Lance la vérification au démarrage, puis toutes les 6 heures. `onChange` reçoit chaque nouvel état. */
export function startUpdates(onChange: (status: UpdateStatus) => void): void {
  notify = onChange;
  if (!app.isPackaged) return;
  // Une app téléchargée lancée sans avoir été glissée dans Applications par le Finder : macOS la fait tourner depuis
  // une copie isolée, en lecture seule (App Translocation). La mise à jour ne pourrait pas la remplacer.
  if (process.platform === "darwin" && app.getAppPath().includes("/AppTranslocation/")) {
    set({ state: "error", error: "macOS fait tourner Orion depuis une copie isolée : glisse-le dans Applications depuis le Finder, puis rouvre-le, pour qu'il puisse se mettre à jour." });
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("checking-for-update", () => set({ state: "checking" }));
  autoUpdater.on("update-not-available", () => set({ state: "idle", checkedAt: Date.now() }));
  autoUpdater.on("update-available", (info) => set({ state: "downloading", version: info.version, percent: 0 }));
  autoUpdater.on("download-progress", (p) => {
    if (status.state === "downloading") set({ ...status, percent: Math.round(p.percent) });
  });
  autoUpdater.on("update-downloaded", (info) => set({ state: "ready", version: info.version }));
  autoUpdater.on("error", (e) => set({ state: "error", error: e?.message ?? String(e) }));
  void checkForUpdates();
  setInterval(() => void checkForUpdates(), CHECK_EVERY_MS);
}

export async function checkForUpdates(): Promise<UpdateStatus> {
  if (!app.isPackaged) return status;
  if (status.state === "downloading" || status.state === "ready") return status;
  try {
    await autoUpdater.checkForUpdates();
  } catch (e) {
    set({ state: "error", error: (e as Error)?.message ?? String(e) });
  }
  return status;
}

/** Redémarre Orion sur la nouvelle version, déjà téléchargée. */
export function installUpdate(): void {
  if (status.state === "ready") autoUpdater.quitAndInstall();
}
