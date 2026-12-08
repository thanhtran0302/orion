import { AlarmClock, Pause, Pencil, Play, Undo2, Zap } from "lucide-react";
import { useState } from "react";
import type { Routine, RoutineChange } from "@shared/types";
import { scheduleText, triggerLine, whenText } from "@shared/schedule";
import { useRoutine, useRoutines } from "../lib/routines";
import { ipcError } from "./Modal";

/**
 * Sous la réponse d'un agent qui a créé, modifié ou supprimé une routine : « Programmé : Point du lundi », l'horaire
 * et le prochain passage, puis Modifier · Pause · Annuler. Elle suit l'état réel (en pause, supprimée ailleurs).
 * Annuler défait ce que l'agent a fait ici, tant que la routine n'a pas changé depuis ; sinon, Supprimer.
 * Une routine sur événement (ticket 49) : « À l'écoute : Mails de l'école », puis ce qui la lance (« Quand un mail de
 * ecole.fr arrive · boîte Perso »).
 */
export function RoutineCards({ changes, messageId }: { changes: RoutineChange[]; messageId: string }) {
  const { available } = useRoutines();
  if (!available) return null;
  return (
    <div className="space-y-2">
      {changes.map((change) => (
        <RoutineCard key={change.key} change={change} messageId={messageId} />
      ))}
    </div>
  );
}

function RoutineCard({ change, messageId }: { change: RoutineChange; messageId: string }) {
  const routine = useRoutine(change.key);
  const { edit, openPage } = useRoutines();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [undone, setUndone] = useState(false);

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      const message = ipcError(e);
      setError(message);
      if (/a changé depuis/.test(message)) setStale(true);
    } finally {
      setBusy(false);
    }
  };

  const gone = change.action === "deleted" || !routine || undone;
  const once = routine?.schedule?.kind === "once";
  const trigger = routine?.trigger;
  // « Rappel » pour un rappel écrit tel quel ; une tâche que l'agent fera, même une seule fois (« cette nuit à 2 h,
  // prépare-moi un comparatif »), est « Programmé » ; une routine qui part quand quelque chose arrive, « À l'écoute ».
  const title = gone
    ? `Routine ${change.action === "deleted" || undone ? "supprimée" : "terminée"} · ${change.name}`
    : `${change.action === "updated" ? "Modifié" : trigger ? "À l'écoute" : routine?.reminder !== undefined ? "Rappel" : "Programmé"} : ${routine!.name}`;
  const Icon = trigger ? Zap : AlarmClock;

  return (
    <div className={`max-w-[520px] rounded-2xl border border-border px-4 py-3 ${gone ? "bg-transparent text-muted" : "bg-surface"}`}>
      <button onClick={() => routine && openPage(routine.key)} disabled={!routine} className="flex items-center gap-2 text-left text-[14px] font-medium disabled:cursor-default">
        <Icon size={15} className={gone ? "text-faint" : "text-accent"} />
        <span className="truncate">{title}</span>
      </button>
      {routine && !gone && trigger && <p className="mt-0.5 pl-[23px] text-[12px] text-muted">{triggerState(routine)}</p>}
      {routine && !gone && !trigger && (
        <p className="mt-0.5 pl-[23px] text-[12px] text-muted">
          {routine.state === "paused"
            ? `${scheduleText(routine.schedule, routine.timeZone)} · en pause`
            : routine.state === "completed"
              ? "C'est fait."
              : `${scheduleText(routine.schedule, routine.timeZone)}${routine.nextRunAt && !once ? ` · prochain : ${whenText(routine.nextRunAt, routine.timeZone)}` : ""}`}
        </p>
      )}
      {routine && !gone && routine.state !== "completed" && (
        <div className="mt-2 flex flex-wrap gap-1 pl-[17px]">
          <button onClick={() => edit(routine.key)} className="flex items-center gap-1 rounded-full px-2 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text">
            <Pencil size={12} /> Modifier
          </button>
          <button
            onClick={() => act(() => (routine.state === "paused" ? window.orion.routines.resume(routine.key) : window.orion.routines.pause(routine.key)))}
            disabled={busy}
            className="flex items-center gap-1 rounded-full px-2 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-40"
          >
            {routine.state === "paused" ? <Play size={12} /> : <Pause size={12} />}
            {routine.state === "paused" ? "Reprendre" : "Pause"}
          </button>
          {stale ? (
            <button
              onClick={() => confirm(`Supprimer « ${routine.name} » ? Ton agent ne le fera plus.`) && act(async () => {
                await window.orion.routines.remove(routine.key);
                setUndone(true);
              })}
              disabled={busy}
              className="flex items-center gap-1 rounded-full px-2 py-1 text-[12px] font-medium text-danger hover:bg-hover disabled:opacity-40"
            >
              Supprimer
            </button>
          ) : (
            <button
              onClick={() => act(async () => {
                await window.orion.routines.undo(routine.key, messageId);
                if (change.action === "created") setUndone(true);
              })}
              disabled={busy}
              className="flex items-center gap-1 rounded-full px-2 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-40"
            >
              <Undo2 size={12} /> Annuler
            </button>
          )}
        </div>
      )}
      {error && <p className="mt-1.5 pl-[23px] text-[12px] text-danger">{error}</p>}
    </div>
  );
}

/** La deuxième ligne d'une routine sur événement : ce qui la lance, et ce qui manque (le contact à choisir, la pause). */
function triggerState(routine: Routine): string {
  const trigger = routine.trigger!;
  const line = triggerLine(trigger);
  if (trigger.kind === "message" && trigger.message?.from && trigger.message.from.handles.length === 0) return `${line} · choisis le contact dans la fiche`;
  if (routine.state === "paused") return `${line} · en pause`;
  return line;
}
