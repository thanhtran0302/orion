import { Sparkles, Undo2 } from "lucide-react";
import { useRef, useState } from "react";
import { changeText } from "@shared/views";
import { markSeen, undoView, useSeenWhenShown, type Change } from "../../lib/views";
import { ipcError } from "../Modal";

/** « Orion a changé la liste : 1 ajoutée, 2 cochées », « Orion a mis cette vue à jour ». */
export function changeSentence(change: Change, list: boolean): string {
  const what = changeText(change);
  return list && what ? `${change.name} a changé la liste : ${what}` : `${change.name} a mis cette vue à jour`;
}

/**
 * Sous une vue qu'un agent vient de changer (ticket 27) : ce qu'il a fait, et **Annuler**. Elle reste tant qu'on ne
 * l'a pas vue ici (quelques secondes à l'écran, l'app au premier plan) ; ensuite, Annuler reste dans le menu « … ».
 */
export function ChangeBar({ viewId, change, list }: { viewId: string; change: Change; list: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  useSeenWhenShown(ref, change.fresh, () => markSeen(viewId, change.at));
  return (
    <div ref={ref} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
      <Sparkles size={13} className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 text-muted">{changeSentence(change, list)}</span>
      {change.canUndo && (
        <button type="button" onClick={() => void undoView(viewId).catch((e) => setError(ipcError(e)))} className="flex items-center gap-1 font-medium text-accent">
          <Undo2 size={12} /> Annuler
        </button>
      )}
      {error && <p className="w-full text-danger">{error}</p>}
    </div>
  );
}

/**
 * À côté de « Liste mise à jour · Courses », sous la réponse qui l'a changée : Annuler, puis « Annulé ». Rien sous une
 * réponse plus ancienne, ni quand tout a été retouché depuis.
 */
export function ChangeUndo({ viewId, change }: { viewId: string; change: Change }) {
  const [error, setError] = useState<string | null>(null);
  if (change.undone) return <span className="text-[12px] text-faint">Annulé</span>;
  if (!change.canUndo) return null;
  return (
    <>
      <button type="button" onClick={() => void undoView(viewId).catch((e) => setError(ipcError(e)))} className="flex items-center gap-1 text-[13px] font-medium text-accent">
        <Undo2 size={13} /> Annuler
      </button>
      {error && <span className="text-[12px] text-danger">{error}</span>}
    </>
  );
}
