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
const AGENTS = "Your agents read the files in the folders you share with them.";
const KEYS = {
  CFBundleName: NAME,
  CFBundleDisplayName: NAME,
  NSAppleEventsUsageDescription: "Orion opens your browser's setting for your agents, reads your notes and sends your messages when you let them.",
  NSContactsUsageDescription: "Your agents find a number, an address or a birthday in your contacts.",
  NSCalendarsUsageDescription: "Your agents read your calendar to organize your days.",
  NSCalendarsFullAccessUsageDescription: "Your agents read your calendar to organize your days.",
  NSRemindersUsageDescription: "Your agents see what you still have to do in Reminders.",
  NSRemindersFullAccessUsageDescription: "Your agents see what you still have to do in Reminders.",
  NSPhotoLibraryUsageDescription: "Your agents find a photo for you: a receipt, a document, a memory.",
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
console.log(`Electron.app is now called “${NAME}” in the Dock, with Orion's permission sentences (development mode).`);
