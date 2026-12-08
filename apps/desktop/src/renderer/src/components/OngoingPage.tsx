import { useState, type ReactNode } from "react";
import { ChevronRight, Loader2, Send, Square, X } from "lucide-react";
import type { Mission, Ongoing } from "@shared/types";
import { missionActive } from "@shared/missions";
import { useAgent } from "../lib/agents";
import { delegationTime, delegationTitle, elapsed, goalTitle, isActive, useNow } from "../lib/delegations";
import { AgentAvatar } from "./AgentAvatar";
import { BackButton } from "./BackButton";
import { TaskStatus } from "./Delegations";
import { hidePaths } from "@shared/paths";

type Props = {
  items: Ongoing[];
  onOpen: (conversationId: string) => void;
  /** Arrête la réponse en cours d'une conversation (comme le bouton Stop). */
  onStop: (conversationId: string) => Promise<void>;
  onStopTasks: (item: Ongoing) => Promise<void>;
  /** Arrête une mission confiée à un autre agent : son fil s'arrête, et le demandeur n'est pas relancé. */
  onStopMission: (item: Ongoing) => Promise<void>;
  onClose: () => void;
  /** Sur iPhone : revenir à la liste, à la place de la croix. */
  onBack?: () => void;
};

/** Ce qui travaille encore : une réponse, des sous-tâches, une mission (aussi celle qui attend ta réponse). */
function isCurrent(item: Ongoing): boolean {
  return item.kind === "reply" || isActive(item.delegation) || (item.mission !== undefined && missionActive(item.mission));
}

/** Combien de choses travaillent en ce moment : le compteur du bouton « En cours ». */
export function activeCount(items: Ongoing[]): number {
  return items.filter(isCurrent).length;
}

/**
 * Page « En cours » : ce que les agents font en ce moment, dans toutes les conversations et sur tous les appareils.
 * Les réponses qui s'écrivent, les sous-tâches lancées en arrière-plan, qui continuent après la réponse de l'agent, et
 * les missions confiées à un autre agent, qui y travaille dans son fil ; puis celles finies ces dernières 24 heures.
 * Toucher une ligne ouvre sa conversation (le fil, pour une mission).
 */
export function OngoingPage({ items, onOpen, onStop, onStopTasks, onStopMission, onClose, onBack }: Props) {
  const now = useNow(items.length > 0);
  const current = items.filter(isCurrent);
  const recent = items.filter((i) => !isCurrent(i));

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
      <header className="drag safe-top flex h-[64px] shrink-0 items-center px-6 phone:h-[52px] phone:gap-1 phone:px-2">
        {onBack && <BackButton onClick={onBack} />}
        <h1 className="display text-[17px] font-semibold">En cours</h1>
        {!onBack && (
          <button onClick={onClose} className="touch-target no-drag ml-auto rounded-full p-2 text-muted hover:bg-hover hover:text-text" aria-label="Fermer" title="Fermer (Échap)">
            <X size={18} />
          </button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[680px] px-6 pb-12 phone:px-4">
          <p className="mt-1 px-1 text-[13px] leading-relaxed text-muted">
            Ce que tes agents font en ce moment, sur tous tes appareils. Les sous-tâches et les missions confiées à un autre agent continuent après leur réponse : l'agent reprend tout seul quand elles reviennent.
          </p>

          <Section title="En ce moment">
            {current.length === 0 ? (
              <p className="px-4 py-6 text-center text-[13px] text-muted">Rien en cours. Tes agents attendent tes demandes.</p>
            ) : (
              current.map((item) => <AnyRow key={rowKey(item)} item={item} now={now} onOpen={onOpen} onStop={onStop} onStopTasks={onStopTasks} onStopMission={onStopMission} />)
            )}
          </Section>

          {recent.length > 0 && (
            <Section title="Ces dernières 24 heures">
              {recent.map((item) => (
                <AnyRow key={rowKey(item)} item={item} now={now} onOpen={onOpen} onStop={onStop} onStopTasks={onStopTasks} onStopMission={onStopMission} />
              ))}
            </Section>
          )}
        </div>
      </div>
    </main>
  );
}

const rowKey = (item: Ongoing) => `${item.messageId}:${item.delegation?.id ?? item.mission?.id ?? "reply"}`;

type RowProps = { item: Ongoing; now: number } & Pick<Props, "onOpen" | "onStop" | "onStopTasks" | "onStopMission">;

function AnyRow({ onStopMission, ...props }: RowProps) {
  return props.item.mission ? <MissionRow {...props} mission={props.item.mission} onStopMission={onStopMission} /> : <Row {...props} />;
}

/** Où en est une mission, en quelques mots : ce que fait son fil, ce qu'il attend de toi, ou comment elle a fini. */
function missionStatus(item: Ongoing, mission: Mission, fromName: string): { text: string; warn?: boolean; live?: boolean } {
  if (item.waiting === "answer") return { text: mission.question ? `Attend ta réponse : ${mission.question.replace(/\s+/g, " ")}` : "Attend ta réponse", warn: true };
  if (item.waiting === "approval") return { text: "Attend ton feu vert", warn: true };
  if (item.waiting === "question") return { text: "Te pose une question", warn: true };
  if (mission.state === "running") return { text: item.doing ?? "Travaille sur la mission…", live: true };
  if (mission.state === "done") return { text: mission.followUp ? `Terminée · ${fromName} a repris avec le compte rendu` : `Terminée · ${fromName} reprend avec le compte rendu…` };
  if (mission.state === "stopped") return { text: "Arrêtée" };
  return { text: mission.refusal ?? "N'a pas pu terminer" };
}

/**
 * Une mission : l'agent qui y travaille, qui la lui a confiée, ce qu'il doit faire, où il en est, et « Arrêter ».
 * Toucher la ligne ouvre son fil.
 */
function MissionRow({ item, mission, now, onOpen, onStopMission }: Omit<RowProps, "onStop" | "onStopTasks"> & { mission: Mission }) {
  const agent = useAgent(mission.to);
  const from = useAgent(mission.from);
  const [stopping, setStopping] = useState(false);
  const active = missionActive(mission);
  const status = missionStatus(item, mission, from?.name ?? "Orion");
  const stop = async () => {
    setStopping(true);
    try {
      await onStopMission(item);
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className="px-4 py-3">
      <button onClick={() => onOpen(item.conversationId)} className="flex w-full min-w-0 items-start gap-3 text-left" aria-label={`Ouvrir la mission de ${agent?.name ?? "ton agent"}`}>
        <AgentAvatar agent={agent} size={34} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5">
            <span className="shrink-0 text-[14px] font-medium">{agent?.name ?? "Agent supprimé"}</span>
            <span className="flex min-w-0 items-center gap-1 truncate text-[12px] text-faint">
              · <Send size={10} className="shrink-0 self-center" /> Mission de {from?.name ?? "Orion"}
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-0.5 pl-2 text-[12px] text-faint tabular-nums">
              {elapsed((mission.endedAt ?? now) - mission.startedAt)}
              <ChevronRight size={14} className="self-center" />
            </span>
          </span>
          <span className="mt-0.5 line-clamp-1 text-[13px] phone:line-clamp-2">{mission.brief}</span>
          <span className={`mt-0.5 flex items-center gap-1.5 text-[13px] ${status.warn ? "text-warn-text" : "text-muted"}`}>
            {status.live && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />}
            <span className="min-w-0 truncate">{status.text}</span>
          </span>
        </span>
      </button>

      {active && (
        <div className="mt-1 flex justify-end">
          <button
            onClick={() => void stop()}
            disabled={stopping}
            className="touch-target flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium text-danger hover:bg-hover disabled:opacity-50"
            title="Arrêter cette mission : son fil s'arrête, et personne n'est relancé"
          >
            {stopping ? <Loader2 size={12} className="animate-spin" /> : <Square size={10} />}
            Arrêter
          </button>
        </div>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="mb-2 px-1 section-label">{title}</h2>
      <div className="divide-y divide-border rounded-2xl border border-border bg-surface">{children}</div>
    </section>
  );
}

/** Une ligne : qui, où, quoi, depuis quand, et « Arrêter ». */
function Row({ item, now, onOpen, onStop, onStopTasks }: Omit<RowProps, "onStopMission">) {
  const agent = useAgent(item.agentId);
  const [stopping, setStopping] = useState(false);
  const d = item.delegation;
  const running = item.kind === "reply" || d?.state === "running";
  const time = d ? delegationTime(d, now) : elapsed(now - item.startedAt);
  const stop = async () => {
    setStopping(true);
    try {
      await (item.kind === "reply" ? onStop(item.conversationId) : onStopTasks(item));
    } finally {
      setStopping(false);
    }
  };

  return (
    <div className="px-4 py-3">
      <button onClick={() => onOpen(item.conversationId)} className="flex w-full min-w-0 items-start gap-3 text-left" aria-label={`Ouvrir ${item.conversationTitle}`}>
        <AgentAvatar agent={agent} size={34} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5">
            <span className="shrink-0 text-[14px] font-medium">{agent?.name ?? "Orion"}</span>
            <span className="min-w-0 truncate text-[12px] text-faint">· {item.conversationTitle}</span>
            <span className="ml-auto flex shrink-0 items-center gap-0.5 pl-2 text-[12px] text-faint tabular-nums">
              {time}
              <ChevronRight size={14} className="self-center" />
            </span>
          </span>
          {item.kind === "reply" ? (
            <span className={`mt-0.5 flex items-center gap-1.5 text-[13px] ${item.waiting ? "text-warn-text" : "text-muted"}`}>
              {!item.waiting && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />}
              <span className="min-w-0 truncate">
                {item.waiting === "approval" ? "Attend ton feu vert" : item.waiting === "question" ? "Te pose une question" : (item.doing ?? "Écrit sa réponse…")}
              </span>
            </span>
          ) : (
            d && (
              <>
                <span className="mt-0.5 flex items-center gap-1.5 text-[13px] text-muted">
                  {isActive(d) && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />}
                  <span className="min-w-0 truncate">{delegationTitle(d)}</span>
                </span>
                <ul className="mt-1.5 space-y-1">
                  {d.tasks.map((t, i) => (
                    <li key={i} className="flex items-start gap-1.5 text-[12px]">
                      <TaskStatus status={t.status} />
                      <span className="line-clamp-1 min-w-0 flex-1 text-muted phone:line-clamp-2" title={hidePaths(t.goal)}>
                        {goalTitle(t.goal)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )
          )}
        </span>
      </button>

      {running && (
        <div className="mt-1 flex justify-end">
          <button
            onClick={() => void stop()}
            disabled={stopping}
            className="touch-target flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium text-danger hover:bg-hover disabled:opacity-50"
            title={item.kind === "reply" ? "Arrêter cette réponse" : "L'agent arrête ses sous-tâches, en quelques secondes"}
          >
            {stopping ? <Loader2 size={12} className="animate-spin" /> : <Square size={10} />}
            Arrêter
          </button>
        </div>
      )}
    </div>
  );
}
