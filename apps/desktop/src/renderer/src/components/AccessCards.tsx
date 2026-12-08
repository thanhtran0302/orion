import { BookOpen, Check, Hourglass, PencilLine, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { AccessChoice, AccessRequest } from "@shared/types";
import { accessButtons, accessDone, accessTitle, accessWhere, fieldText } from "@shared/trust";
import { useTrust } from "../lib/trust";
import { ipcError, Modal } from "./Modal";

/**
 * Les cartes de lecture et de modification (ticket 7 ; apps/sync/src/access.ts) : ce qu'un agent veut lire ou changer
 * dans tes applications, quand son niveau ne le laisse pas faire seul. Sous la réponse qui le demande (`AccessCards`),
 * ou dans une fenêtre quand on ne sait pas qui le demande (`AccessPrompt`). L'agent attend ta réponse ; une carte
 * réglée reste en une ligne.
 */
export function AccessCards({ messageId, className = "" }: { messageId: string; className?: string }) {
  const mine = useTrust().requests.filter((r) => r.messageId === messageId);
  if (mine.length === 0) return null;
  return (
    <div className={`space-y-2 ${className}`}>
      {mine.map((r) => (r.state === "pending" ? <AccessCard key={r.id} request={r} /> : <AccessLine key={r.id} request={r} />))}
    </div>
  );
}

function AccessLine({ request }: { request: AccessRequest }) {
  const ok = request.state === "allowed";
  return (
    <p className={`flex items-center gap-1.5 text-[12px] ${ok ? "text-muted" : "text-faint"}`} data-access-line={request.state}>
      {ok ? <Check size={13} className="shrink-0 text-ok" /> : request.state === "expired" ? <Hourglass size={12} className="shrink-0" /> : <X size={12} className="shrink-0" />}
      <span>
        {accessDone(request)} · {request.summary.charAt(0).toUpperCase() + request.summary.slice(1)} ({accessWhere(request)})
      </span>
    </p>
  );
}

export function AccessCard({ request }: { request: AccessRequest }) {
  const [busy, setBusy] = useState<AccessChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, Math.floor((request.holdUntil - now) / 60_000));
  const answer = async (choice: AccessChoice) => {
    setBusy(choice);
    setError(null);
    try {
      await window.orion.trust.answer(request.id, choice);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };
  const Icon = request.kind === "read" ? BookOpen : PencilLine;
  const buttons = accessButtons(request);
  return (
    <div className="max-w-[85%] rounded-[22px] border border-border bg-surface p-4 shadow-soft phone:max-w-full" data-access-card={request.kind}>
      <p className="flex items-center gap-2 text-[15px] font-semibold">
        <Icon size={16} className="shrink-0 text-accent" /> {accessTitle(request)}
      </p>
      <p className="mt-0.5 text-[13px] text-muted">{accessWhere(request)}</p>
      {request.actions.some((a) => a.fields.length > 0 || request.actions.length > 1) && (
        <div className="mt-2 space-y-1.5 rounded-xl bg-field px-3 py-2 text-[13px]">
          {request.actions.map((a, i) => (
            <div key={i}>
              {request.actions.length > 1 && <p className="font-medium">{a.label}</p>}
              {a.fields.map((f) => (
                <p key={f.label} className="text-muted">
                  <span className="text-faint">{f.label} : </span>
                  <span className="selectable text-text">{fieldText(f.value)}</span>
                </p>
              ))}
            </div>
          ))}
        </div>
      )}
      <div className="mt-3 space-y-0.5">
        {buttons.map((b) => (
          <button
            key={b.choice}
            disabled={busy !== null}
            onClick={() => void answer(b.choice)}
            className={`flex w-full items-center rounded-xl px-2.5 py-2 text-left text-[14px] hover:bg-hover disabled:opacity-50 ${b.choice === "deny" ? "text-danger" : ""} ${b === buttons[0] ? "font-medium" : ""}`}
          >
            {busy === b.choice ? "One moment…" : b.label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[12px] text-muted">{left > 0 ? `${request.agentName ?? "Your agent"} is waiting for your answer for ${left} more min.` : `${request.agentName ?? "Your agent"} is waiting for your answer, less than a minute left.`}</p>
      {error && <p className="mt-2 text-[12px] text-danger">{error}</p>}
    </div>
  );
}

/** Les cartes qu'aucune réponse n'accueille (une routine, plusieurs agents à la fois) : dans une fenêtre, d'elle-même. */
export function useOrphanRequests(): AccessRequest[] {
  return useTrust().requests.filter((r) => r.state === "pending" && !r.messageId);
}

export function AccessPrompt({ requests, onClose }: { requests: AccessRequest[]; onClose: () => void }) {
  useEffect(() => {
    if (requests.length === 0) onClose();
  }, [requests.length, onClose]);
  if (requests.length === 0) return null;
  return (
    <Modal title="Before it acts" subtitle="Your agent is waiting for your answer to continue." onClose={onClose} width="max-w-lg">
      <div className="mt-4 space-y-3">
        {requests.map((r) => (
          <AccessCard key={r.id} request={r} />
        ))}
      </div>
    </Modal>
  );
}
