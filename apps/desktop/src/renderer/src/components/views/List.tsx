import { AlarmClock, ArrowDown, ArrowUp, Bell, ChevronDown, ChevronRight, Plus, StickyNote, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { dueReminderAt, laterChoices, onceAt } from "@shared/reminders";
import { whenText } from "@shared/schedule";
import { changeLabel, listEntries, type ListEntry } from "@shared/views";
import { useRoutines } from "../../lib/routines";
import { newItemId, putItem, useChange, type Items } from "../../lib/views";
import { dayLabel, dueTone, StarCheck } from "./Frame";
import { ipcError } from "../Modal";
import type { Body } from "./types";

/**
 * Vue Liste (ticket 28) : cocher, ajouter, modifier, déplacer, retirer (avec Annuler), échéances et notes. Chaque geste
 * est écrit tout de suite (views.ts) et se voit sur les autres appareils ; l'agent connaît l'état au message suivant.
 * Ce qu'un agent vient d'y changer est surligné, avec son nom, tant qu'on ne l'a pas vu (ticket 27).
 * **Me le rappeler** : un rappel unique dans les routines du service, comme ceux de la vue Rappels (ticket 31).
 */
export function ListBody({ view, items, live, large, conversationId }: Body) {
  const groups = (view.spec.groups as string[] | undefined) ?? [];
  const readonly = view.spec.readonly === true || !live;
  const entries = useMemo(() => listEntries(items), [items]);
  const [hideDone, setHideDone] = useState(false);
  const [adding, setAdding] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [undo, setUndo] = useState<ListEntry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reminding, setReminding] = useState<string | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Ce qui reste à faire quand la suppression devient définitive (le rappel de la chose à retirer). */
  const settle = useRef<(() => void) | null>(null);
  const settleNow = () => {
    settle.current?.();
    settle.current = null;
  };
  useEffect(() => settleNow, []); // eslint-disable-line react-hooks/exhaustive-deps
  const change = useChange(live ? view.id : undefined);
  const routines = useRoutines();

  const save = (entry: ListEntry, patch: Partial<ListEntry>) => {
    const next = { ...entry, ...patch };
    const data: Record<string, unknown> = { text: next.text, done: next.done, order: next.order };
    if (next.group) data.group = next.group;
    if (next.due) data.due = next.due;
    if (next.note) data.note = next.note;
    if (next.who) data.who = next.who;
    if (next.remind) data.remind = next.remind;
    if (patch.done === true) data.doneBy = "user";
    void putItem(view.id, entry.id, data).catch((e) => setError(ipcError(e)));
  };
  /** « Me le rappeler » : un rappel unique, dans cette conversation, par l'agent qui a écrit la liste. */
  const remind = (entry: ListEntry, at: Date) => {
    setReminding(null);
    void window.orion.routines
      .create({
        name: entry.text.slice(0, 80),
        reminder: `${entry.text}${view.title ? ` (${view.title})` : ""}`,
        schedule: { kind: "once", at: onceAt(at) },
        ...(conversationId ? { conversationId, agentId: view.agentId ?? null } : {}),
      })
      .then((routine) => routine && save(entry, { remind: { key: routine.key, at: at.getTime() } }))
      .catch((e) => setError(ipcError(e)));
  };
  const remindChoices = (entry: ListEntry) => {
    const due = dueReminderAt(entry.due);
    return [...(due ? [{ label: `À l'échéance, ${whenText(due.getTime(), null)}`, at: due }] : []), ...laterChoices()];
  };
  /** Le rappel d'une chose, s'il n'est pas encore passé. */
  const reminderOf = (entry: ListEntry) => {
    const routine = entry.remind && routines.list.find((r) => r.key === entry.remind!.key);
    return routine && routine.state === "scheduled" && routine.nextRunAt && routine.nextRunAt > Date.now() ? routine : undefined;
  };
  /** Cocher ou décocher. Une chose faite n'a plus besoin de son rappel : il est retiré, comme dans la vue Rappels. */
  const toggle = (entry: ListEntry) => {
    const reminder = !entry.done ? reminderOf(entry) : undefined;
    if (reminder) void window.orion.routines.remove(reminder.key).catch((e) => setError(ipcError(e)));
    save(entry, { done: !entry.done });
  };
  // Une chose retirée ne garde pas son « Me le rappeler » : le rappel part quand « Annuler » n'est plus proposé.
  const remove = (entry: ListEntry) => {
    void putItem(view.id, entry.id, null).catch((e) => setError(ipcError(e)));
    settleNow();
    const reminder = reminderOf(entry);
    settle.current = reminder ? () => void window.orion.routines.remove(reminder.key).catch((e) => setError(ipcError(e))) : null;
    setUndo(entry);
    clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => {
      settleNow();
      setUndo(null);
    }, 6000);
  };
  const restore = () => {
    if (!undo) return;
    settle.current = null;
    clearTimeout(undoTimer.current);
    save(undo, {});
    setUndo(null);
  };
  const add = (group?: string) => {
    const text = adding.trim();
    if (!text) return;
    const order = entries.reduce((m, e) => Math.max(m, e.order), 0) + 1;
    void putItem(view.id, newItemId(), { text, done: false, order, ...(group ? { group } : {}) }).catch((e) => setError(ipcError(e)));
    setAdding("");
  };
  const move = (entry: ListEntry, dir: -1 | 1) => {
    const same = entries.filter((e) => (e.group ?? "") === (entry.group ?? ""));
    const i = same.findIndex((e) => e.id === entry.id);
    const j = i + dir;
    if (j < 0 || j >= same.length) return;
    const other = same[j];
    // Entre l'autre et son voisin : une fraction, sans renuméroter la liste.
    const beyond = same[j + dir];
    const order = beyond ? (other.order + beyond.order) / 2 : other.order + dir;
    save(entry, { order });
  };
  const commitEdit = (entry: ListEntry) => {
    const text = draft.trim();
    setEditing(null);
    if (text && text !== entry.text) save(entry, { text });
  };
  const keyOnRow = (e: KeyboardEvent, entry: ListEntry) => {
    // Seulement sur la ligne elle-même : Espace sur un de ses boutons appuie sur le bouton, sans cocher la chose.
    if (readonly || editing || e.target !== e.currentTarget) return;
    if (e.key === " ") {
      e.preventDefault();
      toggle(entry);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      remove(entry);
    } else if (e.key === "ArrowUp" && e.altKey) move(entry, -1);
    else if (e.key === "ArrowDown" && e.altKey) move(entry, 1);
  };

  const sections = groups.length ? [...groups, ...new Set(entries.map((e) => e.group ?? "").filter((g) => g && !groups.includes(g)))] : [...new Set(entries.map((e) => e.group ?? ""))];
  const ungrouped = entries.filter((e) => !e.group || !sections.includes(e.group));
  const done = entries.filter((e) => e.done).length;

  const row = (entry: ListEntry) => {
    if (hideDone && entry.done) return null;
    // Ce que l'agent vient d'y faire, tant qu'on ne l'a pas vu ici (la barre sous la vue le compte).
    const kind = change?.fresh ? change.kinds[entry.id] : undefined;
    const reminder = reminderOf(entry);
    return (
      <li
        key={entry.id}
        tabIndex={readonly ? -1 : 0}
        onKeyDown={(e) => keyOnRow(e, entry)}
        className={`group/row flex flex-col rounded-xl px-1.5 py-1 outline-none transition-colors duration-700 focus-visible:bg-hover ${kind ? "bg-accent-soft" : ""}`}
      >
        <div className="flex items-start gap-2.5">
          <button
            type="button"
            disabled={readonly}
            onClick={() => toggle(entry)}
            aria-label={entry.done ? `Décocher ${entry.text}` : `Cocher ${entry.text}`}
            className="-m-0.5 flex size-[22px] shrink-0 items-center justify-center rounded-full text-faint enabled:hover:text-accent"
          >
            <StarCheck done={entry.done} />
          </button>
          <div className="min-w-0 flex-1">
            {editing === entry.id ? (
              <input
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => commitEdit(entry)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitEdit(entry);
                  if (e.key === "Escape") setEditing(null);
                }}
                className="w-full rounded-md bg-field px-1.5 text-[14px] outline-none"
              />
            ) : (
              <p
                onDoubleClick={() => !readonly && (setEditing(entry.id), setDraft(entry.text))}
                className={`text-[14px] leading-snug ${entry.done ? "text-faint line-through" : ""}`}
              >
                {entry.text}
                {entry.who && <span className="ml-1.5 rounded-full bg-field px-1.5 py-px text-[11px] text-muted">{entry.who}</span>}
              </p>
            )}
            {(entry.due || kind || reminder) && (
              <p className="mt-0.5 flex flex-wrap gap-x-2 text-[12px]">
                {entry.due && <span className={dueTone(entry.due)}>{dayLabel(entry.due)}</span>}
                {reminder?.nextRunAt && (
                  <span className="flex items-center gap-1 text-muted">
                    <Bell size={11} /> {whenText(reminder.nextRunAt, reminder.timeZone ?? null)}
                  </span>
                )}
                {kind && change && <span className="text-accent">{changeLabel(kind, change.name)}</span>}
              </p>
            )}
            {entry.note && open === entry.id && <p className="mt-1 rounded-lg bg-field px-2 py-1 text-[13px] text-muted">{entry.note}</p>}
          </div>
          {entry.note && (
            <button type="button" onClick={() => setOpen(open === entry.id ? null : entry.id)} aria-label="Voir la note" className="rounded-md p-1 text-faint hover:bg-hover">
              <StickyNote size={13} />
            </button>
          )}
          {!readonly && (
            <span className={`flex shrink-0 gap-0.5 ${large || reminding === entry.id ? "" : "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100"} ios:opacity-100`}>
              <button type="button" onClick={() => move(entry, -1)} aria-label="Monter" className="rounded-md p-1 text-faint hover:bg-hover">
                <ArrowUp size={13} />
              </button>
              <button type="button" onClick={() => move(entry, 1)} aria-label="Descendre" className="rounded-md p-1 text-faint hover:bg-hover">
                <ArrowDown size={13} />
              </button>
              {routines.available && !entry.done && (
                <button
                  type="button"
                  onClick={() => setReminding(reminding === entry.id ? null : entry.id)}
                  aria-label="Me le rappeler"
                  aria-expanded={reminding === entry.id}
                  title="Me le rappeler"
                  className={`rounded-md p-1 hover:bg-hover ${reminding === entry.id ? "text-accent" : "text-faint"}`}
                >
                  <AlarmClock size={13} />
                </button>
              )}
              <button type="button" onClick={() => remove(entry)} aria-label={`Retirer ${entry.text}`} className="rounded-md p-1 text-faint hover:bg-hover hover:text-danger">
                <Trash2 size={13} />
              </button>
            </span>
          )}
        </div>
        {/* Les choix sous la ligne, pas dans un menu flottant : le cadre de la vue le couperait en bas de liste. */}
        {reminding === entry.id && (
          <div className="mt-1.5 mb-0.5 ml-8 flex flex-wrap items-center gap-1.5 text-[12px]" role="group" aria-label="Me le rappeler">
            <span className="text-muted">Me le rappeler :</span>
            {remindChoices(entry).map((c) => (
              <button key={c.label} type="button" onClick={() => remind(entry, c.at)} className="rounded-full border border-border px-2.5 py-0.5 hover:bg-hover">
                {c.label}
              </button>
            ))}
            <button type="button" onClick={() => setReminding(null)} aria-label="Fermer" className="rounded-md p-0.5 text-faint hover:bg-hover">
              <X size={13} />
            </button>
          </div>
        )}
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-1">
      {entries.length > 0 && (
        <div className="mb-1 h-1 overflow-hidden rounded-full bg-field">
          <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${Math.round((done / entries.length) * 100)}%` }} />
        </div>
      )}
      {ungrouped.length > 0 && <ul className="flex flex-col m-0 list-none p-0 [&>li]:m-0 [&>li]:p-0">{ungrouped.map(row)}</ul>}
      {sections
        .filter((g) => g)
        .map((g) => (
          <Section key={g} title={g} count={entries.filter((e) => e.group === g).length}>
            <ul className="flex flex-col m-0 list-none p-0 [&>li]:m-0 [&>li]:p-0">{entries.filter((e) => e.group === g).map(row)}</ul>
          </Section>
        ))}
      {!readonly && (
        <div className="mt-1 flex items-center gap-2.5 px-1.5">
          <Plus size={16} className="shrink-0 text-faint" />
          <input
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && add()}
            placeholder="Ajouter"
            aria-label="Ajouter à la liste"
            className="min-w-0 flex-1 bg-transparent py-1 text-[14px] outline-none placeholder:text-faint"
          />
          {adding.trim() && (
            <button type="button" onClick={() => add()} className="text-[13px] font-medium text-accent">
              Ajouter
            </button>
          )}
        </div>
      )}
      <div className="mt-1 flex items-center gap-3 px-1.5 text-[12px] text-muted">
        {done > 0 && done < entries.length && (
          <button type="button" onClick={() => setHideDone(!hideDone)} className="hover:text-text">
            {hideDone ? `Montrer les faites (${done})` : "Masquer les faites"}
          </button>
        )}
        {entries.length > 0 && done === entries.length && <span className="font-medium text-ok">Tout est fait ✓</span>}
        {undo && (
          <button type="button" onClick={restore} className="flex items-center gap-1 font-medium text-accent">
            <Undo2 size={12} /> Annuler le retrait de « {undo.text} »
          </button>
        )}
        {!live && <span className="text-faint">Les coches seront gardées dès que la vue sera prête.</span>}
      </div>
      {error && <p className="px-1.5 text-[12px] text-danger">{error}</p>}
    </div>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  const [closed, setClosed] = useState(false);
  return (
    <div className="mt-1.5">
      <button type="button" onClick={() => setClosed(!closed)} className="flex items-center gap-1 px-1.5 section-label">
        {closed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
        {title} <span className="font-normal normal-case">· {count}</span>
      </button>
      {!closed && children}
    </div>
  );
}

/** Le texte d'une liste, pour « Copier en texte » et « Partager ». */
export function listText(title: string, items: Items): string {
  return [title, ...listEntries(items).map((e) => `${e.done ? "☑" : "☐"} ${e.text}${e.due ? ` (${dayLabel(e.due)})` : ""}`)].join("\n");
}
