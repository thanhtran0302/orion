import { Laptop } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { MacChoice, MacRequest, MacState } from "@shared/types";
import { ipcError } from "./Modal";

/** Pourquoi la commande attend ton feu vert, en une phrase. */
const WHY: Record<MacRequest["why"], string> = {
  écriture: "Elle modifie quelque chose sur ton Mac.",
  sensible: "Elle touche à des fichiers sensibles (clés, mots de passe, jetons…), même si elle ne fait que lire.",
  complexe: "Orion ne sait pas dire à coup sûr ce qu'elle fait.",
  "tout demander": "Tu as choisi de valider chaque commande.",
};

/**
 * Une commande d'agent qui attend ton feu vert sur ce Mac (main/mac.ts) : la carte reste au-dessus de tout, quelle que
 * soit la conversation ouverte, jusqu'à ta réponse ou la fin des 5 minutes. La commande s'affiche telle quelle.
 */
export function MacApproval({ onOpenConversation }: { onOpenConversation: (id: string) => void }) {
  const [pending, setPending] = useState<MacRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  // La commande suivante prend la place de celle qu'on vient d'autoriser, ses boutons au même endroit : un double-clic
  // l'autoriserait sans qu'on l'ait lue. Ses boutons attendent un instant, et l'erreur de la précédente s'efface.
  const shownAt = useRef(0);
  const shownId = pending[0]?.id;
  useEffect(() => {
    shownAt.current = Date.now();
    setError(null);
  }, [shownId]);

  useEffect(() => {
    void window.orion.mac.state().then((s) => setPending(s.pending));
    const off = window.orion.onMac((s: MacState) => setPending(s.pending));
    const timer = setInterval(() => tick((n) => n + 1), 15_000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, []);

  const request = pending[0];
  if (!request) return null;

  const answer = async (choice: MacChoice) => {
    if (busy || Date.now() - shownAt.current < 600) return;
    setBusy(true);
    setError(null);
    try {
      await window.orion.mac.answer(request.id, choice);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const minutes = Math.max(1, Math.ceil((request.expiresAt - Date.now()) / 60_000));
  const rules = request.rules.map((r) => `« ${r} »`).join(", ");
  const options: { key: string; choice: MacChoice; label: string }[] = [
    { key: "A", choice: "once", label: "Autoriser une fois" },
    ...(request.rules.length ? [{ key: "B", choice: "always" as const, label: `Toujours autoriser ${rules}` }] : []),
    { key: request.rules.length ? "C" : "B", choice: "deny", label: "Refuser" },
  ];

  return (
    <div className="pointer-events-none fixed inset-x-0 top-[72px] z-50 flex justify-center px-4">
      <div role="alertdialog" aria-label="Feu vert pour une commande sur ce Mac" className="pointer-events-auto fade-in w-full max-w-[560px] rounded-2xl bg-surface p-4 shadow-pop">
        <p className="flex items-center gap-2 text-[15px] font-semibold">
          <Laptop size={16} className="shrink-0 text-muted" />
          {request.agent?.name ?? "Un agent"} veut agir sur ton Mac
        </p>
        {request.reason && <p className="mt-1 text-[13px]">{request.reason}</p>}
        <p className="mt-1 text-[13px] text-muted">{WHY[request.why]}</p>
        <pre className="selectable mt-2.5 max-h-48 overflow-auto rounded-xl bg-field p-2.5 font-mono text-xs whitespace-pre-wrap">{request.command}</pre>
        <p className="mt-1.5 text-[12px] text-faint">Dans {request.cwd ?? "ton dossier personnel"}, avec tes droits.</p>
        {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
        <div className="mt-2 space-y-0.5">
          {options.map((o) => (
            <button
              key={o.key}
              onClick={() => void answer(o.choice)}
              disabled={busy}
              className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left text-[14px] hover:bg-hover ${o.choice === "deny" ? "text-danger" : ""}`}
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border text-[11px] font-medium text-muted">{o.key}</span>
              {o.label}
            </button>
          ))}
        </div>
        <p className="mt-2 flex items-center gap-2 text-[12px] text-faint">
          Sans réponse, refusée dans {minutes} min{pending.length > 1 ? ` · ${pending.length - 1} autre${pending.length > 2 ? "s" : ""} en attente` : ""}
          {request.agent && (
            <button onClick={() => onOpenConversation(request.agent!.conversationId)} className="ml-auto text-accent hover:underline">
              Ouvrir la conversation
            </button>
          )}
        </p>
      </div>
    </div>
  );
}
