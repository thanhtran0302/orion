import { Check, ShieldCheck } from "lucide-react";
import { useState } from "react";
import type { Agent, Conversation, TrustLevel } from "@shared/types";
import { MASTER_ID } from "@shared/types";
import { agentTrust, effectiveTrust, fullConfirm, TRUST, TRUST_LEVELS, trustValue, workingNote } from "@shared/trust";
import { useAgents } from "../lib/agents";
import { useTrust } from "../lib/trust";
import { Menu } from "./Menu";
import { ipcError, Modal } from "./Modal";
import { thatName } from "@shared/text";

/**
 * Les niveaux de confiance (ticket 7) : ce qu'un agent peut faire sans te demander. Les quatre choix et leur phrase
 * (`TrustChoices`), dans la fiche de l'agent et pour une conversation (avec « Comme dans sa fiche ») ; « Me laisser
 * faire » demande une confirmation. Sur le Mac, une pastille dans l'en-tête de la conversation (`TrustPill`) ; sur
 * iPhone, « Ce qu'il peut faire seul » dans le menu de la conversation (`TrustDialog`). Pendant qu'il travaille, le
 * choix compte dès sa prochaine action.
 */

type Choice = TrustLevel | "inherit";

export function TrustChoices({ value, name, inherit, working, onChange }: { value: Choice; name: string; inherit?: TrustLevel; working?: boolean; onChange: (value: Choice) => void | Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Un choix dans la liste : « Me laisser faire » ouvre seulement la confirmation. Seul son bouton « Oui » le donne
  // (`apply`) : un double-clic sur la ligne ne passe plus par-dessus la question.
  const pick = (next: Choice) => {
    if (next === value || busy) return;
    if (next === "full") return setConfirming(true);
    void apply(next);
  };
  const apply = async (next: Choice) => {
    setConfirming(false);
    setBusy(true);
    setError(null);
    try {
      await onChange(next);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const confirm = fullConfirm(name);
  const options: Choice[] = inherit ? ["inherit", ...TRUST_LEVELS] : [...TRUST_LEVELS];
  return (
    <div className={busy ? "pointer-events-none opacity-60" : undefined}>
      <div className="space-y-1" role="radiogroup" aria-label={`Ce ${thatName(name)} peut faire sans te demander`}>
        {options.map((option) => {
          const checked = option === value;
          const title = option === "inherit" ? "Comme dans sa fiche" : TRUST[option].name;
          const phrase = option === "inherit" ? `${TRUST[inherit!].name}.` : TRUST[option].phrase;
          return (
            <button
              key={option}
              role="radio"
              aria-checked={checked}
              onClick={() => pick(option)}
              className={`flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left ${checked ? "bg-selected" : "hover:bg-hover"}`}
            >
              <span className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border ${checked ? "border-accent bg-accent text-white" : "border-border"}`}>{checked && <Check size={11} strokeWidth={3} />}</span>
              <span className="min-w-0">
                <span className="block text-[14px] font-medium">{title}</span>
                <span className="mt-0.5 block text-[12px] leading-snug text-muted">{phrase}</span>
              </span>
            </button>
          );
        })}
      </div>
      {confirming && (
        <div role="alertdialog" aria-label={confirm.title} className="mt-3 rounded-xl border border-border bg-field p-3">
          <p className="text-[14px] font-medium">{confirm.title}</p>
          <p className="mt-1 text-[12px] leading-relaxed text-muted">{confirm.text}</p>
          <div className="mt-2.5 flex gap-2">
            <button onClick={() => void apply("full")} disabled={busy} className="send-button rounded-full px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50">
              {confirm.yes}
            </button>
            <button onClick={() => setConfirming(false)} className="rounded-full bg-surface px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
              Annuler
            </button>
          </div>
        </div>
      )}
      {working && <p className="mt-2 px-1 text-[12px] text-muted">{workingNote(name)}</p>}
      {error && <p className="mt-2 px-1 text-[12px] text-danger">{error}</p>}
    </div>
  );
}

/** Le niveau d'une conversation, et celui de sa fiche (un groupe : celui d'Orion, pour la phrase « Comme dans sa fiche »). */
function useConversationTrust(conversation: Conversation) {
  const agents = useAgents();
  const agent = agents.find((a) => a.id === (conversation.agentIds[0] ?? MASTER_ID)) ?? agents.find((a) => a.master);
  const own = trustValue(conversation.trust);
  const name = conversation.kind === "group" ? "le groupe" : (agent?.name ?? "Orion");
  return { own, agent, name, level: effectiveTrust(conversation, conversation.kind === "group" ? undefined : agent), inherit: agentTrust(conversation.kind === "group" ? undefined : agent) };
}

async function setConversation(conversation: Conversation, choice: Choice): Promise<void> {
  await window.orion.trust.setConversation(conversation.id, choice === "inherit" ? null : choice);
}

/** Sur le Mac : la pastille de l'en-tête (« Me demander », « Lire seul », « Envois », « Libre »), et son menu. */
export function TrustPill({ conversation, working }: { conversation: Conversation; working: boolean }) {
  const { available } = useTrust();
  const [open, setOpen] = useState(false);
  const t = useConversationTrust(conversation);
  if (!available) return null;
  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title="Ce qu'il peut faire sans te demander"
        className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium hover:bg-hover hover:text-text ${open ? "bg-selected text-text" : "text-muted"}`}
      >
        <ShieldCheck size={15} /> {TRUST[t.level].short}
      </button>
      {open && (
        <Menu onClose={() => setOpen(false)} className="top-10 right-0 w-[360px] p-2.5" label="Ce qu'il peut faire seul">
          <p className="px-1 pb-2 text-[13px] font-medium">{conversation.kind === "group" ? "Ce que les membres peuvent faire seuls, ici" : `Ce ${thatName(t.name)} peut faire seul, ici`}</p>
          <TrustChoices value={t.own ?? "inherit"} inherit={t.inherit} name={t.name} working={working} onChange={(c) => setConversation(conversation, c)} />
          <p className="mt-2 px-1 text-[11px] text-faint">Ce choix ne vaut que pour cette conversation.</p>
        </Menu>
      )}
    </div>
  );
}

/** Sur iPhone : « Ce qu'il peut faire seul », depuis le menu de la conversation. */
export function TrustDialog({ conversation, working, onClose }: { conversation: Conversation; working: boolean; onClose: () => void }) {
  const t = useConversationTrust(conversation);
  return (
    <Modal title="Ce qu'il peut faire seul" subtitle="Ce choix ne vaut que pour cette conversation." onClose={onClose}>
      <div className="mt-3">
        <TrustChoices value={t.own ?? "inherit"} inherit={t.inherit} name={t.name} working={working} onChange={(c) => setConversation(conversation, c)} />
      </div>
    </Modal>
  );
}

/** Dans la fiche d'un agent (Orion compris) : « Ce que {Agent} peut faire sans te demander ». */
export function AgentTrust({ agent, working }: { agent: Agent; working: boolean }) {
  const agents = useAgents();
  const current = agents.find((a) => a.id === agent.id) ?? agent;
  return (
    <>
      <p className="mt-4 text-[13px] font-medium">Ce {thatName(current.name)} peut faire sans te demander</p>
      <p className="mt-0.5 mb-2 text-[12px] text-muted">Partout, sauf dans une conversation où tu as choisi autre chose.</p>
      <TrustChoices value={agentTrust(current)} name={current.name} working={working} onChange={async (c) => void (c !== "inherit" && (await window.orion.trust.setAgent(current.id, c)))} />
    </>
  );
}
