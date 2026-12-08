import { useState } from "react";
import type { Conversation, GroupInput, GroupMode } from "@shared/types";
import { useAgents } from "../lib/agents";
import { AgentAvatar } from "./AgentAvatar";
import { LibraryPanel } from "./LibraryPanel";
import { Modal, inputClass, fieldClass, ipcError, labelClass } from "./Modal";
import { TeamShare } from "./TeamShare";

type Props = {
  group?: Conversation;
  onClose: () => void;
  onSaved: (group: Conversation) => void;
  onRemoved?: (group: Conversation) => void;
  /** L'onglet ouvert d'abord (« Bibliothèque du groupe », dans le menu de la conversation). */
  initialTab?: GroupTab;
  /** Bibliothèque : « Ouvrir la conversation à cet endroit ». */
  onOpenAt?: (conversationId: string, messageId: string) => void;
};

/** Un groupe existant : ses réglages, et sa bibliothèque (ce que ses agents t'y ont donné, ticket 48). */
export type GroupTab = "settings" | "library";
const TABS: { id: GroupTab; label: string }[] = [
  { id: "settings", label: "Réglages" },
  { id: "library", label: "Bibliothèque" },
];

const MODES: { value: GroupMode; title: string; hint: string }[] = [
  { value: "round", title: "Libre", hint: "Le groupe décide qui te répond : un seul, quelques-uns ou tous, selon la question." },
  { value: "mentions", title: "Sur mention", hint: "Seuls les membres que tu @mentionnes répondent (sinon, Orion)." },
];

/** Créer ou modifier un groupe : nom, membres, règles de parole ; pour un groupe existant, aussi sa bibliothèque. */
export function GroupDialog({ group, onClose, onSaved, onRemoved, initialTab, onOpenAt }: Props) {
  const agents = useAgents();
  const [input, setInput] = useState<GroupInput>({
    name: group?.title ?? "",
    agentIds: group?.agentIds ?? agents.slice(0, 3).map((a) => a.id),
    mode: group?.mode ?? "round",
    maxTurns: group?.maxTurns ?? 6,
    brief: group?.brief ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<GroupTab>(group && initialTab === "library" ? "library" : "settings");
  const [sharing, setSharing] = useState(false);
  const set = (patch: Partial<GroupInput>) => setInput((i) => ({ ...i, ...patch }));
  const toggle = (id: string) =>
    set({ agentIds: input.agentIds.includes(id) ? input.agentIds.filter((x) => x !== id) : [...input.agentIds, id] });

  // « Partager l'équipe… » (ticket 18) : le groupe tel qu'il est enregistré, en un fichier.
  if (group && sharing) return <TeamShare group={group} onBack={() => setSharing(false)} onClose={onClose} />;

  return (
    <Modal
      title={group ? `Modifier ${group.title}` : "Créer un groupe"}
      subtitle="Les agents d'un groupe se parlent entre eux pour avancer sur ta demande."
      onClose={onClose}
      width={tab === "library" ? "max-w-2xl" : undefined}
    >
      {group && (
        <div className="mt-4 flex gap-1 border-b border-border" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`-mb-px border-b-2 px-3 py-2 text-[13px] font-medium ${tab === t.id ? "border-text text-text" : "border-transparent text-muted hover:text-text"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      {group && tab === "library" ? (
        <>
          <LibraryPanel owner={{ groupId: group.id }} onOpenAt={onOpenAt} />
          <div className="mt-6 flex">
            <button onClick={onClose} className="ml-auto rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover">
              Fermer
            </button>
          </div>
        </>
      ) : (
      <>
      <label className={labelClass} htmlFor="group-name">Nom du groupe</label>
      <input id="group-name" value={input.name} onChange={(e) => set({ name: e.target.value })} placeholder="Équipe paperasse" maxLength={40} className={inputClass} autoFocus />

      <p className={labelClass}>Membres</p>
      {agents.length < 2 && <p className="mt-1.5 text-[13px] text-muted">Crée d'abord au moins un autre agent qu'Orion.</p>}
      <ul className="mt-2 space-y-1">
        {agents.map((agent) => (
          <li key={agent.id}>
            <label className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-hover">
              <input type="checkbox" checked={input.agentIds.includes(agent.id)} onChange={() => toggle(agent.id)} className="size-4 accent-[var(--accent)]" />
              <AgentAvatar agent={agent} size={26} />
              <span className="min-w-0">
                <span className="block text-[13px] font-medium">{agent.name}</span>
                <span className="block truncate text-xs text-muted">{agent.master ? "Agent maître" : agent.role}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>

      <p className={labelClass}>Qui répond ?</p>
      <div className="mt-2 grid gap-2">
        {MODES.map((m) => (
          <label key={m.value} className={`flex cursor-pointer gap-3 rounded-xl border p-3 ${input.mode === m.value ? "border-accent bg-accent-soft" : "border-border hover:bg-hover"}`}>
            <input type="radio" name="mode" checked={input.mode === m.value} onChange={() => set({ mode: m.value })} className="mt-0.5 accent-[var(--accent)]" />
            <span>
              <span className="block text-[13px] font-medium">{m.title}</span>
              <span className="block text-xs text-muted">{m.hint}</span>
            </span>
          </label>
        ))}
      </div>

      <label className={labelClass} htmlFor="group-turns">Réponses d'agents par message, au maximum</label>
      <select id="group-turns" value={input.maxTurns} onChange={(e) => set({ maxTurns: Number(e.target.value) })} className={inputClass}>
        {[3, 6, 10].map((n) => (
          <option key={n} value={n}>{n}</option>
        ))}
      </select>

      <label className={labelClass} htmlFor="group-brief">Consignes partagées (facultatif)</label>
      <textarea
        id="group-brief"
        value={input.brief}
        onChange={(e) => set({ brief: e.target.value })}
        rows={3}
        maxLength={4000}
        placeholder="Ce que tous les membres doivent savoir ou respecter dans ce groupe."
        className={fieldClass("resize-none")}
      />

      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {group && onRemoved && (
          <button
            onClick={async () => {
              if (!confirm(`Supprimer le groupe « ${group.title} » et sa discussion ?`)) return;
              await window.orion.conversations.remove(group.id);
              onRemoved(group);
            }}
            className="rounded-full px-3 py-2 text-[13px] font-medium text-danger hover:bg-hover"
          >
            Supprimer
          </button>
        )}
        {group && (
          <button onClick={() => setSharing(true)} className="rounded-full px-3 py-2 text-[13px] font-medium text-muted hover:bg-hover hover:text-text">
            Partager l'équipe…
          </button>
        )}
        <button onClick={onClose} className="ml-auto rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover">
          Annuler
        </button>
        <button
          disabled={!input.name.trim() || input.agentIds.length < 2 || saving}
          onClick={async () => {
            setSaving(true);
            setError(null);
            try {
              onSaved(group ? await window.orion.groups.update(group.id, input) : await window.orion.groups.create(input));
            } catch (e) {
              setError(ipcError(e));
            } finally {
              setSaving(false);
            }
          }}
          className="send-button rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40"
        >
          {group ? "Enregistrer" : "Créer le groupe"}
        </button>
      </div>
      </>
      )}
    </Modal>
  );
}
