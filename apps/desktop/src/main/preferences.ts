/**
 * Préférences de l'utilisateur (userData/preferences.json) : comment les agents l'appellent, thème, taille du texte,
 * notifications. Rien de technique ici : l'adresse du serveur et la clé restent dans `settings.ts`.
 *
 * Le thème passe par `nativeTheme.themeSource`, qui pilote aussi `prefers-color-scheme` dans l'interface : le CSS
 * n'a rien à savoir. La taille du texte est un zoom de la page.
 */
import { app, nativeTheme, type BrowserWindow } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BriefPrefs, Preferences } from "../shared/types";
import { isCostModel } from "../shared/prices";
import { cleanTalk, cleanTalkShortcut } from "../shared/talk";
import { MASTER_ID } from "../shared/types";
import { changed } from "./changes";

const DEFAULTS: Preferences = { name: "", address: "tu", theme: "system", textSize: "normal", notify: true, costModel: "server", weeklyLimit: 50 };
const ZOOM: Record<Preferences["textSize"], number> = { normal: 1, large: 1.1, larger: 1.2 };

const file = () => join(app.getPath("userData"), "preferences.json");
let current: Preferences | null = null;

export function getPreferences(): Preferences {
  if (!current) {
    try {
      current = clean({ ...DEFAULTS, ...(JSON.parse(readFileSync(file(), "utf8")) as Partial<Preferences>) });
    } catch {
      current = { ...DEFAULTS }; // premier lancement
    }
  }
  return current;
}

export function setPreferences(patch: Partial<Preferences>, window?: BrowserWindow | null): Preferences {
  current = clean({ ...getPreferences(), ...patch });
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(current, null, 2), { mode: 0o600 });
  renameSync(tmp, file());
  applyPreferences(window);
  changed();
  return current;
}

/** Thème de toute l'app, et taille du texte de la fenêtre (à rappeler après chaque chargement de la page). */
export function applyPreferences(window?: BrowserWindow | null): void {
  const prefs = getPreferences();
  nativeTheme.themeSource = prefs.theme;
  window?.webContents.setZoomFactor(ZOOM[prefs.textSize]);
}

function clean(p: Preferences): Preferences {
  return {
    name: typeof p.name === "string" ? p.name.replace(/\s+/g, " ").trim().slice(0, 40) : "",
    address: p.address === "vous" ? "vous" : "tu",
    theme: p.theme === "light" || p.theme === "dark" ? p.theme : "system",
    textSize: p.textSize === "large" || p.textSize === "larger" ? p.textSize : "normal",
    notify: p.notify !== false,
    costModel: isCostModel(p.costModel) ? p.costModel : "server",
    weeklyLimit: typeof p.weeklyLimit === "number" && Number.isFinite(p.weeklyLimit) && p.weeklyLimit > 0 ? Math.min(Math.round(p.weeklyLimit), 100_000) : 50,
    // Le fuseau de l'utilisateur : le premier appareil y met le sien, ensuite il vient de la synchro (routines).
    timeZone: validZone(p.timeZone) ?? deviceZone(),
    ...(Array.isArray(p.zoneAsked) ? { zoneAsked: p.zoneAsked.filter((z): z is string => typeof z === "string").slice(-20) } : {}),
    ...(p.brief && typeof p.brief === "object" ? { brief: cleanBrief(p.brief) } : {}),
    // « Parler à Orion » (shared/talk.ts) : sur cet appareil seulement, la synchro ne les envoie pas.
    ...(p.talk && typeof p.talk === "object" ? { talk: cleanTalk(p.talk, MASTER_ID) } : {}),
    ...(p.talkShortcut && typeof p.talkShortcut === "object" ? { talkShortcut: cleanTalkShortcut(p.talkShortcut) } : {}),
    ...(cleanImport(p.memoryImport) ?? {}),
    ...(cleanSends(p.sends) ?? {}),
    // « Apprendre de mes conversations, la nuit » (ticket #11) : absent, allumé avec le brief.
    ...(typeof p.dream === "boolean" ? { dream: p.dream } : {}),
    // « Prépare les brouillons tout seul » (ticket #10) : absent, coupé.
    ...(typeof p.briefDrafts === "boolean" ? { briefDrafts: p.briefDrafts } : {}),
    // « Remplir le cerveau avec mes mails » (ticket #25, phase 2) : absent, coupé.
    ...(typeof p.brainMail === "boolean" ? { brainMail: p.brainMail } : {}),
    // La vitesse de la voix qui lit les réponses (ticket 23) : sur cet appareil seulement, comme le thème.
    ...(p.speechRate === "slow" || p.speechRate === "fast" ? { speechRate: p.speechRate } : {}),
  };
}

/** Ce qui part sans te demander (ticket 42) : coupé tant que l'utilisateur ne l'a pas allumé. */
function cleanSends(s: Preferences["sends"]): Pick<Preferences, "sends"> | undefined {
  if (!s || typeof s !== "object") return undefined;
  return { sends: { auto: s.auto === true, ...(typeof s.offeredAt === "number" ? { offeredAt: s.offeredAt } : {}) } };
}

/** L'import de mémoire (ticket #43) : la carte d'accueil écartée, ou l'import fait. */
function cleanImport(m: Preferences["memoryImport"]): Pick<Preferences, "memoryImport"> | undefined {
  if (!m || typeof m !== "object" || (m.state !== "dismissed" && m.state !== "done")) return undefined;
  return { memoryImport: { state: m.state, at: typeof m.at === "number" ? m.at : 0, ...(typeof m.source === "string" ? { source: m.source.slice(0, 20) } : {}) } };
}

/** Le brief du matin : coupé tant que l'utilisateur n'a pas dit oui, à 8 h par défaut (apps/sync/src/brief.ts, `prefsOf`). */
function cleanBrief(b: Partial<BriefPrefs>): BriefPrefs {
  return {
    enabled: b.enabled === true,
    at: typeof b.at === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(b.at) ? b.at : "08:00",
    focus: typeof b.focus === "string" ? b.focus.slice(0, 300) : "",
  };
}

/** Le fuseau de cet appareil (« Europe/Paris »). */
export function deviceZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Paris";
}

function validZone(zone: unknown): string | undefined {
  if (typeof zone !== "string" || !zone) return undefined;
  try {
    new Intl.DateTimeFormat("fr-FR", { timeZone: zone });
    return zone;
  } catch {
    return undefined;
  }
}
