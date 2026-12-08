import { Pin, PinOff } from "lucide-react";
import { useEffect, useState } from "react";
import { shortSummary } from "@shared/views";
import { useChange, useItems, usePinnedView } from "../../lib/views";
import { Modal } from "../Modal";
import { ChangeBar } from "./Change";
import { ListBody } from "./List";
import { ViewBlockFor } from "./ViewBlock";

/**
 * La vue épinglée d'une conversation (ticket 27) : une bande fine en haut, qui l'ouvre en grand. Une seule par
 * conversation (src/main/views.ts, pinView).
 */
export function PinnedBand({ conversationId }: { conversationId: string | null }) {
  const view = usePinnedView(conversationId);
  const items = useItems(view?.id);
  const [open, setOpen] = useState(false);
  // Autre conversation (⌘N, une notification touchée) : la vue ouverte en grand se ferme, au lieu d'ouvrir d'elle-même
  // celle de la nouvelle conversation, ou d'une suivante.
  useEffect(() => setOpen(false), [conversationId]);
  const change = useChange(view?.id);
  if (!view) return null;
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-surface px-4 py-1.5 text-[13px]">
        <Pin size={13} className="shrink-0 text-accent" />
        <button type="button" onClick={() => setOpen(true)} className="min-w-0 flex-1 truncate text-left font-medium hover:text-accent">
          {view.title || "La vue épinglée"}
        </button>
        <span className="shrink-0 text-[12px] text-muted">{shortSummary(view, items)}</span>
        <button type="button" onClick={() => void window.orion.views.pin(view.id, false)} aria-label="Désépingler" className="rounded-md p-1 text-faint hover:bg-hover">
          <PinOff size={13} />
        </button>
      </div>
      {open && (
        <Modal title={view.title || "La vue"} subtitle={shortSummary(view, items)} onClose={() => setOpen(false)} width="max-w-3xl">
          <div className="max-h-[75vh] overflow-y-auto pb-2">
            {view.type === "list" ? <ListBody view={view} items={items} live large conversationId={conversationId} /> : <ViewBlockFor view={view} conversationId={conversationId} />}
          </div>
          {change?.fresh && (
            <div className="mt-1 border-t border-border pt-2.5">
              <ChangeBar viewId={view.id} change={change} list={view.type === "list"} />
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
