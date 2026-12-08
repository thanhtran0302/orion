import { useState } from "react";
import { Check, ChevronDown, Loader2, Square, Users, X } from "lucide-react";
import type { DelegatedTask, Delegation } from "@shared/types";
import { delegationTime, delegationTitle, goalTitle, isActive, taskTime, useNow } from "../lib/delegations";
import { hidePaths } from "@shared/paths";

type Props = {
  delegations: Delegation[];
  /** L'agent qui les a lancées : c'est lui qui reprend avec les résultats. */
  agentName?: string;
  onStop?: (delegationId: string) => Promise<void>;
};

/**
 * Sous la réponse d'un agent : les sous-tâches qu'il a lancées en arrière-plan, qui continuent après elle. En cours,
 * elles sont dépliées, avec le chrono et « Arrêter » en bas ; finies, un clic les replie, comme les étapes.
 */
export function Delegations({ delegations, agentName, onStop }: Props) {
  return (
    <div className="flex flex-col items-center gap-1.5">
      {delegations.map((d) => (
        <DelegationCard key={d.id} delegation={d} agentName={agentName} onStop={onStop} />
      ))}
    </div>
  );
}

function DelegationCard({ delegation: d, agentName, onStop }: { delegation: Delegation; agentName?: string; onStop?: (id: string) => Promise<void> }) {
  const active = isActive(d);
  const [open, setOpen] = useState(active);
  const [asking, setAsking] = useState(false);
  const now = useNow(active);
  const who = agentName ?? "L'agent";
  // Les résultats viennent d'arriver : l'agent reprend la main dans un instant.
  const resuming = d.state === "done" && !d.followUp && now - (d.endedAt ?? 0) < 3 * 60_000;
  const stop = async () => {
    if (!onStop) return;
    setAsking(true);
    try {
      await onStop(d.id);
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="w-full max-w-md rounded-2xl border border-border bg-surface px-3 py-2 text-[12px]">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full min-w-0 items-center gap-1.5 text-left text-muted hover:text-text">
        {active ? <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" /> : <Users size={13} className="shrink-0 text-faint" />}
        <span className="min-w-0 truncate font-medium text-text">{delegationTitle(d)}</span>
        <span className="shrink-0 text-faint tabular-nums">· {delegationTime(d, now)}</span>
        <ChevronDown size={13} className={`shrink-0 text-faint transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <ol className="fade-in mt-2 space-y-1.5 border-t border-border pt-2" aria-label="Sous-tâches">
          {d.tasks.map((t, i) => (
            <li key={i} className="flex items-start gap-2">
              <TaskStatus status={t.status} />
              <span className="line-clamp-2 min-w-0 flex-1 text-text" title={hidePaths(t.goal)}>
                {goalTitle(t.goal)}
              </span>
              {t.durationS !== undefined && <span className="shrink-0 pl-1 text-xs text-faint">{taskTime(t.durationS)}</span>}
            </li>
          ))}
        </ol>
      )}

      {(active || resuming || d.followUp) && (
        <div className="mt-1.5 flex items-center gap-2">
          <p className={`min-w-0 flex-1 text-[12px] text-faint ${resuming ? "animate-pulse" : ""}`}>
            {d.state === "running"
              ? `${who} reprendra tout seul quand elles auront fini.`
              : d.state === "stopping"
                ? `${who} les arrête…`
                : resuming
                  ? `${who} reprend avec les résultats…`
                  : "Résultats repris dans la réponse qui suit."}
          </p>
          {d.state === "running" && onStop && (
            <button
              onClick={() => void stop()}
              disabled={asking}
              className="touch-target flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium text-danger hover:bg-hover disabled:opacity-50"
              title="L'agent arrête ses sous-tâches, en quelques secondes"
            >
              {asking ? <Loader2 size={12} className="animate-spin" /> : <Square size={10} />}
              Arrêter
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Où en est une sous-tâche : en cours, finie, sans succès, arrêtée. */
export function TaskStatus({ status }: { status: DelegatedTask["status"] }) {
  if (status === "running") {
    return (
      <span className="flex size-4 shrink-0 items-center justify-center" aria-label="En cours">
        <span className="size-1.5 animate-pulse rounded-full bg-accent" />
      </span>
    );
  }
  const view = {
    done: { icon: <Check size={10} strokeWidth={3} />, className: "bg-warm-soft text-warm", label: "Finie" },
    error: { icon: <X size={10} strokeWidth={3} />, className: "bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] text-danger", label: "Sans succès" },
    stopped: { icon: <Square size={7} />, className: "bg-hover text-faint", label: "Arrêtée" },
  }[status];
  return (
    <span className={`mt-px flex size-4 shrink-0 items-center justify-center rounded-full ${view.className}`} aria-label={view.label}>
      {view.icon}
    </span>
  );
}
