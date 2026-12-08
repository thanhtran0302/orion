import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import type { WeeklyUsage } from "@shared/types";
import { useAgents } from "../lib/agents";
import { AgentAvatar } from "./AgentAvatar";
import { ipcError, Modal } from "./Modal";

/**
 * Utilisation : la part de la limite de la semaine que tes agents ont consommée, en pourcentage, comme les assistants
 * qui comptent l'usage par semaine. Rien de technique : ni modèle, ni prix, ni tokens, ni montant. La limite se règle
 * dans Réglages, Avancé. Elle peut être dépassée : les agents continuent de travailler.
 */
export function UsageDialog({ onClose }: { onClose: () => void }) {
  const [usage, setUsage] = useState<WeeklyUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void window.orion.usage.week().then(setUsage, (e) => setError(ipcError(e)));
  }, []);

  return (
    <Modal title="Utilisation" subtitle="Ce que tes agents ont utilisé cette semaine, sur tous tes appareils." onClose={onClose} width="max-w-[560px]">
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
      {!usage && !error && (
        <p className="mt-4 flex items-center gap-2 text-[13px] text-muted">
          <Loader2 size={14} className="animate-spin" /> Calcul de ton utilisation…
        </p>
      )}
      {usage && <WeekView usage={usage} />}
    </Modal>
  );
}

/** La couleur de la jauge : violet, orange à partir de 80 %, rouge à 100 %. */
function tone(percent: number): string {
  return percent >= 100 ? "bg-danger" : percent >= 80 ? "bg-warm" : "bg-accent";
}

const shown = (percent: number) => `${percent < 10 && percent > 0 ? percent.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) : Math.round(percent)} %`;

function Gauge({ percent, height = "h-2.5" }: { percent: number; height?: string }) {
  return (
    <div className={`${height} w-full overflow-hidden rounded-full bg-field`}>
      <div className={`h-full rounded-full ${tone(percent)}`} style={{ width: `${Math.min(100, percent)}%` }} />
    </div>
  );
}

/** « lundi à 00:00 (dans 2 jours) ». */
function resetLabel(at: number): string {
  const days = Math.max(0, Math.ceil((at - Date.now()) / 86_400_000));
  const day = new Date(at).toLocaleDateString("fr-FR", { weekday: "long" });
  return `${day} à 00:00${days > 1 ? ` (dans ${days} jours)` : days === 1 ? " (demain)" : ""}`;
}

function WeekView({ usage }: { usage: WeeklyUsage }) {
  const agents = useAgents();
  const today = new Date().setHours(0, 0, 0, 0);
  const dayMax = Math.max(...usage.days.map((d) => d.percent), 0);

  return (
    <div className="mt-2 space-y-6 pb-2">
      <section>
        <div className="flex items-baseline justify-between gap-3">
          <p className="display text-[34px] leading-none font-semibold tabular-nums">{shown(usage.percent)}</p>
          <p className="text-right text-[12px] text-muted">de ta limite de la semaine</p>
        </div>
        <div className="mt-3">
          <Gauge percent={usage.percent} height="h-3" />
        </div>
        <p className={`mt-2 text-[12px] ${usage.percent >= 100 ? "text-danger" : "text-muted"}`}>
          {usage.percent >= 100 ? "Limite atteinte : tes agents continuent de travailler. " : ""}
          Remise à zéro {resetLabel(usage.resetsAt)}.
        </p>
      </section>

      <section>
        <h3 className="mb-2 section-label">Par agent</h3>
        {usage.byAgent.length === 0 ? (
          <p className="text-[13px] text-muted">Tes agents n'ont encore rien fait cette semaine.</p>
        ) : (
          <ul className="space-y-2.5">
            {usage.byAgent.map((a) => (
              <li key={a.agentId ?? a.name} className="flex items-center gap-3">
                <AgentAvatar agent={agents.find((x) => x.id === a.agentId) ?? agents.find((x) => x.master)} size={26} />
                <span className="w-24 shrink-0 truncate text-[13px] font-medium">{a.name}</span>
                <Gauge percent={a.percent} height="h-2" />
                <span className="w-12 shrink-0 text-right text-[12px] text-muted tabular-nums">{shown(a.percent)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="mb-2 section-label">Jour par jour</h3>
        <div className="flex h-24 items-end gap-2 border-b border-border" role="img" aria-label="Utilisation de chaque jour de la semaine">
          {usage.days.map((d) => (
            <div key={d.day} className="flex h-full flex-1 flex-col items-center justify-end gap-1" title={`${dayName(d.day)} : ${shown(d.percent)}`}>
              {d.percent > 0 && <span className="text-[11px] text-faint tabular-nums">{shown(d.percent)}</span>}
              <div className={`w-full max-w-8 rounded-t-[5px] ${d.day === today ? "bg-accent" : "bg-[color-mix(in_srgb,var(--accent)_45%,transparent)]"}`} style={{ height: dayMax > 0 && d.percent > 0 ? `${Math.max(4, (d.percent / dayMax) * 70)}%` : 0 }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-2 text-center text-[11px] text-faint">
          {usage.days.map((d) => (
            <span key={d.day} className={`flex-1 ${d.day === today ? "font-semibold text-text" : ""}`}>
              {dayName(d.day).slice(0, 3)}
            </span>
          ))}
        </div>
      </section>

      <section>
        <h3 className="mb-2 section-label">Semaines précédentes</h3>
        <ul className="space-y-2">
          {usage.weeks.map((w) => (
            <li key={w.start} className="flex items-center gap-3">
              <span className="w-32 shrink-0 text-[13px] text-muted">Semaine du {new Date(w.start).toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}</span>
              <Gauge percent={w.percent} height="h-2" />
              <span className="w-12 shrink-0 text-right text-[12px] text-muted tabular-nums">{shown(w.percent)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function dayName(day: number): string {
  return new Date(day).toLocaleDateString("fr-FR", { weekday: "long" });
}
