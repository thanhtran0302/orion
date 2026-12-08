// Construit OrionAccess.app (native/access/main.swift + native/DeviceData.swift) : le petit programme du Mac qui lit,
// pour les agents, la position, les contacts, l'agenda, les rappels et les photos que l'utilisateur a autorisés
// (main/deviceNative.ts). Il part dans les ressources de l'app (electron-builder.yml, extraResources).
//
//   node scripts/build-access.mjs              pour ce Mac seulement (développement), rien si c'est déjà à jour
//   node scripts/build-access.mjs --universal  arm64 + Intel (pnpm dist, pnpm release)
//
// Sans swiftc (Xcode ou ses outils en ligne de commande), il prévient et s'arrête sans erreur : Orion marche sans,
// les Réglages disent alors que ces données ne sont pas disponibles.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") process.exit(0);

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sources = [join(root, "native/DeviceData.swift"), join(root, "native/access/main.swift")];
const bundle = join(root, "native/build/OrionAccess.app");
const binary = join(bundle, "Contents/MacOS/OrionAccess");
const universal = process.argv.includes("--universal");
const MIN_MACOS = "12.0";

const run = (cmd, args) => execFileSync(cmd, args, { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
const archsOf = (file) => {
  try {
    return run("lipo", ["-archs", file]).trim().split(/\s+/);
  } catch {
    return [];
  }
};

const wanted = universal ? ["arm64", "x86_64"] : [process.arch === "arm64" ? "arm64" : "x86_64"];
const newest = Math.max(...sources.map((f) => statSync(f).mtimeMs), statSync(fileURLToPath(import.meta.url)).mtimeMs);
if (existsSync(binary) && statSync(binary).mtimeMs > newest && wanted.every((a) => archsOf(binary).includes(a))) process.exit(0);

try {
  run("xcrun", ["--find", "swiftc"]);
} catch {
  console.warn("OrionAccess n'est pas construit : il faut swiftc (xcode-select --install). Orion marchera sans la position, les contacts, l'agenda et les photos.");
  process.exit(0);
}

const work = mkdtempSync(join(tmpdir(), "orion-access-"));
try {
  const parts = wanted.map((arch) => {
    const out = join(work, arch);
    run("xcrun", ["swiftc", "-O", "-swift-version", "5", "-module-name", "OrionAccess", "-target", `${arch}-apple-macos${MIN_MACOS}`, "-o", out, ...sources]);
    return out;
  });
  rmSync(bundle, { recursive: true, force: true });
  mkdirSync(dirname(binary), { recursive: true });
  mkdirSync(join(bundle, "Contents/Resources"), { recursive: true });
  run("lipo", ["-create", "-output", binary, ...parts]);
  writeFileSync(join(bundle, "Contents/Info.plist"), plist());
  icon(join(bundle, "Contents/Resources/OrionAccess.icns"), work);
  // Signature ad hoc en développement : une identité stable pour macOS. electron-builder la refait (Developer ID).
  run("codesign", ["--force", "--sign", "-", bundle]);
  console.log(`OrionAccess.app construit (${wanted.join(" + ")}).`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

/** L'icône d'Orion, pour la fenêtre de macOS qui demande la position. */
function icon(target, work) {
  const set = join(work, "OrionAccess.iconset");
  mkdirSync(set);
  for (const size of [16, 32, 128, 256, 512]) {
    run("sips", ["-z", String(size), String(size), join(root, "build/icon.png"), "--out", join(set, `icon_${size}x${size}.png`)]);
    run("sips", ["-z", String(size * 2), String(size * 2), join(root, "build/icon.png"), "--out", join(set, `icon_${size}x${size}@2x.png`)]);
  }
  run("iconutil", ["-c", "icns", set, "-o", target]);
}

/** Les phrases de macOS : la position est demandée par OrionAccess lui-même ; le reste l'est au nom d'Orion. */
function plist() {
  const keys = {
    CFBundleIdentifier: "io.github.thanhtran0302.orion.access",
    CFBundleName: "Orion",
    CFBundleDisplayName: "Orion",
    CFBundleExecutable: "OrionAccess",
    CFBundleIconFile: "OrionAccess",
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: "1.0",
    CFBundleVersion: "1",
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleDevelopmentRegion: "fr",
    LSMinimumSystemVersion: MIN_MACOS,
    LSUIElement: true,
    NSLocationUsageDescription: "Tes agents connaissent ta position quand une tâche en a besoin : « près de moi », un trajet, la météo.",
    NSLocationWhenInUseUsageDescription: "Tes agents connaissent ta position quand une tâche en a besoin : « près de moi », un trajet, la météo.",
    NSContactsUsageDescription: "Tes agents retrouvent un numéro, une adresse ou un anniversaire dans tes contacts.",
    NSCalendarsUsageDescription: "Tes agents lisent ton agenda pour organiser tes journées.",
    NSCalendarsFullAccessUsageDescription: "Tes agents lisent ton agenda pour organiser tes journées.",
    NSRemindersUsageDescription: "Tes agents voient ce qu'il te reste à faire dans Rappels.",
    NSRemindersFullAccessUsageDescription: "Tes agents voient ce qu'il te reste à faire dans Rappels.",
    NSPhotoLibraryUsageDescription: "Tes agents retrouvent une photo pour toi : un ticket, un document, un souvenir.",
  };
  const value = (v) => (v === true ? "<true/>" : `<string>${String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>`);
  const body = Object.entries(keys)
    .map(([k, v]) => `\t<key>${k}</key>\n\t${value(v)}`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${body}\n</dict>\n</plist>\n`;
}
