import { Brain, ChevronDown, Eye, Loader2, RotateCcw, Undo2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { BrainEntryAction, ChatMessage } from "@shared/types";
import type { BrainNotesGroup } from "@shared/brain";
import { brainNotesLive, brainNotesOf, brainNotesUndone, openBrainPage, useBrainPages } from "../lib/brain";
import { Menu, MenuItem } from "./Menu";
import { ipcError } from "./Modal";

/**
 * Sous une réponse (ticket #25, avec le modèle des lignes de mémoire de #19) : ce qu'elle a noté dans le cerveau, une
 * ligne par page, « Cerveau · Claire Martin : 2 notes ». Un clic (un toucher sur iPhone, où le menu monte du bas) :
 * Voir (la page Cerveau, ouverte sur cette page), Annuler (les lignes notées sont barrées : l'agent ne les voit plus),
 * puis Rétablir. Plus de deux pages : une seule ligne « Cerveau : 5 pages, 11 notes », qui se déplie. Rien ne
 * s'affiche sans cerveau, ni pour une réponse qui n'y a rien noté.
 */
export function BrainNotes({ message, className = "" }: { message: ChatMessage; className?: string }) {
  const pages = useBrainPages();
  const groups = useMemo(() => brainNotesOf(pages, message.id), [pages, message.id]);
  const [open, setOpen] = useState(false);
  if (!groups.length) return null;
  // Dépliées sous « Cerveau : 5 pages… », les lignes n'ont plus besoin de redire « Cerveau ».
  const lines = groups.map((g) => <BrainLine key={g.pageId} group={g} nested={groups.length > 2} />);
  if (groups.length <= 2) return <div className={`flex flex-col gap-1 ${className}`}>{lines}</div>;
  const notes = groups.reduce((n, g) => n + g.entries.length, 0);
  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1.5 self-start text-[12px] text-muted hover:text-text">
        <Brain size={13} className="shrink-0 text-accent" />
        Cerveau : {groups.length} pages, {notes} notes
        <ChevronDown size={12} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div className="flex flex-col gap-1 pl-[19px]">{lines}</div>}
    </div>
  );
}

function BrainLine({ group, nested }: { group: BrainNotesGroup; nested: boolean }) {
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = brainNotesLive(group);
  const undone = live.length === 0;
  const restorable = brainNotesUndone(group);
  const count = group.entries.length;

  /** Une ligne après l'autre : le service les écrit une à la fois sur la même page. */
  const apply = async (action: BrainEntryAction, ids: string[]) => {
    setMenu(false);
    setBusy(true);
    setError(null);
    try {
      for (const id of ids) await window.orion.brain.entry(group.pageId, id, action);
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
          {nested ? "" : "Cerveau · "}
          {group.title} : {count} {count > 1 ? "notes" : "note"}
          {undone && <span> · Annulé</span>}
        </span>
      </button>
      {menu && (
        <Menu onClose={() => setMenu(false)} className="top-6 left-0" label="Cerveau">
          <MenuItem
            icon={Eye}
            label="Voir"
            onClick={() => {
              setMenu(false);
              openBrainPage(group.pageId);
            }}
          />
          {!undone && <MenuItem icon={Undo2} label="Annuler" onClick={() => void apply("strike", live.map((e) => e.id))} />}
          {undone && restorable.length > 0 && <MenuItem icon={RotateCcw} label="Rétablir" onClick={() => void apply("restore", restorable.map((e) => e.id))} />}
        </Menu>
      )}
      {error && <p className="pl-[19px] text-[12px] text-danger">{error}</p>}
    </div>
  );
}
