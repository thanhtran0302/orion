import { useEffect, useState } from "react";
import type { Brief, BriefPrefs, Preferences } from "@shared/types";

export const BRIEF_DEFAULTS: BriefPrefs = { enabled: false, at: "08:00", focus: "" };

/** Le brief du matin (apps/sync/src/brief.ts) : le serveur le prépare-t-il, la fiche du jour, et les réglages. Pour App. */
export function useBriefState(): { available: boolean; brief: Brief | null; prefs: BriefPrefs; setPrefs: (prefs: BriefPrefs) => void } {
  const [available, setAvailable] = useState(false);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [prefs, setPrefs] = useState<BriefPrefs>(BRIEF_DEFAULTS);
  useEffect(() => {
    // Le service annonce « brief » une fois joint, et les réglages arrivent aussi par la synchro : on relit à chaque nouvelle.
    const readPrefs = () => void window.orion.preferences.get().then((p: Preferences) => setPrefs(p.brief ?? BRIEF_DEFAULTS), () => {});
    const check = () => {
      void window.orion.brief.available().then(setAvailable, () => {});
      void window.orion.brief.today().then(setBrief, () => {});
      readPrefs();
    };
    check();
    const offs = [
      window.orion.onBrief((next) => {
        setBrief(next);
        readPrefs();
      }),
      window.orion.onSync(check),
      window.orion.onSettings(check),
    ];
    // Minuit passé, la fiche du jour change.
    const timer = setInterval(check, 5 * 60_000);
    return () => {
      offs.forEach((off) => off());
      clearInterval(timer);
    };
  }, []);
  return { available, brief, prefs, setPrefs };
}

/** Une valeur de cet appareil (la page Aujourd'hui déjà ouverte ce jour-là, vue à telle heure). Sans stockage : rien. */
export function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Stockage refusé : la page s'ouvrira peut-être deux fois.
  }
}

/** Allume, coupe ou règle le brief : la fiche « me » part sur les autres appareils et au service. */
export async function setBriefPrefs(current: BriefPrefs, patch: Partial<BriefPrefs>): Promise<BriefPrefs> {
  const next = await window.orion.preferences.set({ brief: { ...current, ...patch } });
  return next.brief ?? BRIEF_DEFAULTS;
}

/** « 9 h 30 », à l'heure de l'appareil, en espaces insécables : l'heure ne se coupe jamais en fin de ligne. */
export function hourOf(at: number): string {
  const d = new Date(at);
  const h = d.getHours();
  return `${h % 12 || 12}${d.getMinutes() ? `:${String(d.getMinutes()).padStart(2, "0")}` : ""}\u00a0${h < 12 ? "AM" : "PM"}`;
}
