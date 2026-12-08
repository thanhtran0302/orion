import { Loader2, Sparkles } from "lucide-react";
import { useState } from "react";
import type { Agent } from "@shared/types";
import { setupOffer } from "@shared/setup";
import { AgentAvatar } from "./AgentAvatar";
import { ipcError } from "./Modal";

/**
 * « Configure-moi » (ticket 18, shared/setup.ts) : la conversation vide d'un agent qui n'a qu'un prénom. Un appui, et
 * il répond tout de suite (sa phrase est écrite à l'avance), puis pose ses questions. Rien d'autre ne se fait seul.
 */
export function SetupOffer({ agent, conversationId }: { agent: Agent; conversationId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await window.orion.chat.setup(conversationId);
    } catch (e) {
      setError(ipcError(e));
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col items-center justify-center-safe px-6 pb-16 text-center">
      <AgentAvatar agent={agent} size={84} />
      <h2 className="display mt-5 text-[24px] font-semibold">{agent.name}</h2>
      <div className="mt-5 w-full rounded-2xl border border-border bg-surface p-4 text-left">
        <p className="text-[15px]">{setupOffer(agent.name)}</p>
        <button onClick={() => void start()} disabled={busy} className="send-button mt-3 flex items-center gap-1.5 rounded-xl px-4 py-2 text-[14px] font-medium disabled:opacity-50">
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
          Configure-moi
        </button>
        {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
      </div>
      <p className="mt-3 text-[13px] text-muted">Ou écris-lui directement.</p>
    </div>
  );
}
