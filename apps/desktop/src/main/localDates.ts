/**
 * Deux calculs de dates sans Electron ni réseau, pour que les tests les importent tels quels (test/localDates.test.ts) :
 *
 * - le nom du journal exporté (trust.ts) : les jours que l'utilisateur a choisis, à l'heure de l'appareil. En UTC
 *   (`toISOString`), le premier jour reculait d'un jour à Paris, et le dernier avançait d'un jour à Montréal ;
 * - depuis quand un message peut lancer une routine « Quand un message arrive » (messageTriggers.ts).
 */

/** « 2026-10-13 » : le jour de cet instant, à l'heure de l'appareil. */
export function localDay(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Le tableur du journal : du jour de `from` au jour de `to - 1` (`to` est le minuit qui suit le dernier jour). */
export function journalFileName(from: number, to: number): string {
  return `Journal d'Orion ${localDay(from)} au ${localDay(to - 1)}.csv`;
}

/** La date de création vient de l'horloge du serveur, celle d'un message de l'horloge du Mac : une minute de marge. */
const CLOCK_MS = 60_000;

/**
 * Le plus ancien message qui peut lancer une routine « Quand un message arrive » : rattrapé jusqu'à `catchUpMs` (le Mac
 * endormi, l'app fermée), mais jamais d'avant la routine elle-même. Créée sur l'iPhone pendant ce temps, elle partait
 * pour un message reçu avant qu'elle existe. La reprise après une pause, l'app ne la connaît pas : le service la borne.
 */
export function messageWindowStart(createdAt: number | null | undefined, now: number, catchUpMs: number): number {
  return Math.max(now - catchUpMs, (createdAt ?? 0) - CLOCK_MS);
}
