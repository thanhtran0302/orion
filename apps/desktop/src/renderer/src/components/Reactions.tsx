import { SmilePlus } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ChatMessage } from "@shared/types";
import { REACTIONS, autoReaction, userReaction } from "@shared/reactions";
import { useAgent } from "../lib/agents";
import { haptic } from "../lib/gestures";
import { isIOS } from "../lib/platform";
import { AgentAvatar } from "./AgentAvatar";
import { ipcError } from "./Modal";

/**
 * Les réactions (shared/reactions.ts) : un emoji sur la réponse d'un agent, sans rien écrire. Rien ne part à l'agent
 * sur le moment : il l'apprend avec ton message suivant. Fourni par la conversation : poser (ou retirer, null) ta
 * réaction sur un message.
 */
export const ReactContext = createContext<((messageId: string, emoji: string | null) => void) | null>(null);

/** Les emojis à poser, la tienne surlignée ; la toucher de nouveau la retire. */
export function ReactionPicker({ message, onDone, className = "" }: { message: ChatMessage; onDone?: () => void; className?: string }) {
  const react = useContext(ReactContext);
  const current = userReaction(message)?.emoji;
  if (!react) return null;
  return (
    <div role="group" aria-label="Réagir" className={`flex items-center gap-0.5 ${className}`}>
      {REACTIONS.map((emoji) => (
        <button
          key={emoji}
          onClick={() => {
            react(message.id, emoji === current ? null : emoji);
            haptic("selection");
            onDone?.();
          }}
          aria-pressed={emoji === current}
          aria-label={emoji === current ? `Retirer ${emoji}` : `Réagir ${emoji}`}
          className={`touch-target flex size-8 items-center justify-center rounded-full text-[17px] leading-none transition-transform hover:scale-110 hover:bg-hover phone:size-11 phone:text-[24px] ${emoji === current ? "bg-warm-soft" : ""}`}
        >
          {emoji}
        </button>
      ))}
    </div>
  );
}

const DOWN = isIOS ? "pointerdown" : "mousedown";

/** À côté d'une réponse, au survol : « Réagir » ouvre les emojis au-dessus du bouton. */
export function ReactButton({ message, className }: { message: ChatMessage; className: string }) {
  const react = useContext(ReactContext);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    // iPad : un appui à côté ne déclenche pas toujours `mousedown` (comme dans Menu.tsx).
    window.addEventListener(DOWN, onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(DOWN, onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  if (!react) return null;
  return (
    <div ref={box} className="relative">
      <button onClick={() => setOpen((v) => !v)} className={className} aria-label="Réagir à ce message" aria-expanded={open} title="Réagir">
        <SmilePlus size={15} />
      </button>
      {open && <ReactionPicker message={message} onDone={() => setOpen(false)} className="fade-in absolute right-0 bottom-full z-20 mb-1 rounded-full bg-surface p-1 shadow-pop" />}
    </div>
  );
}

/** Sous la réponse d'un agent : ta réaction. La toucher la retire. */
export function UserReaction({ message, className = "" }: { message: ChatMessage; className?: string }) {
  const react = useContext(ReactContext);
  const reaction = userReaction(message);
  if (!reaction) return null;
  return (
    <div className={className}>
      <button
        onClick={() => react?.(message.id, null)}
        disabled={!react}
        className="inline-flex items-center rounded-full bg-warm-soft px-2 py-0.5 text-[15px] leading-tight transition-opacity hover:opacity-75"
        aria-label={`Ta réaction ${reaction.emoji}, la retirer`}
        title="Ta réaction · touche pour la retirer. L'agent l'apprendra avec ton prochain message."
      >
        {reaction.emoji}
      </button>
    </div>
  );
}

/**
 * Sous ton message : la réaction d'un agent. Il a réagi au lieu de répondre (`auto`) : ton message n'appelait pas de
 * réponse, il le lira avec le suivant. « Lui faire répondre », tant que rien ne l'a suivi.
 */
export function AgentReaction({ message, onAnswer }: { message: ChatMessage; onAnswer?: () => Promise<void> }) {
  const reaction = message.reactions?.find((r) => r.from === "agent");
  const agent = useAgent(reaction?.agentId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!reaction) return null;
  const name = agent?.name ?? "Orion";
  const auto = autoReaction(message) === reaction;
  return (
    <div className="mr-2 flex max-w-[75%] flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 text-[11px] text-faint">
      <span
        className="inline-flex items-center gap-1 rounded-full bg-accent-soft py-0.5 pr-2 pl-0.5 text-[15px] leading-tight"
        title={auto ? `Ton message n'appelait pas de réponse : ${name} n'a pas eu à travailler. Il le lira avec ton prochain message.` : `${name} a réagi`}
      >
        <AgentAvatar agent={agent} size={16} />
        {reaction.emoji}
      </span>
      {auto && onAnswer && (
        <button
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await onAnswer();
            } catch (e) {
              setError(ipcError(e));
            } finally {
              setBusy(false);
            }
          }}
          disabled={busy}
          className="font-medium text-muted hover:text-text disabled:opacity-40"
        >
          Lui faire répondre
        </button>
      )}
      {error && <span className="text-danger">{error}</span>}
    </div>
  );
}
