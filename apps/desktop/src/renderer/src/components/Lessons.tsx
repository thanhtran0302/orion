import { Check, Loader2, NotebookPen, Trash2 } from "lucide-react";
import { useState } from "react";
import { ofName } from "@shared/lessons";
import type { Agent, Lesson } from "@shared/types";
import { useAgents } from "../lib/agents";
import { useLessons } from "../lib/lessons";
import { useSkills } from "../lib/skills";
import { AgentAvatar } from "./AgentAvatar";
import { ipcError } from "./Modal";

/** Autant de leçons gardées par agent au plus (apps/sync/src/lessons.ts, MAX_KEPT). */
const MAX_KEPT = 20;

/** « Après : J'ai donné le prix TTC. Tu factures en HT. » */
const after = (l: Lesson) => `Après : ${l.mistake}${l.why ? ` ${l.why}` : ""}`;

/**
 * Une leçon proposée la nuit (apps/sync/src/lessons.ts) : « Oui » la range dans le carnet de l'agent, « Non merci »
 * l'écarte pour de bon. `agent` : affiché quand la liste mélange les agents (page Aujourd'hui).
 */
function Proposed({ lesson, agent, onOpenConversation }: { lesson: Lesson; agent?: Agent; onOpenConversation?: (id: string) => void }) {
  const [busy, setBusy] = useState<"keep" | "forget" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (which: "keep" | "forget") => {
    setBusy(which);
    setError(null);
    try {
      if (which === "keep") await window.orion.lessons.keep(lesson.id);
      else await window.orion.lessons.forget(lesson.id);
    } catch (e) {
      setError(ipcError(e));
      setBusy(null);
    }
  };
  return (
    <div className="rounded-2xl border border-border bg-surface px-4 py-3">
      <p className="flex items-start gap-2 text-[14px] leading-snug">
        {agent ? <AgentAvatar agent={agent} size={18} /> : <NotebookPen size={15} className="mt-0.5 shrink-0 text-accent" />}
        <span className="selectable">{lesson.rule}</span>
      </p>
      <p className="selectable mt-1 pl-[26px] text-[12px] text-muted">{after(lesson)}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 pl-[26px]">
        <button onClick={() => void act("keep")} disabled={busy !== null} className="rounded-full bg-button px-3 py-1.5 text-[12px] font-medium text-button-text hover:opacity-90 disabled:opacity-50">
          {busy === "keep" ? "Un instant…" : "Oui, retiens-la"}
        </button>
        <button onClick={() => void act("forget")} disabled={busy !== null} className="rounded-full px-3 py-1.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50">
          Non merci
        </button>
        {onOpenConversation && lesson.conversationId && (
          <button onClick={() => onOpenConversation(lesson.conversationId!)} className="ml-auto text-[12px] font-medium text-muted hover:text-text">
            Voir l'échange
          </button>
        )}
      </div>
      {error && <p className="mt-1.5 pl-[26px] text-[12px] text-danger">{error}</p>}
    </div>
  );
}

/**
 * Page Aujourd'hui : les leçons que la nuit propose, pour les corrections restées sans leçon. Rien sans proposition.
 */
export function NightLessons({ onOpenConversation }: { onOpenConversation: (id: string) => void }) {
  const { list, available } = useLessons();
  const agents = useAgents();
  const proposed = list.filter((l) => l.state === "proposed" && agents.some((a) => a.id === l.agentId));
  if (!available || proposed.length === 0) return null;
  return (
    <section className="mt-6">
      <h2 className="mb-1 px-1 section-label">Leçons à retenir</h2>
      <p className="mb-2 px-1 text-[12px] text-faint">Cette nuit, tes agents ont relu les moments où tu les as corrigés.</p>
      <div className="space-y-2">
        {proposed.map((l) => (
          <Proposed key={l.id} lesson={l} agent={agents.find((a) => a.id === l.agentId)} onOpenConversation={onOpenConversation} />
        ))}
      </div>
    </section>
  );
}

/**
 * Fiche d'un agent, onglet Mémoire : son carnet d'erreurs. Les leçons proposées la nuit d'abord, puis les leçons
 * gardées, chacune avec « Oublier ».
 */
export function LessonsPanel({ agent }: { agent: Agent }) {
  const { list, available } = useLessons();
  const skills = useSkills();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!available) return null;
  const own = list.filter((l) => l.agentId === agent.id);
  const proposed = own.filter((l) => l.state === "proposed");
  const kept = own.filter((l) => l.state === "kept");
  const skillTitle = (name: string) => skills.list.find((s) => s.name === name)?.title;

  const forget = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await window.orion.lessons.forget(id);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="mt-6 border-t border-border pt-5">
      <div className="flex items-baseline gap-2">
        <h3 className="text-[13px] font-semibold">Son carnet d'erreurs</h3>
        <span className="ml-auto text-[11px] text-faint">
          {kept.length} / {MAX_KEPT}
        </span>
      </div>
      <p className="text-[12px] text-muted">Les règles que {agent.name} s'est données après s'être trompé, avec ton accord. Elles partent avec chacune de ses tâches.</p>

      {proposed.length > 0 && (
        <div className="mt-3 space-y-2">
          {proposed.map((l) => (
            <Proposed key={l.id} lesson={l} />
          ))}
        </div>
      )}

      {kept.length === 0 ? (
        <p className="mt-2 text-[13px] text-faint">Rien pour l'instant. Quand tu le corriges, il te propose une leçon à retenir.</p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {kept.map((l) => {
            const skill = l.skill ? skillTitle(l.skill) : undefined;
            return (
              <li key={l.id} className="group flex items-start gap-2 rounded-xl border border-border px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="selectable text-[13px] leading-relaxed">{l.rule}</p>
                  <p className="selectable text-[12px] text-muted">{after(l)}</p>
                  {skill && <p className="mt-0.5 text-[11px] text-faint">Rangée avec le savoir-faire « {skill} »</p>}
                </div>
                <button
                  onClick={() => void forget(l.id)}
                  disabled={busy !== null}
                  className="touch-show touch-target shrink-0 rounded-lg p-1 text-faint opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-danger focus:opacity-100 disabled:opacity-40 ios:-my-2 ios:-mr-2"
                  aria-label="Oublier cette leçon"
                  title="Oublier cette leçon"
                >
                  {busy === l.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
    </section>
  );
}

/** Carte d'une leçon proposée dans la conversation : déjà dans le carnet de l'agent ? */
export function KeptBadge({ name }: { name: string }) {
  return (
    <p className="mt-3 flex items-center gap-1.5 text-[13px] font-medium text-ok">
      <Check size={14} /> Dans le carnet {ofName(name)}
    </p>
  );
}
