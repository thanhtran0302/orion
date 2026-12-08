import { Bell, MessageSquare, Pause, Play, Trash2, Wand2, Zap } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MASTER_ID, type Agent, type ConversationSummary, type Routine, type RoutineInput, type RoutineRun } from "@shared/types";
import { DAY_LETTERS, WEEK, editableText, fromEditable, scheduleText, toEditable, whenText, type Editable } from "@shared/schedule";
import { useAgents } from "../lib/agents";
import { useRoutines } from "../lib/routines";
import { ipcError, inputClass, fieldClass, labelClass, Modal } from "./Modal";
import { draftOf, draftProblem, inputOf, TriggerEditor, type TriggerDraft } from "./TriggerEditor";

type Props = {
  /** Absente : une nouvelle routine. */
  routine?: Routine;
  /** Une nouvelle routine : la conversation où le résultat arrivera, proposée par défaut. */
  conversationId?: string;
  conversations: ConversationSummary[];
  onClose: () => void;
  onOpenConversation: (id: string) => void;
};

/** Où le résultat d'une routine peut arriver : la conversation d'un agent, un groupe, et celui qui fait la routine. */
type Place = { conversationId: string; agentId: string | null; label: string };

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const city = (zone: string | null | undefined) => zone?.split("/").pop()?.replace(/_/g, " ");

/** Les conversations où une routine peut écrire : la plus récente de chaque agent, et les groupes. */
function placesOf(conversations: ConversationSummary[], agents: Agent[], current?: string): Place[] {
  const places: Place[] = [];
  const seen = new Set<string>();
  for (const c of [...conversations].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (c.kind === "group") {
      const master = c.agentIds.find((id) => agents.find((a) => a.id === id)?.master) ?? c.agentIds[0] ?? null;
      places.push({ conversationId: c.id, agentId: master, label: `Le groupe ${c.title}` });
    } else if (c.agentIds[0] && !seen.has(c.agentIds[0])) {
      const agent = agents.find((a) => a.id === c.agentIds[0]);
      if (!agent) continue;
      seen.add(agent.id);
      places.push({ conversationId: c.id, agentId: agent.id, label: agent.name });
    } else if (c.id === current) {
      // Une conversation plus ancienne de l'agent, ou un fil : la routine reste la sienne (sinon elle partait sans
      // agent, et c'est l'agent par défaut qui la faisait).
      const agent = agents.find((a) => a.id === c.agentIds[0]);
      places.push({ conversationId: c.id, agentId: agent?.id ?? null, label: agent ? `${agent.name} · ${c.title}` : c.title });
    }
  }
  // Orion d'abord, puis les autres agents, puis les groupes.
  return places.sort((a, b) => Number(b.agentId === MASTER_ID && !b.label.startsWith("Le groupe")) - Number(a.agentId === MASTER_ID && !a.label.startsWith("Le groupe")));
}

/**
 * La fiche d'une routine : créer, voir, modifier. Un rappel (l'agent transmet un message, tel quel) ou une tâche (il
 * fait quelque chose : chercher, résumer, préparer) ; quand ; où le résultat arrive. Pour une routine existante :
 * les derniers passages, Lancer maintenant, Pause ou Reprendre, Supprimer.
 * « Quand » : à heure fixe, ou quand quelque chose arrive (un mail, un message, l'appel d'un service : ticket 49,
 * TriggerEditor.tsx), seulement si le serveur sait l'écouter. Une routine sur événement fait toujours une tâche, et
 * « Essayer » y remplace « Lancer maintenant ».
 */
export function RoutineDialog({ routine, conversationId, conversations, onClose, onOpenConversation }: Props) {
  const agents = useAgents();
  const places = useMemo(() => placesOf(conversations, agents, routine?.conversationId ?? conversationId), [conversations, agents, routine?.conversationId, conversationId]);
  const zone = routine?.timeZone ?? deviceZone();
  const technical = Boolean(routine?.technical);
  const { sources, edit } = useRoutines();
  // « Quand quelque chose arrive » : seulement si le serveur sait écouter une source (ou que la routine en est déjà une).
  const events = !technical && (Boolean(routine?.trigger) || Boolean(sources && (sources.mail || sources.message || sources.hook)));
  const initial = useMemo(
    () => ({
      name: routine?.name ?? "",
      kind: (routine ? (routine.reminder !== undefined ? "reminder" : "task") : "reminder") as "reminder" | "task",
      text: routine?.reminder ?? routine?.prompt ?? "",
      editable: routine ? toEditable(routine.schedule, zone) : ({ mode: "daily", time: "08:00" } as Editable),
      place: routine?.conversationId ?? conversationId ?? places[0]?.conversationId ?? "",
    }),
    // La fiche s'ouvre sur l'état du moment ; elle ne se réécrit pas sous les doigts quand la routine bouge.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [routine?.key],
  );
  const [name, setName] = useState(initial.name);
  const [kind, setKind] = useState(initial.kind);
  const [text, setText] = useState(initial.text);
  const [editable, setEditable] = useState<Editable | null>(initial.editable);
  const [place, setPlace] = useState(initial.place);
  const initialMode: "time" | "event" = routine?.trigger ? "event" : "time";
  const initialDraft = useMemo(() => draftOf(routine?.trigger, sources), [routine?.key, sources]); // eslint-disable-line react-hooks/exhaustive-deps
  const [mode, setMode] = useState(initialMode);
  const [draft, setDraft] = useState<TriggerDraft>(initialDraft);
  // Une nouvelle routine : la première source que le serveur sait écouter, une fois connue. Une fois seulement : les
  // sources se relisent à chaque synchro (un nouvel objet), et la fiche en cours d'écriture repartait de zéro.
  const sourcesKnown = Boolean(sources);
  useEffect(() => {
    if (!routine && sources) setDraft(draftOf(undefined, sources));
  }, [sourcesKnown]); // eslint-disable-line react-hooks/exhaustive-deps
  const event = mode === "event";
  const [runs, setRuns] = useState<RoutineRun[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!routine) return;
    void window.orion.routines.runs(routine.key).then(setRuns, () => setRuns([]));
  }, [routine?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const schedule = editable ? fromEditable(editable) : undefined;
  const scheduleChanged = Boolean(editable) && JSON.stringify(editable) !== JSON.stringify(initial.editable);
  const modeChanged = mode !== initialMode;
  const draftChanged = JSON.stringify(draft) !== JSON.stringify(initialDraft);
  const problem = event ? draftProblem(draft) : null;
  const dirty = !routine || name !== initial.name || kind !== initial.kind || text !== initial.text || scheduleChanged || place !== initial.place || modeChanged || (event && draftChanged);
  const valid = name.trim() && (technical || text.trim()) && (event ? !problem : routine && !modeChanged ? true : schedule) && place;

  const act = async (label: string, action: () => Promise<unknown>, close = false) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (close) onClose();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    act(
      "save",
      async () => {
        const target = places.find((p) => p.conversationId === place);
        const input: RoutineInput = {};
        if (!routine || name !== initial.name) input.name = name.trim();
        // Quand quelque chose arrive, l'agent fait toujours une tâche (pas un rappel).
        const as = event ? "prompt" : kind === "reminder" ? "reminder" : "prompt";
        if (!technical && (!routine || text !== initial.text || kind !== initial.kind || modeChanged)) input[as] = text.trim();
        if (!event && schedule && (!routine || scheduleChanged || modeChanged)) input.schedule = schedule;
        if (event && (!routine || modeChanged || draftChanged)) input.trigger = inputOf(draft);
        if (event && (!routine || modeChanged || draft.perHour !== initialDraft.perHour)) input.perHour = draft.perHour;
        if (!routine || place !== initial.place) {
          input.conversationId = place;
          input.agentId = target?.agentId ?? null;
        }
        const saved = routine ? await window.orion.routines.update(routine.key, input) : await window.orion.routines.create(input);
        // Une nouvelle adresse web : la fiche se rouvre sur elle, pour la donner au service.
        if (saved?.trigger?.kind === "hook" && saved.key !== routine?.key) setTimeout(() => edit(saved.key), 0);
      },
      true,
    );

  const title = routine ? routine.name : "Nouvelle routine";
  const subtitle = routine?.trigger
    ? `${routine.trigger.text}${routine.state === "paused" ? " · en pause" : ""}`
    : routine
      ? `${scheduleText(routine.schedule, routine.timeZone)}${routine.state === "paused" ? " · en pause" : routine.nextRunAt && routine.schedule?.kind !== "once" ? ` · prochain : ${whenText(routine.nextRunAt, routine.timeZone)}` : ""}`
      : events
        ? "Un rappel, ou une tâche que ton agent fait tout seul, à heure fixe ou quand quelque chose arrive."
        : "Un rappel à heure fixe, ou une tâche que ton agent fait tout seul.";

  return (
    <Modal title={title} subtitle={subtitle} onClose={onClose} width="max-w-lg">
      <label className={labelClass} htmlFor="routine-name">
        Nom
      </label>
      <input id="routine-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Point du lundi" maxLength={80} className={inputClass} autoFocus={!routine} />

      {technical ? (
        <p className="mt-4 rounded-xl bg-field px-3 py-2.5 text-[13px] text-muted">Ton agent a réglé cette routine lui-même : pour changer ce qu'elle fait, demande-le-lui dans la conversation.</p>
      ) : (
        <>
          {!event && (
          <div className={`${labelClass} flex gap-1 rounded-full bg-field p-1`} role="radiogroup" aria-label="Type de routine">
            {(
              [
                ["reminder", "Un rappel", Bell],
                ["task", "Une tâche", Wand2],
              ] as const
            ).map(([value, label, Icon]) => (
              <button
                key={value}
                role="radio"
                aria-checked={kind === value}
                onClick={() => setKind(value)}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-full py-1.5 text-[13px] font-medium ${kind === value ? "bg-surface text-text shadow-soft" : "text-muted hover:text-text"}`}
              >
                <Icon size={14} /> {label}
              </button>
            ))}
          </div>
          )}
          <label className={labelClass} htmlFor="routine-text">
            {kind === "reminder" && !event ? "Le message du rappel" : "Ce que ton agent fait"}
          </label>
          <textarea
            id="routine-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={kind === "reminder" && !event ? 2 : 4}
            maxLength={kind === "reminder" && !event ? 2000 : 4000}
            placeholder={
              event
                ? "Résume ce mail en trois lignes et ajoute les dates à mon agenda."
                : kind === "reminder"
                  ? "Appeler le garage pour la révision."
                  : "Fais le point sur mes mails de la semaine et sur les factures à payer, en liste courte."
            }
            className={fieldClass("resize-none")}
          />
          <p className="mt-1 text-[12px] text-faint">
            {kind === "reminder" && !event ? "Ton agent te l'écrit tel quel, à l'heure dite." : "Il le fait seul, sans cette conversation : dis-lui tout ce qu'il faut."}
          </p>
        </>
      )}

      <p className={labelClass}>Quand{!event && zone !== deviceZone() && city(zone) ? <span className="ml-1.5 font-normal text-faint">heure de {city(zone)}</span> : null}</p>
      {events && (
        <div className="mt-1.5 flex gap-1 rounded-full bg-field p-1" role="radiogroup" aria-label="Quand">
          {(
            [
              ["time", "À heure fixe"],
              ["event", "Quand quelque chose arrive"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              role="radio"
              aria-checked={mode === value}
              onClick={() => {
                setMode(value);
                if (value === "event") setKind("task");
                // Revenir à heure fixe depuis une routine sur événement : un horaire à choisir.
                if (value === "time" && !editable) setEditable({ mode: "daily", time: "08:00" });
              }}
              className={`flex flex-1 items-center justify-center rounded-full py-1.5 text-[13px] font-medium ${mode === value ? "bg-surface text-text shadow-soft" : "text-muted hover:text-text"}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {event && sources ? (
        <TriggerEditor value={draft} onChange={setDraft} routine={routine} sources={sources} />
      ) : event ? (
        <p className="mt-1.5 text-[13px] text-muted">{routine?.trigger?.text}</p>
      ) : editable ? (
        <ScheduleEditor value={editable} onChange={setEditable} zone={zone} />
      ) : (
        <div className="mt-1.5 flex items-center justify-between gap-3 rounded-xl bg-field px-3 py-2.5 text-[14px]">
          <span>{scheduleText(routine?.schedule ?? null, zone)}</span>
          {!technical && (
            <button onClick={() => setEditable({ mode: "daily", time: "08:00" })} className="shrink-0 text-[13px] font-medium text-accent">
              Changer
            </button>
          )}
        </div>
      )}

      <label className={labelClass} htmlFor="routine-place">
        Où le résultat arrive
      </label>
      <select id="routine-place" value={place} onChange={(e) => setPlace(e.target.value)} className={inputClass}>
        {!places.some((p) => p.conversationId === place) && <option value="">{routine ? "Une messagerie (pas dans Orion)" : "Choisis une conversation"}</option>}
        {places.map((p) => (
          <option key={p.conversationId} value={p.conversationId}>
            {p.label}
          </option>
        ))}
      </select>

      {routine && runs && runs.length > 0 && (
        <>
          <p className={labelClass}>Derniers passages</p>
          <ul className="mt-1.5 divide-y divide-border rounded-xl bg-field">
            {runs.map((run) => (
              <li key={run.id} className="px-3 py-2 text-[13px]">
                <span className="text-muted">{whenText(run.at, zone)}</span>
                {run.excerpt && <span className="mt-0.5 line-clamp-2 block text-[12px] text-faint">{run.excerpt}</span>}
              </li>
            ))}
          </ul>
        </>
      )}

      {routine?.trigger?.pausedReason === "loop" && routine.state === "paused" && (
        <p className="mt-4 text-[13px] text-warn-text">Je l'ai mise en pause toute seule : elle partait trop souvent, peut-être à cause de ce qu'elle envoie elle-même. Reprends-la quand tu veux.</p>
      )}
      {event && problem && dirty && <p className="mt-4 text-[13px] text-muted">{problem}</p>}
      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}
      {notice && <p className="mt-4 text-[13px] text-muted">{notice}</p>}

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {routine && (
          <>
            {routine.state !== "completed" && (
              <button
                onClick={() => act("pause", () => (routine.state === "paused" ? window.orion.routines.resume(routine.key) : window.orion.routines.pause(routine.key)), true)}
                disabled={busy !== null}
                className="flex items-center gap-1.5 rounded-full bg-field px-3 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40"
              >
                {routine.state === "paused" ? <Play size={14} /> : <Pause size={14} />}
                {routine.state === "paused" ? "Reprendre" : "Mettre en pause"}
              </button>
            )}
            {routine.state !== "completed" && !technical && (
              <button
                onClick={() => act("run", async () => {
                  await window.orion.routines.run(routine.key);
                  setNotice("C'est lancé : le résultat arrive dans la conversation.");
                })}
                disabled={busy !== null}
                className="flex items-center gap-1.5 rounded-full bg-field px-3 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40"
              >
                <Zap size={14} /> {routine.trigger ? "Essayer" : "Lancer maintenant"}
              </button>
            )}
            {routine.conversationId && (
              <button
                onClick={() => {
                  onClose();
                  onOpenConversation(routine.conversationId!);
                }}
                className="flex items-center gap-1.5 rounded-full px-3 py-2 text-[13px] font-medium text-muted hover:bg-hover hover:text-text"
              >
                <MessageSquare size={14} /> La conversation
              </button>
            )}
            <button
              onClick={() => confirm(`Supprimer « ${routine.name} » ? Ton agent ne le fera plus.`) && act("remove", () => window.orion.routines.remove(routine.key), true)}
              disabled={busy !== null}
              className="flex items-center gap-1.5 rounded-full px-3 py-2 text-[13px] font-medium text-danger hover:bg-hover disabled:opacity-40"
            >
              <Trash2 size={14} /> Supprimer
            </button>
          </>
        )}
        {dirty && (
          <button onClick={save} disabled={!valid || busy !== null} className="send-button ml-auto rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40">
            {busy === "save" ? "…" : routine ? "Enregistrer" : "Créer la routine"}
          </button>
        )}
      </div>
    </Modal>
  );
}

const MODES: [Editable["mode"], string][] = [
  ["once", "Une fois"],
  ["daily", "Chaque jour"],
  ["days", "Certains jours"],
  ["interval", "Toutes les…"],
];

/** Demain, le jour d'ici (pas celui de Greenwich : entre minuit et 1 h, `toISOString` donnait aujourd'hui). */
const tomorrow = () => {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** « Toutes les… » tapé, borné comme le champ : de 1 à 168 heures, de 5 à 600 minutes ; vide ou illisible, le minimum. */
function everyOf(text: string, unit: "minutes" | "hours"): number {
  const [min, max] = unit === "hours" ? [1, 168] : [5, 600];
  const n = text.trim() ? Math.round(Number(text)) : NaN;
  return Math.min(max, Math.max(min, Number.isFinite(n) ? n : min));
}

/** L'éditeur « Quand » : une fois, chaque jour, certains jours, toutes les… Jamais d'expression cron. */
export function ScheduleEditor({ value, onChange, zone }: { value: Editable; onChange: (next: Editable) => void; zone: string | null }) {
  const time = "time" in value ? value.time : "08:00";
  // « Toutes les… » tel qu'on le tape, jusqu'à ce qu'on quitte le champ : vidé pour écrire « 30 », il redevenait « 1 »
  // sous les doigts, et l'on enregistrait 130. L'horaire, lui, reçoit toujours un nombre borné, jamais un champ vide.
  const [typedEvery, setTypedEvery] = useState<string | null>(null);
  const pick = (mode: Editable["mode"]) => {
    if (mode === value.mode) return;
    setTypedEvery(null);
    if (mode === "once") onChange({ mode, date: tomorrow(), time });
    else if (mode === "daily") onChange({ mode, time });
    else if (mode === "days") onChange({ mode, days: [1], time });
    else onChange({ mode, every: 2, unit: "hours" });
  };
  const field = "rounded-xl border border-transparent bg-field px-3 py-2 text-[14px] outline-none focus:border-accent focus:bg-surface";
  return (
    <div className="mt-1.5 space-y-2.5">
      <div className="flex flex-wrap gap-1.5">
        {MODES.map(([mode, label]) => (
          <button
            key={mode}
            onClick={() => pick(mode)}
            aria-pressed={value.mode === mode}
            className={`rounded-full px-3 py-1.5 text-[13px] font-medium ${value.mode === mode ? "bg-button text-button-text" : "bg-field text-muted hover:text-text"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {value.mode === "once" && <input type="date" value={value.date} onChange={(e) => onChange({ ...value, date: e.target.value })} className={field} aria-label="Date" />}
        {value.mode === "days" && (
          <div className="flex gap-1" role="group" aria-label="Jours">
            {WEEK.map((day) => {
              const on = value.days.includes(day);
              return (
                <button
                  key={day}
                  onClick={() => {
                    const days = on ? value.days.filter((d) => d !== day) : [...value.days, day];
                    if (days.length) onChange({ ...value, days });
                  }}
                  aria-pressed={on}
                  className={`size-8 rounded-full text-[12px] font-semibold ${on ? "bg-accent text-accent-fg" : "bg-field text-muted hover:text-text"}`}
                >
                  {DAY_LETTERS[day]}
                </button>
              );
            })}
          </div>
        )}
        {value.mode === "interval" ? (
          <>
            <input
              type="number"
              min={value.unit === "hours" ? 1 : 5}
              max={value.unit === "hours" ? 168 : 600}
              value={typedEvery ?? value.every}
              onChange={(e) => {
                setTypedEvery(e.target.value);
                onChange({ ...value, every: everyOf(e.target.value, value.unit) });
              }}
              onBlur={() => setTypedEvery(null)}
              className={`${field} w-20`}
              aria-label="Toutes les"
            />
            <select
              value={value.unit}
              onChange={(e) => {
                const unit = e.target.value as "minutes" | "hours";
                setTypedEvery(null);
                onChange({ ...value, unit, every: everyOf(String(value.every), unit) });
              }}
              className={field}
              aria-label="Unité"
            >
              <option value="minutes">minutes</option>
              <option value="hours">heures</option>
            </select>
          </>
        ) : (
          <input type="time" value={time} onChange={(e) => e.target.value && onChange({ ...value, time: e.target.value } as Editable)} className={field} aria-label="Heure" />
        )}
      </div>
      <p className="text-[12px] text-muted">{editableText(value, zone)}</p>
    </div>
  );
}
