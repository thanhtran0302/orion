/**
 * L'utilisation de la semaine, en pourcentage d'une limite : ce que montrent les assistants qui comptent l'usage par
 * semaine, sans montant, sans modèle et sans tokens. La semaine commence le lundi à 00:00, à l'heure locale.
 */
import type { WeeklyUsage } from "./types";

/** Une réponse d'agent et ce qu'elle a coûté (en dollars, jamais affiché). */
export type Spent = { agentId?: string; name: string; createdAt: number; cost: number };

const WEEKS_BEFORE = 4;

/** `time` décalé de `days` jours, à la même heure locale (les changements d'heure ne décalent rien). */
function addDays(time: number, days: number): number {
  const d = new Date(time);
  d.setDate(d.getDate() + days);
  return d.getTime();
}

/** Lundi 00:00 (heure locale) de la semaine de `time`. */
export function weekStart(time: number): number {
  const d = new Date(time);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

/** La part de `limit` (dollars par semaine) consommée cette semaine, par agent, par jour, et les semaines d'avant. */
export function weekly(spent: Spent[], limit: number, now = Date.now()): WeeklyUsage {
  const start = weekStart(now);
  const percent = (cost: number) => (limit > 0 ? Math.round((cost / limit) * 1000) / 10 : 0);
  const between = (from: number, to: number) => spent.filter((s) => s.createdAt >= from && s.createdAt < to);
  const total = (list: Spent[]) => list.reduce((sum, s) => sum + s.cost, 0);
  const resetsAt = addDays(start, 7);
  const week = between(start, resetsAt);

  const agents = new Map<string, { agentId?: string; name: string; cost: number }>();
  for (const s of week) {
    const key = s.agentId ?? "";
    const entry = agents.get(key) ?? { ...(s.agentId ? { agentId: s.agentId } : {}), name: s.name, cost: 0 };
    entry.cost += s.cost;
    agents.set(key, entry);
  }

  return {
    percent: percent(total(week)),
    startsAt: start,
    resetsAt,
    byAgent: [...agents.values()]
      .map(({ cost, ...agent }) => ({ ...agent, percent: percent(cost) }))
      .filter((a) => a.percent > 0)
      .sort((a, b) => b.percent - a.percent),
    days: Array.from({ length: 7 }, (_, i) => {
      const day = addDays(start, i);
      return { day, percent: percent(total(between(day, addDays(day, 1)))) };
    }),
    weeks: Array.from({ length: WEEKS_BEFORE }, (_, i) => {
      const from = addDays(start, -7 * (i + 1));
      return { start: from, percent: percent(total(between(from, addDays(from, 7)))) };
    }),
  };
}
