import { Mail, MessageCircle, Pause, Play, Webhook, Zap } from "lucide-react";
import { useState } from "react";
import type { ChatMessage } from "@shared/types";
import { useRoutine, useRoutines } from "../lib/routines";
import { ipcError } from "./Modal";

/**
 * Les lignes d'une routine sur événement (ticket 49, apps/sync/src/triggers.ts), discrètes, entre les bulles :
 * - au-dessus d'un passage, ce qui l'a lancé : « Un mail de ecole.fr est arrivé (« Sortie du 14 novembre », 9 h 12) » ;
 * - « déjà passée 4 fois cette heure-ci… », « le plafond du jour… » (`limited`), sans bouton ;
 * - « J'ai mis … en pause » (`paused`), avec Reprendre et Voir la routine.
 */
export function FiredLine({ fired }: { fired: NonNullable<ChatMessage["fired"]> }) {
  const Icon = fired.kind === "mail" ? Mail : fired.kind === "message" ? MessageCircle : fired.kind === "hook" ? Webhook : Zap;
  return (
    <p className="flex items-center justify-center gap-1.5 px-6 text-center text-[12px] text-muted">
      <Icon size={12} className="shrink-0" />
      {fired.text}
    </p>
  );
}

export function RoutineLine({ message }: { message: ChatMessage }) {
  const key = message.reminder?.key;
  const routine = useRoutine(key);
  const { openPage, available } = useRoutines();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paused = message.reminder?.outcome === "paused";
  const resume = async () => {
    if (!key) return;
    setBusy(true);
    setError(null);
    try {
      await window.orion.routines.resume(key);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fade-in flex flex-col items-center gap-1 px-6 text-center text-[12px] text-muted">
      <p className="flex items-center justify-center gap-1.5">
        {paused ? <Pause size={12} className="shrink-0" /> : <Zap size={12} className="shrink-0" />}
        {message.text}
      </p>
      {paused && routine && available && (
        <p className="flex gap-1">
          {routine.state === "paused" && (
            <button onClick={() => void resume()} disabled={busy} className="flex items-center gap-1 rounded-full px-2 py-0.5 font-medium hover:bg-hover hover:text-text disabled:opacity-40">
              <Play size={11} /> Reprendre
            </button>
          )}
          <button onClick={() => openPage(routine.key)} className="rounded-full px-2 py-0.5 font-medium hover:bg-hover hover:text-text">
            Voir la routine
          </button>
        </p>
      )}
      {error && <p className="text-danger">{error}</p>}
    </div>
  );
}
