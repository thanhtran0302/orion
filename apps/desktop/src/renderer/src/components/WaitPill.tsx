import { ChevronDown, Hourglass } from "lucide-react";
import { useEffect, useState } from "react";
import type { ChatMessage } from "@shared/types";
import { openWaitsOf, waitDetail, waitsCount, waitsLabel, type OpenWait } from "@shared/waits";
import { useAgents } from "../lib/agents";
import { flashMessage } from "../lib/flash";
import { ipcError } from "./Modal";

/**
 * Au-dessus du champ de saisie (ticket 12) : ce que les agents de cette conversation attendent encore, un mail ou une
 * date. Repliée, une petite pastille : « J'attends : la réponse d'Hexa », ou « 2 attentes en cours ». Un toucher déplie
 * la liste : ce qui est attendu, de qui, jusqu'à quand, « Voir le message » qui l'a posée, et « Arrêter » (le même chemin
 * que la croix du brief et « Annuler » sous la réponse), avec une confirmation. Elle disparaît quand plus rien n'est
 * attendu. L'état vient des réponses elles-mêmes (`waits`, écrit par le service, apps/sync/src/waits.ts) : rien sans lui.
 */
export function WaitPill({ conversationId, messages, isGroup }: { conversationId: string; messages: ChatMessage[]; isGroup: boolean }) {
  const agents = useAgents();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [conversationId]);
  const waits = openWaitsOf(messages);
  if (waits.length === 0) return null;
  const nameOf = (w: OpenWait) => (w.agentId ? agents.find((a) => a.id === w.agentId)?.name : undefined) ?? "Orion";
  return (
    <div className="mx-auto w-full max-w-[820px] px-6 pb-2 phone:px-3">
      {open ? (
        <div className="fade-in overflow-hidden rounded-2xl border border-border bg-surface">
          <button onClick={() => setOpen(false)} aria-expanded="true" className="flex w-full items-center gap-1.5 px-3 py-2 text-[12px] text-muted hover:text-text">
            <Hourglass size={13} className="shrink-0 text-accent" />
            <span className="min-w-0 flex-1 truncate text-left">{waitsCount(waits.length)}</span>
            <ChevronDown size={14} className="shrink-0 rotate-180" />
          </button>
          <ul className="max-h-60 overflow-y-auto border-t border-border" aria-label="Ce qui est attendu">
            {waits.map((w) => (
              <WaitRow
                key={w.id}
                wait={w}
                conversationId={conversationId}
                name={nameOf(w)}
                isGroup={isGroup}
                onShow={() => {
                  setOpen(false);
                  flashMessage(w.messageId);
                }}
              />
            ))}
          </ul>
        </div>
      ) : (
        <button
          onClick={() => setOpen(true)}
          aria-expanded="false"
          title="Voir ce qui est attendu"
          className="fade-in flex max-w-full items-center gap-1.5 rounded-full bg-field py-1 pr-2 pl-2.5 text-[12px] text-muted hover:bg-hover hover:text-text"
        >
          <Hourglass size={13} className="shrink-0 text-accent" />
          <span className="min-w-0 truncate">{waitsLabel(waits)}</span>
          <ChevronDown size={13} className="shrink-0" />
        </button>
      )}
    </div>
  );
}

/** Une attente de la liste : « Arrêter » demande d'abord, puisque l'agent ne reprendra plus la demande tout seul. */
function WaitRow({ wait: w, conversationId, name, isGroup, onShow }: { wait: OpenWait; conversationId: string; name: string; isGroup: boolean; onShow: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      await window.orion.chat.cancelWait(w.id, conversationId);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="border-t border-border px-3 py-2 first:border-t-0">
      <p className="text-[13px] leading-snug">{w.what}</p>
      {confirming ? (
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
          <span className="text-muted">Ne plus attendre ? {name} ne reprendra pas ta demande tout seul.</span>
          <span className="ml-auto flex shrink-0 gap-3">
            <button onClick={() => void stop()} disabled={busy} className="touch-target font-medium text-danger hover:underline disabled:opacity-40">
              {busy ? "Un instant…" : "Ne plus attendre"}
            </button>
            <button onClick={() => setConfirming(false)} disabled={busy} className="touch-target font-medium text-muted hover:text-text disabled:opacity-40">
              Garder
            </button>
          </span>
        </div>
      ) : (
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
          <span className="min-w-0 text-muted">{waitDetail(w, Date.now(), isGroup ? name : undefined)}</span>
          <span className="ml-auto flex shrink-0 gap-3">
            <button onClick={onShow} className="touch-target font-medium text-muted hover:text-text">
              Voir le message
            </button>
            <button onClick={() => setConfirming(true)} className="touch-target font-medium text-muted hover:text-text">
              Arrêter
            </button>
          </span>
        </div>
      )}
      {error && <p className="mt-1 text-[12px] text-danger">{error}</p>}
    </li>
  );
}
