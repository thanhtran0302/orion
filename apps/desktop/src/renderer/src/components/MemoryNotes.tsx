import { Brain, ChevronDown, Eye, Loader2, Undo2 } from "lucide-react";
import { useState } from "react";
import type { Agent, ChatMessage, MemoryNoteItem } from "@shared/types";
import { notesSummary, shownNotes, undoneNow } from "@shared/agentMemory";
import { hasOwnMemory, memoryNotesStale, openAgentMemory, useMemoryNotes } from "../lib/agentMemory";
import { Menu, MenuItem } from "./Menu";
import { ipcError } from "./Modal";

/**
 * Sous une réponse (ticket #19) : une ligne discrète par changement de mémoire. « Retenu : … », « Oublié : ~~…~~ »,
 * « Mis à jour : ~~avant~~ → après ». Plus de deux : une ligne « Mémoire : 2 retenus, 1 oublié », qui se déplie. Le
 * garde-fou (« Léa voulait oublier 6 choses d'un coup… »), la tâche arrêtée, un souvenir que tu avais retiré. Un clic
 * (un toucher sur iPhone, où le menu monte du bas) : Annuler, Voir sa mémoire.
 */
export function MemoryNotes({ message, agent, className = "" }: { message: ChatMessage; agent: Agent | undefined; className?: string }) {
  const { notes: all, journal, source } = useMemoryNotes(message, agent);
  const [open, setOpen] = useState(false);
  const [others, setOthers] = useState(false);
  /** Annulés d'ici, pour la mémoire de Hermes (son historique est chez le service). */
  const [undone, setUndone] = useState<Set<string>>(new Set());
  if (!source || !agent) return null;
  const notes = shownNotes(all);
  if (!notes.length) return null;
  const name = agent.name;
  const isUndone = (n: MemoryNoteItem) => !!n.journalId && (undone.has(n.journalId) || (!!journal && undoneNow(journal, n.journalId)));
  const line = (n: MemoryNoteItem, i: number) => (
    <NoteLine key={`${n.journalId ?? n.action}-${i}`} note={n} agent={agent} message={message} undone={isUndone(n)} onUndone={(id) => setUndone((s) => new Set(s).add(id))} />
  );

  const stopped = notes.find((n) => n.action === "stopped");
  if (stopped) return <div className={className}>{line(stopped, 0)}</div>;

  // Le garde-fou : ce qu'il voulait oublier d'un coup, et ce qui l'a vraiment été.
  const many = notes.filter((n) => n.action === "refused" && n.reason === "many");
  const struck = notes.filter((n) => n.action === "struck");
  const rest = notes.filter((n) => !(n.action === "refused" && n.reason === "many"));
  const guard = many.length > 0 && (
    <div>
      <p className="flex items-start gap-1.5 text-[12px] text-muted">
        <Brain size={13} className="mt-0.5 shrink-0 text-accent" />
        <span>
          {name} wanted to forget {many.length + struck.length} things at once: {struck.length <= 1 ? `${struck.length === 0 ? "none" : "only 1"} was` : `${struck.length} were`}.{" "}
          <button onClick={() => setOthers((o) => !o)} className="font-medium text-text hover:underline" aria-expanded={others}>
            {others ? "Hide the others" : "Show the others"}
          </button>
        </span>
      </p>
      {others && (
        <ul className="mt-1 space-y-0.5 pl-[19px] text-[12px] text-faint">
          {many.map((n, i) => (
            <li key={i}>Kept: {n.text}</li>
          ))}
        </ul>
      )}
    </div>
  );

  if (rest.length <= 2) {
    return (
      <div className={`flex flex-col gap-1 ${className}`} data-source={source}>
        {rest.map(line)}
        {guard}
      </div>
    );
  }
  return (
    <div className={`flex flex-col gap-1 ${className}`} data-source={source}>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1.5 self-start text-[12px] text-muted hover:text-text">
        <Brain size={13} className="shrink-0 text-accent" />
        {notesSummary(rest)}
        <ChevronDown size={12} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div className="flex flex-col gap-1 pl-[19px]">{rest.map(line)}</div>}
      {guard}
    </div>
  );
}

/** Une ligne, et son menu : Annuler (si c'est un changement qui s'annule encore), Voir sa mémoire. */
function NoteLine({ note, agent, message, undone, onUndone }: { note: MemoryNoteItem; agent: Agent; message: ChatMessage; undone: boolean; onUndone: (journalId: string) => void }) {
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undoable = !!note.journalId && !undone;

  const undo = async () => {
    if (!note.journalId) return;
    setMenu(false);
    setBusy(true);
    setError(null);
    try {
      await window.orion.agents.memoryUndo(agent.id, note.journalId);
      onUndone(note.journalId);
      if (!hasOwnMemory(agent) || note.journalId.startsWith("mjh_")) memoryNotesStale();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative">
      <button
        onClick={() => setMenu((m) => !m)}
        className={`flex max-w-full items-start gap-1.5 text-left text-[12px] hover:text-text ${undone ? "text-faint" : "text-muted"}`}
        aria-haspopup="menu"
      >
        {busy ? <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin" /> : <Brain size={13} className={`mt-0.5 shrink-0 ${undone ? "" : "text-accent"}`} />}
        <span className="min-w-0">
          <NoteText note={note} name={agent.name} stopped={message.status} />
          {undone && <span> · Undone</span>}
        </span>
      </button>
      {menu && (
        <Menu onClose={() => setMenu(false)} className="top-6 left-0" label="Memory">
          {undoable && <MenuItem icon={Undo2} label="Undo" onClick={() => void undo()} />}
          <MenuItem
            icon={Eye}
            label="See its memory"
            onClick={() => {
              setMenu(false);
              openAgentMemory(agent.id);
            }}
          />
        </Menu>
      )}
      {error && <p className="pl-[19px] text-[12px] text-danger">{error}</p>}
    </div>
  );
}

/** Le texte d'une ligne. */
function NoteText({ note, name, stopped }: { note: MemoryNoteItem; name: string; stopped: ChatMessage["status"] }) {
  switch (note.action) {
    case "added":
      return <>Remembered: {note.text}</>;
    case "struck":
      return (
        <>
          Forgotten: <s>{note.text}</s>
        </>
      );
    case "updated":
      return (
        <>
          Updated: <s>{note.before}</s> → {note.text}
        </>
      );
    case "denied":
      return <span title={note.text}>{name} no longer keeps this: you had removed it.</span>;
    case "stopped":
      return note.reason === "kept" ? (
        <>The task was stopped, but another one was running at the same time: what was kept stays.</>
      ) : (
        <>Nothing was kept: the task {stopped === "error" ? "didn't go through" : "was stopped"}.</>
      );
    case "refused":
      if (note.reason === "secret") return <>Nothing kept: {name} never keeps a password, a code or a card number.</>;
      if (note.reason === "pinned") return <>{name} wanted to forget “{note.text}”: you pinned it, so it stays.</>;
      if (note.reason === "full") return <>{name} couldn't keep “{note.text}”: its memory is full.</>;
      return <>Kept: {note.text}</>;
    default:
      return null;
  }
}
