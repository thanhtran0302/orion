/**
 * Le brief du matin (ticket 10) : ses fiches arrivent du service du serveur par la synchro (`brief`, une par jour, sync.ts),
 * qui seul les écrit (apps/sync/src/brief.ts) ; « Mettre à jour », « Ignorer », « Jeter » (un brouillon de réponse),
 * « Le suivre » et « Non merci » (les promesses des agents restées sans attente) passent par lui. Gardées sur l'appareil
 * (brief.json) pour s'afficher hors ligne. Les réglages, eux, sont dans les préférences (fiche « me »). Un rappel de
 * rendez-vous qui apparaît dans la fiche prévient aussi sur cet appareil (`onMeetingReminder`, notify.ts).
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Brief, BriefMeeting } from "../shared/types";
import { newlyReminded } from "./meetingText";
import { getPreferences } from "./preferences";
import { fetchService, serviceHas } from "./sync";

const file = () => join(app.getPath("userData"), "brief.json");
let store: Record<string, Brief> | null = null;
const listeners = new Set<(brief: Brief | null) => void>();
const reminders = new Set<(meeting: BriefMeeting) => void>();

function load(): Record<string, Brief> {
  if (!store) {
    try {
      store = JSON.parse(readFileSync(file(), "utf8")) as Record<string, Brief>;
    } catch {
      store = {}; // premier lancement
    }
  }
  return store;
}

function save(): void {
  const tmp = file() + ".tmp";
  writeFileSync(tmp, JSON.stringify(load()), { mode: 0o600 });
  renameSync(tmp, file());
  const today = todayBrief();
  for (const listener of listeners) listener(today);
}

export function briefAvailable(): boolean {
  return serviceHas("brief");
}

/** L'interface suit la fiche du jour (`orion:brief`). */
export function onBrief(listener: (brief: Brief | null) => void): void {
  listeners.add(listener);
}

/** Aujourd'hui, dans le fuseau de l'utilisateur (celui de ses routines). */
function today(): string {
  const zone = getPreferences().timeZone;
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.now());
}

/** La fiche du jour, ou null : pas encore de brief aujourd'hui, ou un serveur qui n'en fait pas. */
export function todayBrief(): Brief | null {
  if (!briefAvailable()) return null;
  return load()[today()] ?? null;
}

/** Un rendez-vous dans 10 minutes : le service vient d'en envoyer le rappel (meetingText.ts), l'app prévient aussi. */
export function onMeetingReminder(listener: (meeting: BriefMeeting) => void): void {
  reminders.add(listener);
}

export function putBrief(brief: Brief): boolean {
  const all = load();
  const before = all[brief.day];
  if (JSON.stringify(before) === JSON.stringify(brief)) return false;
  all[brief.day] = brief;
  // Une semaine de fiches au plus, comme le service.
  for (const day of Object.keys(all).sort().slice(0, -7)) delete all[day];
  save();
  for (const meeting of newlyReminded(before, brief)) for (const listener of reminders) listener(meeting);
  return true;
}

export function dropBrief(day: string): boolean {
  const all = load();
  if (!all[day]) return false;
  delete all[day];
  save();
  return true;
}

export function clearBriefs(): void {
  store = {};
  save();
}

/** Une action au service : la fiche qu'il renvoie, affichée tout de suite, sans attendre la synchro. */
async function call(path: string, body: unknown): Promise<Brief | null> {
  if (!briefAvailable()) throw new Error("Ton serveur doit être mis à jour pour le brief du matin.");
  let res: Response;
  try {
    res = await fetchService(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
  } catch {
    throw new Error("Ton serveur est injoignable. Vérifie ta connexion à Internet.");
  }
  // Un relais (Cloudflare au-delà de 100 s, le service qui redémarre) peut répondre en HTML : pas de JSON, et alors le
  // message d'ici plutôt que « Unexpected token '<' ».
  const data = (await res.json().catch(() => ({}))) as { brief?: Brief; error?: { message?: string } };
  if (!res.ok) throw new Error(data.error?.message ?? "Le brief n'a pas pu se mettre à jour. Réessaie dans un instant.");
  if (data.brief) putBrief(data.brief);
  return data.brief ?? null;
}

export function refreshBrief(): Promise<Brief | null> {
  return call("/brief/refresh", {});
}

export function dismissBriefMail(item: string): Promise<Brief | null> {
  return call("/brief/dismiss", { item });
}

/** Le service prépare les brouillons de réponse (ticket #10, apps/sync/src/drafts.ts). */
export function draftsAvailable(): boolean {
  return serviceHas("brief-drafts");
}

/** « Jeter » le brouillon d'un mail : il s'efface, et ce mail n'en aura plus. */
export function discardBriefDraft(item: string): Promise<Brief | null> {
  if (!draftsAvailable()) throw new Error("Ton serveur doit être mis à jour pour les brouillons de réponse.");
  return call("/brief/drafts/discard", { item });
}

/** Ce que le service reçoit avec « Le suivre » : de quoi relancer l'agent là où il a promis. */
export type FollowContext = {
  kind: "direct" | "group";
  title: string;
  sessionId: string;
  agent: { id?: string; name: string; instructions: string; profile?: string };
  names: { id: string; name: string }[];
};

/** « Le suivre » : la promesse devient une attente (Orion Sync 0.39.0). */
export function followPromise(id: string, context: FollowContext): Promise<Brief | null> {
  if (!serviceHas("promises")) throw new Error("Ton serveur doit être mis à jour pour suivre les promesses de tes agents.");
  return call(`/brief/promises/${encodeURIComponent(id)}/follow`, context);
}

/** « Non merci » : elle ne revient plus. */
export function declinePromise(id: string): Promise<Brief | null> {
  if (!serviceHas("promises")) throw new Error("Ton serveur doit être mis à jour pour suivre les promesses de tes agents.");
  return call(`/brief/promises/${encodeURIComponent(id)}/decline`, {});
}

/** La nuit, le service retient dans la mémoire d'Orion ce qui revient dans les conversations (ticket #11). */
export function learnsAvailable(): boolean {
  return serviceHas("night-facts");
}

/** « Retirer » un fait appris cette nuit, ou « Annuler » sa correction : la mémoire d'Orion change tout de suite. */
export function undoLearned(id: string): Promise<Brief | null> {
  if (!learnsAvailable()) throw new Error("Ton serveur doit être mis à jour pour défaire ce qu'Orion a appris cette nuit.");
  return call(`/dream/undo/${encodeURIComponent(id)}`, {});
}

/** Ce qu'Orion reçoit pour répondre à un mail du brief (briefText.ts). */
export { replyRequest, replyText } from "./briefText";
