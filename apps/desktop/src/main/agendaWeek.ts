/**
 * La vraie semaine de Google Agenda dans la vue Agenda (ticket 30) : lue par le service du serveur (fonction
 * « agenda-week », apps/sync/src/agendaView.ts), avec la clé de cet appareil, gardée 2 minutes ici. Rien n'est écrit sur
 * l'appareil.
 */
import { agendaWeekOf, type AgendaWeekResult } from "../shared/agendaWeek";
import { fetchService, serviceHas } from "./sync";

const KEEP_MS = 2 * 60_000;
const kept = new Map<string, { result: AgendaWeekResult & { ok: true }; at: number }>();

/** Le serveur lit Google Agenda pour la vue (Orion Sync 0.47.0). */
export function agendaWeekAvailable(): boolean {
  return serviceHas("agenda-week");
}

/** Les rendez-vous déjà pris du jour `from` au jour `to` (compris), à l'heure de l'utilisateur. */
export async function readAgendaWeek(from: string, to: string): Promise<AgendaWeekResult> {
  if (!agendaWeekAvailable()) return { ok: false, error: "Your server needs to be updated for this." };
  const key = `${from}|${to}`;
  const known = kept.get(key);
  if (known && Date.now() - known.at < KEEP_MS) return known.result;
  let res: Response;
  try {
    res = await fetchService(`/agenda/week?${new URLSearchParams({ from, to })}`, { signal: AbortSignal.timeout(60_000) });
  } catch {
    return { ok: false, error: "Your server isn't responding. Check your internet connection." };
  }
  const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!res.ok || !data) return { ok: false, error: data?.error?.message ?? "Your calendar can't be read right now." };
  const result = { ok: true as const, value: agendaWeekOf(data) };
  for (const [k, v] of kept) if (Date.now() - v.at > KEEP_MS) kept.delete(k);
  kept.set(key, { result, at: Date.now() });
  return result;
}
