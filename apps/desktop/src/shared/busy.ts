/**
 * Quand tous les moteurs de l'agent sont saturés (ticket 21) : Hermes a déjà essayé ses moteurs de secours et attendu
 * quelques minutes (`engineBusy`, errors.ts). Le message n'est pas perdu : il repart tout seul, de plus en plus espacé
 * (2, 5, 10, 20, 30 min, puis toutes les 30 min), pendant 6 h au plus. L'état est sur la réponse (`busy`), synchronisé :
 * chaque appareil montre la ligne « Je renvoie ton message tout seul… », un seul relance.
 *
 * - Conversation directe, ou groupe mené par l'app : l'appareil qui a mené la réponse (main/busyRetry.ts), par le chemin
 *   de « Réessayer » (la même bulle, la même session).
 * - Groupe mené par le service : le service (apps/sync/src/busy.ts, mêmes règles).
 *
 * « Réessayer maintenant » relance tout de suite (une nouvelle série d'essais si ça sature encore) ; « Annuler », un
 * nouveau message dans la conversation ou Stop arrêtent l'attente.
 */
import type { BusyRetry } from "./types";

/** L'attente avant chaque nouvel essai, après le 1er échec, le 2e… ; ensuite, la dernière. */
export const BUSY_DELAYS_MS = [2, 5, 10, 20, 30].map((minutes) => minutes * 60_000);
/** Au-delà de 6 h depuis le premier échec, on arrête : la dernière ligne le dit. */
export const BUSY_GIVE_UP_MS = 6 * 3600_000;

/** Le prochain essai après `attempt` échecs, le premier à `since` ; null : trop tard, on arrête. */
export function nextTry(attempt: number, since: number, now: number, delays = BUSY_DELAYS_MS, giveUpMs = BUSY_GIVE_UP_MS): number | null {
  const at = now + (delays[Math.max(0, attempt - 1)] ?? delays[delays.length - 1]);
  return at - since > giveUpMs ? null : at;
}

/** Un échec de plus pour la saturation : le prochain essai, ou la fin. `before` : l'état avant cet essai (absent : le premier). */
export function failedAgain(before: BusyRetry | undefined, device: string, now: number, delays?: number[], giveUpMs?: number): BusyRetry {
  const attempt = (before?.attempt ?? 0) + 1;
  const since = before?.since ?? now;
  const next = nextTry(attempt, since, now, delays, giveUpMs);
  return next === null ? { since, attempt, device, end: "gaveUp" } : { since, attempt, next, device };
}

/** Le message attend son prochain essai (ni arrêté, ni en train de repartir). */
export function waitingBusy(busy: BusyRetry | undefined): busy is BusyRetry & { next: number } {
  return Boolean(busy && !busy.end && typeof busy.next === "number");
}

/** L'heure du prochain essai, à la française : « 14 h 05 », « demain à 0 h 10 ». */
export function tryLabel(at: number, now: number): string {
  const date = new Date(at);
  const time = `${date.getHours()} h ${String(date.getMinutes()).padStart(2, "0")}`;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return day(date) === day(new Date(now)) ? `à ${time}` : `demain à ${time}`;
}

/** La ligne sous la réponse, ou null quand elle n'a rien à dire de la saturation (la ligne d'erreur habituelle). */
export function busyLine(busy: BusyRetry | undefined, now: number): string | null {
  if (busy?.end === "gaveUp") return "Ton agent est resté saturé pendant des heures : ton message n'est pas reparti. Réessaie plus tard.";
  if (!waitingBusy(busy)) return null;
  const head = "Ton agent est saturé. Je renvoie ton message tout seul dès qu'il peut répondre";
  // Une heure passée : l'appareil qui relance n'était pas là (fermé, en veille). Il le fera à son retour.
  return busy.next > now ? `${head} : prochain essai ${tryLabel(busy.next, now)}.` : `${head}.`;
}
