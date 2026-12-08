// En développement, macOS affiche dans le Dock le nom du paquet Electron.app (« Electron ») :
// app.setName() ne change que le menu. On renomme donc ce paquet « Orion » dans son Info.plist.
// On y ajoute aussi les phrases que macOS montre quand Orion demande un accès (contacts, agenda, photos, dossiers…,
// main/deviceAccess.ts) : sans elles, macOS refuse sans rien demander. Les mêmes que dans electron-builder.yml.
// Lancé après chaque `pnpm install` (postinstall) ; sans effet hors macOS ou si c'est déjà fait.
//   node scripts/dev-app-name.mjs
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

const NAME = "Orion";
const AGENTS = "Tes agents lisent les fichiers des dossiers que tu partages avec eux.";
const KEYS = {
  CFBundleName: NAME,
  CFBundleDisplayName: NAME,
  NSAppleEventsUsageDescription: "Orion ouvre le réglage de ton navigateur pour tes agents, lit tes notes et envoie tes messages quand tu le leur permets.",
  NSContactsUsageDescription: "Tes agents retrouvent un numéro, une adresse ou un anniversaire dans tes contacts.",
  NSCalendarsUsageDescription: "Tes agents lisent ton agenda pour organiser tes journées.",
  NSCalendarsFullAccessUsageDescription: "Tes agents lisent ton agenda pour organiser tes journées.",
  NSRemindersUsageDescription: "Tes agents voient ce qu'il te reste à faire dans Rappels.",
  NSRemindersFullAccessUsageDescription: "Tes agents voient ce qu'il te reste à faire dans Rappels.",
  NSPhotoLibraryUsageDescription: "Tes agents retrouvent une photo pour toi : un ticket, un document, un souvenir.",
  NSDocumentsFolderUsageDescription: AGENTS,
  NSDesktopFolderUsageDescription: AGENTS,
  NSDownloadsFolderUsageDescription: AGENTS,
};

if (process.platform !== "darwin") process.exit(0);

const binary = createRequire(import.meta.url)("electron"); // …/Electron.app/Contents/MacOS/Electron
const app = binary.replace(/\/Contents\/MacOS\/[^/]+$/, "");
const plist = join(app, "Contents", "Info.plist");

const read = (key) => {
  try {
    return execFileSync("plutil", ["-extract", key, "raw", plist], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
};

const missing = Object.entries(KEYS).filter(([key, value]) => read(key) !== value);
if (missing.length === 0) process.exit(0);

for (const [key, value] of missing) execFileSync("plutil", ["-replace", key, "-string", value, plist]);

// Le Dock garde le nom en cache : on fait relire le paquet à LaunchServices.
const lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
try {
  execFileSync(lsregister, ["-f", app]);
} catch {
  /* le nouveau nom sera pris au prochain lancement */
}
console.log(`Electron.app s'appelle maintenant « ${NAME} » dans le Dock, avec les phrases d'autorisation d'Orion (mode développement).`);
