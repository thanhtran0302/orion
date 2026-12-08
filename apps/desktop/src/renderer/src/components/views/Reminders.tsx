import { AlarmClock, Check, ChevronDown, Loader2, Trash2 } from "lucide-react";
import { useState } from "react";
import type { ChatMessage, Routine } from "@shared/types";
import { isReminderRoutine, laterChoices, laterLine, reminderState, type ReminderState } from "@shared/reminders";
import { scheduleText, whenText } from "@shared/schedule";
import { useRoutine, useRoutines } from "../../lib/routines";
import { putItem } from "../../lib/views";
import { Menu, MenuItem } from "../Menu";
import { ipcError } from "../Modal";
import { StarCheck } from "./Frame";
import type { Body } from "./types";

/**
 * Redire un rappel plus tard : le même rappel, une fois, à cette heure. Un rappel unique pas encore passé est déplacé,
 * sinon un rappel unique de plus est créé (src/main/routines.ts, `remindLater`) ; `messageId` : la bulle qui le dit.
 */
export function remindLater(r: Pick<Routine, "key">, at: Date, messageId?: string): Promise<void> {
  return window.orion.routines.later(r.key, at.getTime(), messageId);
}

/**
 * Vue Rappels (ticket 31) : les rappels de la conversation, faits ou décalés d'un geste. Ce sont les routines de
 * Hermes (apps/sync/src/routines.ts) : cocher un rappel unique le retire, « Plus tard » le déplace ou en ajoute un.
 * Cocher un rappel qui revient ne coche que ce passage (Hermes ne sait pas en sauter un), et sa bulle aussi.
 */
export function RemindersBody({ view, items, live, conversationId }: Body) {
  const { available, list, openPage, sources } = useRoutines();
  const keys = (view.spec.routines as string[] | undefined) ?? [];
  const reminders = list
    .filter((r) => (keys.length ? keys.includes(r.key) || keys.includes(r.name) : r.conversationId === conversationId && isReminderRoutine(r)))
    .sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity));
  const done = new Map(items.map((x) => [String(x.data.routine ?? ""), Number(x.data.doneAt ?? 0)]));
  const [later, setLater] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (task: Promise<unknown>) => void task.catch((e) => setError(ipcError(e)));

  if (!available) return <p className="text-[13px] text-muted">Les rappels se verront ici après la mise à jour de ton serveur.</p>;
  if (!reminders.length) return <p className="text-[13px] text-muted">Aucun rappel pour l'instant dans cette conversation.</p>;

  return (
    <div className="flex flex-col gap-1">
      <ul className="flex flex-col m-0 list-none p-0 [&>li]:m-0 [&>li]:p-0">
        {reminders.map((r) => {
          // Coché ici, ou « Fait » touché ailleurs (sa bulle, sa notification) : le service le garde sur la fiche.
          const doneAt = Math.max(done.get(r.key) ?? 0, r.doneAt ?? 0);
          const isDone = r.state === "completed" || (doneAt > 0 && doneAt > (r.lastRunAt ?? 0) - 1 && r.schedule?.kind !== "once") || (doneAt > 0 && r.schedule?.kind === "once");
          const recurring = r.schedule?.kind !== "once";
          return (
            <li key={r.key} className="flex items-center gap-2.5 border-b border-border py-2 last:border-0">
              <button
                type="button"
                aria-label={isDone ? `${r.name} : fait` : `Marquer ${r.name} comme fait`}
                onClick={() => {
                  if (live) run(putItem(view.id, `${view.id}_r${r.key.replace(/[^\w-]/g, "")}`, { routine: r.key, doneAt: isDone ? 0 : Date.now() }));
                  // Un rappel unique qui n'est pas passé : fait, il ne viendra pas.
                  if (!isDone && !recurring && r.state === "scheduled") run(window.orion.routines.remove(r.key));
                  // Un rappel qui revient : ce passage, partout (sa bulle aussi), sur un serveur qui le sait.
                  else if (recurring && sources?.reminders) run(window.orion.routines.done(r.key, !isDone));
                }}
                className="-m-0.5 flex size-[22px] shrink-0 items-center justify-center rounded-full text-faint hover:text-accent"
              >
                <StarCheck done={isDone} />
              </button>
              <div className="min-w-0 flex-1">
                <p className={`truncate text-[14px] ${isDone ? "text-faint line-through" : ""}`}>{r.reminder || r.name}</p>
                <p className="text-[12px] text-muted">
                  {r.state === "paused" ? "En pause · " : ""}
                  {r.nextRunAt && r.state === "scheduled" ? whenText(r.nextRunAt, r.timeZone) : scheduleText(r.schedule, r.timeZone)}
                  {recurring && r.schedule ? ` · ${scheduleText(r.schedule, r.timeZone)}` : ""}
                </p>
              </div>
              <div className="relative">
                <button type="button" onClick={() => setLater(later === r.key ? null : r.key)} className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 text-[12px] hover:bg-hover">
                  <AlarmClock size={12} /> Plus tard <ChevronDown size={11} />
                </button>
                {later === r.key && (
                  <Menu onClose={() => setLater(null)} className="top-8 right-0 w-44" label="Plus tard">
                    {laterChoices().map((c) => (
                      <MenuItem key={c.label} label={c.label} onClick={() => (setLater(null), run(remindLater(r, c.at)))} />
                    ))}
                  </Menu>
                )}
              </div>
              <button type="button" onClick={() => run(window.orion.routines.remove(r.key))} aria-label={`Supprimer ${r.name}`} className="rounded-md p-1 text-faint hover:bg-hover hover:text-danger">
                <Trash2 size={13} />
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" onClick={() => openPage()} className="self-start pt-1 text-[12px] text-accent">
        Tous mes rappels
      </button>
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}

/**
 * Sous la bulle d'un rappel qui arrive (tickets 31 et 8) : « Fait » et « Plus tard » (les mêmes choix que la vue
 * ci-dessus, par le même chemin), sur son dernier passage. Ensuite, ce qu'on en a fait, sur tous les appareils : le
 * service l'écrit sur le message (« Fait », « Je te le rappelle à 15 h 10 »), même touché depuis une notification.
 */
export function ReminderActions({ message, className = "" }: { message: ChatMessage; className?: string }) {
  const { sources } = useRoutines();
  const routine = useRoutine(message.reminder?.key);
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  // Ce qu'on vient de toucher ici, le temps que le message revienne du service.
  const [touched, setTouched] = useState<ReminderState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = reminderState(message, routine, Boolean(sources?.reminders));
  const state = shown.kind === "open" && touched ? touched : shown;
  const key = message.reminder?.key;
  if (state.kind === "none" || !key) return null;
  const line = `flex items-center gap-1.5 text-[12px] text-muted ${className}`;
  if (state.kind === "done") {
    return (
      <p className={line}>
        <StarCheck done size={11} /> Fait
      </p>
    );
  }
  if (state.kind === "later") {
    return (
      <p className={line}>
        <AlarmClock size={13} className="shrink-0" /> {laterLine(state.at, routine?.timeZone ?? null)}
      </p>
    );
  }
  const act = async (task: Promise<void>, next: ReminderState) => {
    setBusy(true);
    setError(null);
    try {
      await task;
      setTouched(next);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const button = "touch-target inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-[13px] hover:bg-hover disabled:opacity-50 phone:text-[15px]";
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <button type="button" disabled={busy} onClick={() => void act(window.orion.routines.done(key, true, message.id), { kind: "done" })} className={button}>
        {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Fait
      </button>
      <div className="relative">
        <button type="button" disabled={busy} onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu} className={button}>
          <AlarmClock size={13} /> Plus tard <ChevronDown size={12} />
        </button>
        {menu && (
          <Menu onClose={() => setMenu(false)} className="top-9 left-0 w-44" label="Plus tard">
            {laterChoices().map((c) => (
              <MenuItem key={c.label} label={c.label} onClick={() => (setMenu(false), void act(remindLater({ key }, c.at, message.id), { kind: "later", at: c.at.getTime() }))} />
            ))}
          </Menu>
        )}
      </div>
      {error && <p className="w-full text-[12px] text-danger">{error}</p>}
    </div>
  );
}
