/**
 * Les routines « Quand un message arrive » (ticket 49 ; apps/sync/src/triggers.ts), sur le Mac seulement : iOS ne laisse
 * lire les messages à aucune app (remplacé sur iOS par apps/mobile/src/main/messageTriggers.ts). Allumé quand
 * « Messages » est permis (Réglages, « Ce que tes agents peuvent lire ») et qu'une routine active écoute les messages.
 *
 * - Toutes les 20 secondes, les messages reçus depuis le dernier lu (`messagesAfter`, macMessages.ts) : jamais les
 *   siens, ni les réactions. Leurs codes sont masqués avant tout.
 * - **La correspondance se fait ici** : l'expéditeur (son numéro ou son adresse iMessage, quelle que soit l'écriture) et
 *   les mots, sans accents ni majuscules. Seuls les messages qui correspondent partent au service
 *   (`POST /orion/v1/triggers/message`), coupés à 1 000 caractères. Les autres ne quittent jamais le Mac.
 * - Le curseur (le dernier message lu) reste sur le Mac (userData/message-triggers.json). Au démarrage, ce qui est
 *   arrivé pendant que le Mac dormait est rattrapé jusqu'à 12 heures (`MESSAGES_CATCH_UP_MS`), en un seul passage (le
 *   service regroupe) ; plus vieux, non, et la fiche le dit (« Ton Mac n'écoute plus depuis… »). Jamais un message
 *   arrivé avant la création de la routine (localDates.ts), et rien avant la première synchro du lancement.
 * - Deux Mac qui écoutent envoient le même message : le service n'en garde qu'un (son identifiant, `guid`).
 */
import { app } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { messageMatches } from "../shared/triggers";
import type { Routine } from "../shared/types";
import { kindReady } from "./deviceAccess";
import { messageWindowStart } from "./localDates";
import * as mm from "./macMessages";
import { fetchService, firstSyncDone, serviceHas } from "./sync";

const POLL_MS = 20_000;
export const MESSAGES_CATCH_UP_MS = 12 * 3600_000;
/** « Essayer » : le dernier message qui correspond, ces 7 derniers jours. */
const TRY_BACK_MS = 7 * 86_400_000;
const TEXT_MAX = 1000;

const file = () => join(app.getPath("userData"), "message-triggers.json");
let list: () => Routine[] = () => [];
let timer: ReturnType<typeof setInterval> | undefined;
let checking = false;
/** La première synchro depuis le lancement est faite (ou impossible) : la liste des routines est celle du serveur. */
let synced = false;

type Saved = { rowid?: number };

function load(): Saved {
  try {
    return JSON.parse(readFileSync(file(), "utf8")) as Saved;
  } catch {
    return {};
  }
}

function save(saved: Saved): void {
  const tmp = `${file()}.tmp`;
  writeFileSync(tmp, JSON.stringify(saved), { mode: 0o600 });
  renameSync(tmp, file());
}

/** Les routines actives qui écoutent les messages. */
function listening(): Routine[] {
  return list().filter((r) => r.trigger?.kind === "message" && r.state === "scheduled" && r.trigger.message);
}

/** Le message correspond-il à la routine ? L'expéditeur parmi les siens, et tous les mots (shared/triggers.ts). */
export function matches(routine: Routine, message: { sender: string; text: string }): boolean {
  return messageMatches(routine.trigger?.message, message, mm.handleKey);
}

/** Les routines suivent la liste des fiches (routines.ts) ; on regarde les messages toutes les 20 secondes. */
export function startMessageTriggers(routines: () => Routine[]): void {
  list = routines;
  clearInterval(timer);
  // Au lancement, les routines gardées sur le Mac peuvent ignorer celle créée sur l'iPhone pendant que l'app était
  // fermée : le curseur passerait alors ses messages sans les lui envoyer. On attend la première synchro.
  void firstSyncDone().then(() => (synced = true));
  timer = setInterval(() => void check(), POLL_MS);
  setTimeout(() => void check(), 5000);
}

/** Un tour : les nouveaux messages, ceux qui correspondent partent au service, puis le curseur avance. */
export async function check(now = Date.now()): Promise<void> {
  if (!synced || checking || !serviceHas("triggers-message") || !kindReady("messages") || !mm.canRead(mm.messagesDb())) return;
  checking = true;
  try {
    const db = mm.open(mm.messagesDb());
    try {
      const saved = load();
      const routines = listening();
      // Un curseur neuf, ou personne qui écoute : on part du dernier message, sans rien envoyer.
      if (saved.rowid === undefined || routines.length === 0) {
        save({ rowid: mm.lastRowid(db) });
        return;
      }
      let last = saved.rowid;
      for (const message of mm.messagesAfter(db, saved.rowid)) {
        // Rattrapé jusqu'à 12 heures, mais jamais pour une routine qui n'existait pas encore quand il est arrivé.
        const concerned = routines.filter((r) => message.at >= messageWindowStart(r.createdAt, now, MESSAGES_CATCH_UP_MS) && matches(r, message));
        for (const routine of concerned) await send(routine, message);
        last = message.rowid;
      }
      if (last !== saved.rowid) save({ rowid: last });
    } finally {
      db.close();
    }
  } catch (e) {
    // Le service injoignable : le curseur n'a pas avancé, ces messages repartiront au tour suivant.
    console.error("Routines des messages :", (e as Error).message);
  } finally {
    checking = false;
  }
}

/**
 * Envoie un message qui correspond. Le service injoignable (ou en panne) : une erreur, le curseur n'avance pas. Le
 * service qui refuse (la routine n'écoute plus, en pause) : rien à refaire, on passe au suivant (sauf pour « Essayer »).
 */
async function send(routine: Routine, message: { guid: string; at: number; sender: string; text: string }, attempt = false): Promise<void> {
  const name = routine.trigger?.message?.from?.name;
  const res = await fetchService("/triggers/message", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      key: routine.key,
      guid: message.guid,
      from: { ...(name ? { name } : {}), ...(message.sender ? { handle: message.sender } : {}) },
      text: message.text.slice(0, TEXT_MAX),
      at: message.at,
      ...(attempt ? { try: true } : {}),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.ok) return;
  const error = ((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? `Le service a répondu ${res.status}.`;
  if (res.status >= 500 || attempt) throw new Error(error);
  console.error(`Routine ${routine.name} : ${error}`);
}

/** « Essayer » : la routine part tout de suite avec le dernier message qui correspond (7 jours). */
export async function tryMessageRoutine(routine: Routine, now = Date.now()): Promise<void> {
  if (!kindReady("messages") || !mm.canRead(mm.messagesDb())) throw new Error("Allume « Messages » dans Réglages, « Ce que tes agents peuvent lire », sur ton Mac.");
  const db = mm.open(mm.messagesDb());
  let found: mm.Incoming | undefined;
  try {
    // Les derniers messages reçus, du plus récent au plus ancien, jusqu'à 7 jours.
    const recent = mm.messagesAfter(db, Math.max(0, mm.lastRowid(db) - 5000), 5000).filter((m) => m.at >= now - TRY_BACK_MS);
    found = recent.reverse().find((m) => matches(routine, m));
  } finally {
    db.close();
  }
  if (!found) throw new Error("Aucun message qui corresponde ces 7 derniers jours : rien à essayer.");
  await send(routine, found, true);
}
