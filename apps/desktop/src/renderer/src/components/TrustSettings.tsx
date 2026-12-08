import { ChevronRight, Download, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { Grant, JournalEntry } from "@shared/types";
import { MASTER_ID } from "@shared/types";
import { journalDays, journalDecision, journalLine, sinceDay } from "@shared/trust";
import { useAgents } from "../lib/agents";
import { isIOS } from "../lib/platform";
import { useTrust } from "../lib/trust";
import { fieldClass, ipcError, Modal } from "./Modal";

/**
 * Les niveaux de confiance dans les Réglages (ticket 7) : « Autorisations » (ce que tu as autorisé pour toujours, par
 * agent, avec « Retirer », qui vaut tout de suite sur tous tes appareils) et « Ce que tes agents ont fait » (le journal,
 * par jour, filtré par agent, exporté en tableur, effacé d'un toucher). Seulement si ton serveur les connaît.
 */
export function TrustSections() {
  const { available, grants } = useTrust();
  const [journal, setJournal] = useState(false);
  if (!available) return null;
  return (
    <>
      <GrantsSection grants={grants} />
      <Section title="Ce que tes agents ont fait">
        <Row label="Le journal" hint="Ce qu'ils ont lu, modifié et envoyé, et qui a décidé. Gardé un an sur ton serveur, jamais le texte de tes messages.">
          <button onClick={() => setJournal(true)} className="flex items-center gap-0.5 rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
            Voir <ChevronRight size={14} className="text-faint" />
          </button>
        </Row>
      </Section>
      {journal && <JournalDialog onClose={() => setJournal(false)} />}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-7">
      <h2 className="mb-2 px-1 section-label">{title}</h2>
      <div className="divide-y divide-border rounded-2xl border border-border bg-surface">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-4 py-3 phone:flex-wrap phone:gap-y-2.5">
      <div className="min-w-0 flex-1 phone:basis-[180px]">
        <p className="text-[14px] font-medium">{label}</p>
        {hint && <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------- Autorisations

function GrantsSection({ grants }: { grants: Grant[] }) {
  const agents = useAgents();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name ?? (id === MASTER_ID ? "Orion" : "Un agent supprimé");
  const byAgent = [...new Set(grants.map((g) => g.agentId))].map((agentId) => ({ agentId, list: grants.filter((g) => g.agentId === agentId) }));
  const remove = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await window.orion.trust.removeGrant(id);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Section title="Autorisations">
      {grants.length === 0 ? (
        <p className="px-4 py-3 text-[12px] leading-relaxed text-muted">Aucune pour l'instant. Elles se donnent sur les cartes de tes agents (« Toujours… »), et se retirent ici, sur tous tes appareils.</p>
      ) : (
        byAgent.map(({ agentId, list }) => (
          <div key={agentId} className="px-4 py-3">
            <p className="text-[14px] font-medium">{nameOf(agentId)}</p>
            <ul className="mt-1.5 space-y-1.5">
              {list.map((g) => (
                <li key={g.id} className="flex items-start gap-2 text-[13px]" data-grant={g.type}>
                  <div className="min-w-0 flex-1">
                    <p>
                      {g.label}
                      {g.scope === "conversation" && <span className="text-muted"> · dans une conversation</span>}
                      <span className="text-faint"> · {sinceDay(g.createdAt)}</span>
                    </p>
                    {g.type === "agent_command" && g.command && (
                      <details className="mt-0.5 text-[12px] text-muted">
                        <summary className="cursor-pointer select-none hover:text-text">Voir le détail</summary>
                        <pre className="selectable mt-1 max-h-32 overflow-auto rounded-lg bg-field p-2 font-mono text-[11px] whitespace-pre-wrap text-text">{g.command}</pre>
                      </details>
                    )}
                  </div>
                  <button onClick={() => void remove(g.id)} disabled={busy !== null} className="shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-medium text-danger hover:bg-hover disabled:opacity-40">
                    {busy === g.id ? "…" : "Retirer"}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
      {!isIOS && <p className="px-4 py-2.5 text-[12px] text-muted">Sur ce Mac : les « toujours » du terminal se retirent dans « Ce Mac », plus bas.</p>}
      {error && <p className="px-4 py-2 text-[13px] text-danger">{error}</p>}
    </Section>
  );
}

// ---------------------------------------------------------------- Le journal

const hour = (at: number) => new Date(at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const dayInput = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Le journal, par jour : de tous les agents, ou d'un seul (`agentId`, depuis sa fiche). */
export function JournalList({ agentId, limit = 50 }: { agentId?: string; limit?: number }) {
  const [entries, setEntries] = useState<JournalEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    async (before?: number) => {
      setError(null);
      try {
        const page = await window.orion.trust.journal({ ...(agentId ? { agentId } : {}), ...(before ? { before } : {}), limit });
        setEntries((list) => (before ? [...(list ?? []), ...page.entries] : page.entries));
        setMore(page.more);
      } catch (e) {
        setError(ipcError(e));
        setEntries((list) => list ?? []);
      }
    },
    [agentId, limit],
  );
  useEffect(() => {
    setEntries(null);
    void load();
  }, [load]);
  if (entries === null) return <p className="mt-3 text-[13px] text-muted">Un instant…</p>;
  return (
    <div className="mt-2" data-journal>
      {entries.length === 0 && !error && <p className="text-[13px] text-muted">Rien pour l'instant.</p>}
      {journalDays(entries).map(({ day, entries: list }) => (
        <div key={day} className="mt-3">
          <p className="section-label mb-1">{day}</p>
          <ol className="space-y-1.5">
            {list.map((e) => {
              const decided = journalDecision(e);
              return (
                <li key={e.id} className="flex items-baseline gap-2 text-[13px]" data-journal-entry={e.decision}>
                  <span className="shrink-0 text-faint tabular-nums">{hour(e.at)}</span>
                  <span className="min-w-0">
                    <span className="selectable">{journalLine(e)}</span>
                    {decided && <span className={e.decision === "denied" || e.decision === "failed" ? "text-danger" : "text-muted"}> · {decided}</span>}
                    {e.conversationTitle && e.area !== "settings" && <span className="text-faint"> · {e.conversationTitle}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
      {more && (
        <button onClick={() => void load(entries.at(-1)?.id)} className="mt-3 text-[12px] text-accent hover:underline">
          Plus ancien
        </button>
      )}
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
    </div>
  );
}

function JournalDialog({ onClose }: { onClose: () => void }) {
  const agents = useAgents();
  const [agentId, setAgentId] = useState("");
  const [from, setFrom] = useState(dayInput(Date.now() - 30 * 24 * 3600_000));
  const [to, setTo] = useState(dayInput(Date.now()));
  const [state, setState] = useState<{ busy?: "export" | "clear"; saved?: string; error?: string; cleared?: number }>({});
  const exportCsv = async () => {
    setState({ busy: "export" });
    try {
      const start = new Date(`${from}T00:00`).getTime();
      const end = new Date(`${to}T00:00`).getTime() + 24 * 3600_000;
      const { saved } = await window.orion.trust.exportJournal(start, end);
      setState(saved ? { saved: `« ${saved} » est dans tes Téléchargements.` } : {});
    } catch (e) {
      setState({ error: ipcError(e) });
    }
  };
  const clear = async () => {
    if (!confirm("Effacer le journal de tes agents ? Il repartira de zéro, sur tous tes appareils.")) return;
    setState({ busy: "clear" });
    try {
      await window.orion.trust.clearJournal();
      setState({ cleared: Date.now() });
    } catch (e) {
      setState({ error: ipcError(e) });
    }
  };
  return (
    <Modal title="Ce que tes agents ont fait" subtitle="Avec ce qui a décidé : toi, leur niveau, ou une de tes autorisations." onClose={onClose} width="max-w-xl">
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <select value={agentId} onChange={(e) => setAgentId(e.target.value)} className={fieldClass("mt-0 w-auto py-1.5 text-[13px]")} aria-label="Agent">
          <option value="">Tous tes agents</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>
      <JournalList key={`${agentId}-${state.cleared ?? 0}`} agentId={agentId || undefined} />
      <div className="mt-5 border-t border-border pt-4">
        <p className="text-[13px] font-medium">Exporter en tableur</p>
        <p className="mt-0.5 text-[12px] text-muted">{isIOS ? "Un fichier CSV, à enregistrer ou à envoyer." : "Un fichier CSV dans tes Téléchargements, qui s'ouvre dans Numbers ou Excel."}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]">
          <label className="flex items-center gap-1.5">
            Du <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={fieldClass("mt-0 w-auto py-1")} />
          </label>
          <label className="flex items-center gap-1.5">
            au <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={fieldClass("mt-0 w-auto py-1")} />
          </label>
          <button onClick={() => void exportCsv()} disabled={state.busy !== undefined || !from || !to} className="flex items-center gap-1.5 rounded-full border border-border px-3.5 py-1.5 font-medium hover:bg-hover disabled:opacity-40">
            <Download size={14} /> {state.busy === "export" ? "Un instant…" : "Exporter"}
          </button>
        </div>
        {state.saved && <p className="mt-2 text-[12px] text-ok">{state.saved}</p>}
      </div>
      <div className="mt-4 flex items-center justify-between gap-3 border-t border-border pt-4">
        <p className="text-[12px] text-muted">Gardé un an sur ton serveur.</p>
        <button onClick={() => void clear()} disabled={state.busy !== undefined} className="flex items-center gap-1.5 rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium text-danger hover:border-danger hover:bg-hover disabled:opacity-40">
          <Trash2 size={14} /> Effacer le journal
        </button>
      </div>
      {state.error && <p className="mt-2 text-[13px] text-danger">{state.error}</p>}
    </Modal>
  );
}
