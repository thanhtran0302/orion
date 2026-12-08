import { Brain, CalendarClock, ChevronDown, Loader2, Lock, MoreHorizontal, Pencil, Pin, Plus, RefreshCw, RotateCcw, Server, Trash2, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { MASTER_ID, type Agent, type AgentMemory, type MemoryEntry, type MemoryJournalRow, type MemoryTarget } from "@shared/types";
import { MAX_ENTRY, dayOf, isLive, undoneNow } from "@shared/agentMemory";
import { fieldClass, ipcError } from "./Modal";
import { Menu, MenuItem, MenuSeparator } from "./Menu";
import { onMemoryChanged, openMemoryImport } from "../lib/memoryImport";
import { useAgents } from "../lib/agents";
import { usePhoneLayout } from "../lib/platform";
import { DURATION, EASE, animated, rubber, useLongPress, useSwipe } from "../lib/gestures";
import { thatName } from "@shared/text";

const SECTIONS: { target: MemoryTarget; title: string; hint: string; placeholder: string }[] = [
  { target: "user", title: "Ce qu'il sait de toi", hint: "Tes préférences, ta situation, ce qui compte pour toi.", placeholder: "J'habite à Lyon et je préfère qu'on me tutoie" },
  { target: "memory", title: "Ses notes", hint: "Ce qu'il a appris en travaillant pour toi.", placeholder: "Pour les impôts, toujours vérifier sur impots.gouv.fr" },
];

/** Ce que dit l'encadré, selon la mémoire affichée. */
const ORIGIN = {
  general: { icon: Lock, text: () => "La mémoire générale : tout ce qu'Orion sait de toi. Tes agents peuvent s'en servir comme contexte, mais elle ne s'affiche qu'ici." },
  profile: { icon: Server, text: () => "Sa propre mémoire, séparée de celle d'Orion." },
  agent: { icon: Brain, text: (name: string) => `Ce ${thatName(name)} retient pour son rôle. Il connaît aussi le contexte général d'Orion, qui ne s'affiche pas ici.` },
};

/**
 * Mémoire de l'agent : ce qu'il sait de l'utilisateur et ses propres notes. On peut retirer un souvenir ou en ajouter un.
 * Chez Orion et pour un profil dédié, c'est l'agent qui ouvre sa mémoire sur le serveur (quelques secondes) ;
 * pour un autre agent, c'est sa mémoire propre, gardée par Orion : tout est immédiat.
 *
 * Ticket #19 : avec les souvenirs datés (`entries`), chaque souvenir dit quand et par qui il a été ajouté. Mémoire
 * propre : la jauge de l'essentiel, la punaise, « Modifier », la date de fin, puis « autres souvenirs », « Oubliés » et
 * « Historique », repliés. Mémoire de Hermes avec l'historique du service : « Ajouté par Léa · Retirer » et l'historique.
 */
export function AgentMemoryPanel({ agent }: { agent: Agent }) {
  const [memory, setMemory] = useState<AgentMemory | null>(null);
  const [loading, setLoading] = useState(true);
  /** Souvenir en cours de retrait, ou section en cours d'ajout. */
  const [busy, setBusy] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<MemoryTarget, string>>({ user: "", memory: "" });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setMemory(await window.orion.agents.memory(agent.id));
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setLoading(false);
    }
  }, [agent.id]);

  // La dernière mémoire connue s'affiche tout de suite, puis se met à jour.
  useEffect(() => {
    void window.orion.agents.cachedMemory(agent.id).then((known) => known && setMemory((current) => current ?? known));
    void load();
  }, [agent.id, load]);

  // Un import de mémoire vient de l'écrire (ou de l'annuler) : la mémoire relue par l'import s'affiche, sans relancer l'agent.
  useEffect(() => onMemoryChanged(() => void window.orion.agents.cachedMemory(agent.id).then((known) => known && setMemory(known))), [agent.id]);

  // Sa mémoire propre a changé (une réponse, « Annuler » sous une réponse, un autre appareil) : elle se relit, tout de suite.
  useEffect(
    () =>
      window.orion.onAgentMemory((id) => {
        if (id === agent.id) void window.orion.agents.cachedMemory(agent.id).then((known) => known && setMemory(known));
      }),
    [agent.id],
  );

  const change = async (key: string, action: "add" | "remove", target: MemoryTarget, text: string) => {
    setBusy(key);
    setError(null);
    try {
      setMemory(await window.orion.agents.changeMemory(agent.id, { action, target, text }));
      if (action === "add") setDrafts((d) => ({ ...d, [target]: "" }));
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  /** Une action sur un souvenir ou une ligne de l'historique : la mémoire à jour revient. */
  const act = async (key: string, run: () => Promise<AgentMemory>, done?: string) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      setMemory(await run());
      if (done) setNotice(done);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  if (loading && !memory) {
    return (
      <p className="mt-6 flex items-center justify-center gap-2 py-10 text-[13px] text-muted">
        <Loader2 size={15} className="animate-spin" /> {agent.name} ouvre sa mémoire…
      </p>
    );
  }

  const rich = !!memory?.entries;

  return (
    <div className="mt-4">
      {memory && (
        <p className="flex items-start gap-2 rounded-xl bg-field px-3 py-2.5 text-[12px] leading-relaxed text-muted">
          {(() => {
            const { icon: Icon, text } = ORIGIN[memory.kind];
            return (
              <>
                <Icon size={14} className="mt-0.5 shrink-0" />
                {text(agent.name)}
              </>
            );
          })()}
        </p>
      )}
      {memory?.kind === "general" && (
        <button onClick={() => openMemoryImport("memory")} className="mt-2 rounded-full px-1 text-[12px] font-medium text-accent hover:underline">
          Importer depuis ChatGPT, Claude ou Grok…
        </button>
      )}

      {memory?.essential && <EssentialGauge essential={memory.essential} />}

      {memory &&
        SECTIONS.map(({ target, title, hint, placeholder }) => {
          const items = memory[target];
          const used = items.join("\n§\n").length;
          const full = used / memory.limits[target];
          return (
            <section key={target} className="mt-5">
              <div className="flex items-baseline gap-2">
                <h3 className="text-[13px] font-semibold">{title}</h3>
                {/* La mémoire de Hermes a un plafond par fichier ; la mémoire propre, l'essentiel (la jauge du haut). */}
                {memory.kind !== "agent" && <span className="ml-auto text-[11px] text-faint">{Math.min(100, Math.round(full * 100))} % plein</span>}
              </div>
              <p className="text-[12px] text-muted">{hint}</p>
              {memory.kind !== "agent" && (
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-field">
                  <div className={`h-full rounded-full ${full > 0.9 ? "bg-danger" : "bg-accent"}`} style={{ width: `${Math.min(100, full * 100)}%` }} />
                </div>
              )}

              {rich ? (
                <EntryList memory={memory} agent={agent} target={target} busy={busy} act={act} />
              ) : items.length === 0 ? (
                <p className="mt-2 text-[13px] text-faint">Rien pour l'instant.</p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {items.map((text) => {
                    const key = `${target}:${text}`;
                    return (
                      <li key={key} className="group flex items-start gap-2 rounded-xl border border-border px-3 py-2">
                        <span className="selectable min-w-0 flex-1 text-[13px] leading-relaxed whitespace-pre-wrap">{text}</span>
                        <button
                          onClick={() => void change(key, "remove", target, text)}
                          disabled={busy !== null}
                          className="touch-show touch-target shrink-0 rounded-lg p-1 text-faint opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-danger focus:opacity-100 disabled:opacity-40 ios:-my-2 ios:-mr-2"
                          aria-label="Oublier ce souvenir"
                          title="Oublier ce souvenir"
                        >
                          {busy === key ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              <form
                className="mt-2 flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (drafts[target].trim()) void change(`add:${target}`, "add", target, drafts[target]);
                }}
              >
                <input
                  value={drafts[target]}
                  onChange={(e) => setDrafts((d) => ({ ...d, [target]: e.target.value }))}
                  placeholder={placeholder}
                  maxLength={memory.kind === "agent" ? MAX_ENTRY : memory.limits[target]}
                  className={fieldClass("mt-0")}
                  aria-label={`Ajouter à « ${title} »`}
                />
                <button
                  disabled={!drafts[target].trim() || busy !== null}
                  className="flex shrink-0 items-center gap-1.5 rounded-full border border-border px-3 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40"
                >
                  {busy === `add:${target}` ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                  Ajouter
                </button>
              </form>
            </section>
          );
        })}

      {memory && rich && <Folded memory={memory} agent={agent} busy={busy} act={act} />}

      {notice && <p className="mt-4 text-[13px] text-muted">{notice}</p>}
      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}

      <div className="mt-4 flex items-center gap-2 text-[12px] text-faint">
        <span>{memory?.kind === "agent" ? "Les changements comptent dès son prochain message." : "Les changements comptent dès la prochaine conversation."}</span>
        <button
          onClick={() => void load()}
          disabled={loading || busy !== null}
          className="ml-auto flex items-center gap-1.5 rounded-full px-2.5 py-1 hover:bg-hover hover:text-text disabled:opacity-40"
        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> {loading ? "Mise à jour…" : "Actualiser"}
        </button>
      </div>
    </div>
  );
}

type Act = (key: string, run: () => Promise<AgentMemory>, done?: string) => Promise<void>;

/** « L'essentiel : 62 % de la place » : ce qu'il relit à chaque message (orange à 80 %, comme l'utilisation). */
function EssentialGauge({ essential }: { essential: NonNullable<AgentMemory["essential"]> }) {
  const percent = Math.min(100, Math.round((essential.used / Math.max(1, essential.budget)) * 100));
  return (
    <section className="mt-5">
      <div className="flex items-baseline gap-2">
        <h3 className="text-[13px] font-semibold">L'essentiel : {percent} % de la place</h3>
      </div>
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-field">
        <div className={`h-full rounded-full ${percent >= 80 ? "bg-warm" : "bg-accent"}`} style={{ width: `${percent}%` }} />
      </div>
      <p className="mt-1 text-[12px] text-muted">
        {essential.search ? "Ce qu'il relit à chaque message. Le reste, il le retrouve quand il en a besoin." : "Ce qu'il relit à chaque message."}
      </p>
    </section>
  );
}

/** Les souvenirs vivants d'une section qui tiennent dans l'essentiel (tous, pour la mémoire de Hermes) : punaisés d'abord, puis les plus récents. */
function EntryList({ memory, agent, target, busy, act }: { memory: AgentMemory; agent: Agent; target: MemoryTarget; busy: string | null; act: Act }) {
  const ids = memory.essential ? new Set(memory.essential.ids) : null;
  const items = (memory.entries ?? [])
    .filter((e) => isLive(e) && e.target === target && (!ids || ids.has(e.id)))
    .toSorted((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt));
  if (!items.length) return <p className="mt-2 text-[13px] text-faint">Rien pour l'instant.</p>;
  return (
    <ul className="mt-2 space-y-1.5">
      {items.map((entry) => (
        <EntryRow key={entry.id} entry={entry} memory={memory} agent={agent} busy={busy} act={act} />
      ))}
    </ul>
  );
}

const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

/** « 27 oct. », « 1er déc. » ; l'année si ce n'est pas celle-ci. */
function shortDate(at: number | string): string {
  const d = typeof at === "string" ? new Date(`${at}T12:00:00`) : new Date(at);
  const year = d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : "";
  return `${d.getDate() === 1 ? "1er" : d.getDate()} ${MONTHS[d.getMonth()]}${year}`;
}

/** « Aujourd'hui, 09:12 », « Hier, 14:05 », « 27 oct., 14:05 ». */
function when(at: number): string {
  const d = new Date(at);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = dayOf(at);
  if (day === dayOf(Date.now())) return `Aujourd'hui, ${hm}`;
  if (day === dayOf(Date.now() - 24 * 3600_000)) return `Hier, ${hm}`;
  return `${shortDate(at)}, ${hm}`;
}

/** Qui a ajouté ce souvenir : « Retenu par Léa », « Ajouté par toi », « Importé »… */
function provenance(entry: MemoryEntry, agent: Agent, agents: Agent[]): string {
  const by = entry.by;
  if (by.legacy) return "Retenu avant l'historique";
  if (by.kind === "import") return "Importé";
  if (by.kind === "user") return by.elsewhere ? "Ajouté par toi, sur un autre appareil" : "Ajouté par toi";
  // Le rêve de nuit (ticket #11) : vu dans plusieurs conversations.
  if (by.night) return "Appris la nuit";
  if (by.kind === "agent") {
    if (!by.agentId || by.agentId === agent.id) return `Retenu par ${agent.name}`;
    return `Ajouté par ${agents.find((a) => a.id === by.agentId)?.name ?? "un agent supprimé"}`;
  }
  return "";
}

/**
 * Un souvenir : le texte (coupé à 3 lignes, un toucher le déplie), sa date et qui l'a ajouté, la punaise et le menu
 * « … » (Modifier, Ajouter une date de fin, Oublier). Sur iPhone : glisser vers la gauche sort « Oublier », l'appui
 * long ouvre le menu. Dans la fiche d'Orion, un souvenir ajouté par un autre agent : « Ajouté par Léa · Retirer ».
 */
function EntryRow({ entry, memory, agent, busy, act }: { entry: MemoryEntry; memory: AgentMemory; agent: Agent; busy: string | null; act: Act }) {
  const agents = useAgents();
  const phone = usePhoneLayout();
  const own = memory.kind === "agent";
  const [expanded, setExpanded] = useState(false);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [dating, setDating] = useState<string | null>(null);
  const key = `entry:${entry.id}`;
  const fromOther = memory.kind === "general" && entry.by.kind === "agent" && !!entry.by.agentId && entry.by.agentId !== MASTER_ID;

  const forget = () => {
    close();
    void act(key, () => window.orion.agents.memoryRemove(agent.id, entry.id, true));
  };
  const retire = () => void act(key, () => window.orion.agents.memoryRemove(agent.id, entry.id, true), "Tes agents ne le retiendront plus.");

  // iPhone : glisser vers la gauche sort « Oublier », comme dans Mail.
  const slider = useRef<HTMLDivElement>(null);
  const [swiped, setSwiped] = useState(false);
  const width = 96;
  const slide = (x: number, animate: boolean) => {
    const el = slider.current;
    if (!el) return;
    el.style.transition = animate && animated() ? `transform ${DURATION}ms ${EASE}` : "";
    el.style.transform = x ? `translate3d(${x}px, 0, 0)` : "";
  };
  const close = useCallback(() => {
    slide(0, true);
    setSwiped(false);
  }, []);
  useEffect(() => {
    if (!swiped) return;
    const outside = (e: TouchEvent) => !slider.current?.parentElement?.contains(e.target as Node) && close();
    document.addEventListener("touchstart", outside, { capture: true, passive: true });
    return () => document.removeEventListener("touchstart", outside, { capture: true });
  }, [swiped, close]);
  useSwipe(
    slider,
    phone && editing === null && dating === null
      ? {
          axis: "x",
          claim: (delta) => swiped || delta < 0,
          move: (delta) => {
            const x = (swiped ? -width : 0) + delta;
            slide(x > 0 ? x * 0.25 : -rubber(-x, width), false);
          },
          end: (delta, velocity) => {
            const x = (swiped ? -width : 0) + delta;
            if (velocity < -0.3 || (x < -width / 2 && velocity <= 0.3)) {
              slide(-width, true);
              setSwiped(true);
            } else close();
          },
        }
      : null,
  );
  useLongPress(slider, phone && editing === null && dating === null ? () => (close(), setMenu(true)) : null);

  const dated = !entry.by.legacy && (entry.updatedAt ?? entry.createdAt) > 0;
  const meta = [dated ? shortDate(entry.updatedAt ?? entry.createdAt) : "", provenance(entry, agent, agents), entry.until ? `jusqu'au ${shortDate(entry.until)}` : ""].filter(Boolean).join(" · ");

  return (
    <li className="group relative phone:overflow-hidden phone:rounded-xl">
      {phone && (
        <button
          onClick={forget}
          tabIndex={swiped ? 0 : -1}
          aria-hidden={!swiped}
          className={`absolute inset-y-0 right-0 flex flex-col items-center justify-center gap-1 rounded-r-xl bg-danger text-[12px] font-medium text-white ${swiped ? "" : "invisible"}`}
          style={{ width }}
        >
          <Trash2 size={16} />
          Oublier
        </button>
      )}
      <div ref={slider} className="no-callout relative flex items-start gap-2 rounded-xl border border-border bg-surface px-3 py-2">
        <div className="min-w-0 flex-1">
          {editing !== null ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const text = editing;
                setEditing(null);
                void act(key, () => window.orion.agents.memoryEdit(agent.id, entry.id, text));
              }}
            >
              <textarea value={editing} onChange={(e) => setEditing(e.target.value)} maxLength={MAX_ENTRY} rows={3} className={fieldClass("mt-0 resize-none")} aria-label="Modifier le souvenir" autoFocus />
              <div className="mt-1.5 flex gap-2">
                <button disabled={!editing.trim()} className="rounded-full bg-text px-3 py-1 text-[12px] font-medium text-surface disabled:opacity-40">
                  Enregistrer
                </button>
                <button type="button" onClick={() => setEditing(null)} className="rounded-full px-3 py-1 text-[12px] text-muted hover:bg-hover">
                  Annuler
                </button>
              </div>
            </form>
          ) : (
            <button onClick={() => setExpanded((x) => !x)} className={`selectable block w-full text-left text-[13px] leading-relaxed whitespace-pre-wrap ${expanded ? "" : "line-clamp-3"}`}>
              {entry.text}
            </button>
          )}
          <p className="mt-0.5 text-[11px] text-faint">
            {meta}
            {fromOther && (
              <>
                {" · "}
                <button onClick={retire} disabled={busy !== null} className="font-medium text-muted hover:text-danger disabled:opacity-40">
                  Retirer
                </button>
              </>
            )}
          </p>
          {dating !== null && (
            <form
              className="mt-1.5 flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const until = dating;
                setDating(null);
                void act(key, () => window.orion.agents.memoryUntil(agent.id, entry.id, until));
              }}
            >
              <input type="date" value={dating} min={dayOf(Date.now())} onChange={(e) => setDating(e.target.value)} className={fieldClass("mt-0 w-auto")} aria-label="Date de fin" autoFocus />
              <button disabled={!dating} className="rounded-full bg-text px-3 py-1 text-[12px] font-medium text-surface disabled:opacity-40">
                OK
              </button>
              <button type="button" onClick={() => setDating(null)} className="rounded-full px-3 py-1 text-[12px] text-muted hover:bg-hover">
                Annuler
              </button>
            </form>
          )}
        </div>
        {busy === key && <Loader2 size={14} className="mt-1 shrink-0 animate-spin text-faint" />}
        {own && (
          <button
            onClick={() => void act(key, () => window.orion.agents.memoryPin(agent.id, entry.id, !entry.pinned))}
            disabled={busy !== null}
            className={`touch-target shrink-0 rounded-lg p-1 hover:bg-hover disabled:opacity-40 ios:-my-2 ${entry.pinned ? "text-accent" : "touch-show text-faint opacity-0 group-hover:opacity-100 focus:opacity-100"}`}
            aria-pressed={!!entry.pinned}
            aria-label="Toujours s'en souvenir"
            title={entry.pinned ? "Toujours s'en souvenir : il reste dans l'essentiel, et l'agent ne peut pas l'enlever" : "Toujours s'en souvenir"}
          >
            <Pin size={14} className={entry.pinned ? "fill-current" : ""} />
          </button>
        )}
        {!phone && (
          <button
            onClick={() => setMenu((m) => !m)}
            disabled={busy !== null}
            className={`touch-target shrink-0 rounded-lg p-1 text-faint hover:bg-hover hover:text-text disabled:opacity-40 ios:-my-2 ios:-mr-2 ${menu ? "" : "touch-show opacity-0 group-hover:opacity-100 focus:opacity-100"}`}
            aria-label="Plus d'actions"
          >
            <MoreHorizontal size={14} />
          </button>
        )}
      </div>
      {menu && (
        <Menu onClose={() => setMenu(false)} className="top-9 right-0" label="Souvenir">
          {own && (
            <MenuItem
              icon={Pencil}
              label="Modifier"
              onClick={() => {
                setMenu(false);
                setEditing(entry.text);
              }}
            />
          )}
          {own && (
            <MenuItem
              icon={CalendarClock}
              label={entry.until ? "Changer la date de fin" : "Ajouter une date de fin"}
              onClick={() => {
                setMenu(false);
                setDating(entry.until ?? dayOf(Date.now() + 30 * 24 * 3600_000));
              }}
            />
          )}
          {own && entry.until && (
            <MenuItem
              icon={X}
              label="Retirer la date de fin"
              onClick={() => {
                setMenu(false);
                void act(key, () => window.orion.agents.memoryUntil(agent.id, entry.id, null));
              }}
            />
          )}
          {own && <MenuSeparator />}
          <MenuItem
            icon={Trash2}
            label="Oublier"
            danger
            onClick={() => {
              setMenu(false);
              forget();
            }}
          />
        </Menu>
      )}
    </li>
  );
}

/** Une partie repliée : « 34 autres souvenirs… », « Oubliés », « Historique ». */
function Fold({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="mt-4">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-1.5 text-left text-[13px] font-semibold hover:text-text">
        <ChevronDown size={14} className={`shrink-0 text-faint transition-transform ${open ? "" : "-rotate-90"}`} />
        <span className="min-w-0 flex-1">{title}</span>
        {count !== undefined && <span className="text-[11px] font-normal text-faint">{count}</span>}
      </button>
      {open && <div className="mt-2">{children}</div>}
    </section>
  );
}

/** Les trois parties repliées : le reste (mémoire propre), les oubliés (mémoire propre), l'historique. */
function Folded({ memory, agent, busy, act }: { memory: AgentMemory; agent: Agent; busy: string | null; act: Act }) {
  const agents = useAgents();
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  const [all, setAll] = useState(false);
  const own = memory.kind === "agent";
  const entries = memory.entries ?? [];
  const journal = memory.journal ?? [];
  const ids = memory.essential ? new Set(memory.essential.ids) : null;
  const rest = ids ? entries.filter((e) => isLive(e) && !ids.has(e.id)).toSorted((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt)) : [];
  const struck = entries.filter((e) => !isLive(e)).toSorted((a, b) => (b.struckAt ?? 0) - (a.struckAt ?? 0));
  const rows = journal.toReversed();

  // « dans « Billets Lyon » » : le titre de la conversation d'où vient un changement.
  useEffect(() => {
    void window.orion.conversations.list().then((list) => setTitles(new Map(list.filter((c) => c.title).map((c) => [c.id, c.title]))));
  }, []);

  const nameOf = (id?: string) => (!id || id === agent.id ? agent.name : (agents.find((a) => a.id === id)?.name ?? "Un agent supprimé"));
  const textOf = (row: MemoryJournalRow) => row.after ?? row.before ?? entries.find((e) => e.id === row.entryId)?.text ?? "";

  return (
    <>
      {own && rest.length > 0 && (
        <Fold title={`${rest.length} autre${rest.length > 1 ? "s" : ""} souvenir${rest.length > 1 ? "s" : ""}, ${memory.essential?.search ? "qu'il retrouve quand il en a besoin" : "qu'il ne relit pas pour l'instant"}`}>
          {!memory.essential?.search && <p className="mb-2 text-[12px] text-muted">Mets Orion à jour sur ton serveur : il pourra les chercher quand il en a besoin.</p>}
          <ul className="space-y-1.5">
            {rest.map((entry) => (
              <EntryRow key={entry.id} entry={entry} memory={memory} agent={agent} busy={busy} act={act} />
            ))}
          </ul>
        </Fold>
      )}
      {own && struck.length > 0 && (
        <Fold title="Oubliés" count={struck.length}>
          <ul className="space-y-1.5">
            {struck.map((e) => {
              const by = e.struckBy;
              const who =
                by?.kind === "expiry" ? "fin de validité" : by?.kind === "agent" ? `par ${nameOf(by.agentId)}` : by?.elsewhere ? "retiré sur un autre appareil" : e.denied ? "retiré par toi" : "par toi";
              return (
                <li key={e.id} className="flex items-start gap-2 rounded-xl border border-border px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <s className="block text-[13px] leading-relaxed text-muted">{e.text}</s>
                    <p className="mt-0.5 text-[11px] text-faint">
                      Oublié le {shortDate(e.struckAt ?? e.createdAt)} · {who}
                    </p>
                  </div>
                  <button
                    onClick={() => void act(`entry:${e.id}`, () => window.orion.agents.memoryRestore(agent.id, e.id))}
                    disabled={busy !== null}
                    className="flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-40"
                  >
                    {busy === `entry:${e.id}` ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} Remettre
                  </button>
                </li>
              );
            })}
          </ul>
        </Fold>
      )}
      {rows.length > 0 && (
        <Fold title="Historique" count={rows.length}>
          <ul className="space-y-1">
            {(all ? rows : rows.slice(0, 30)).map((row) => {
              const undone = undoneNow(journal, row.id);
              const undoable = !undone && (own || ["added", "struck", "reverted", "updated", "restored"].includes(row.action));
              const where = row.by.conversationId ? titles.get(row.by.conversationId) : undefined;
              return (
                <li key={row.id} className={`flex items-start gap-2 rounded-lg px-1 py-1 text-[12px] ${undone ? "text-faint" : "text-muted"}`}>
                  <p className="min-w-0 flex-1 leading-relaxed">
                    <span className="text-faint">{when(row.at)}</span>
                    {" · "}
                    {describe(row, nameOf, textOf(row), entries)}
                    {where && <span className="text-faint"> · dans « {where} »</span>}
                    {undone && <span className="text-faint"> · Annulé</span>}
                  </p>
                  {undoable && (
                    <button
                      onClick={() => void act(`row:${row.id}`, () => window.orion.agents.memoryUndo(agent.id, row.id))}
                      disabled={busy !== null}
                      className="flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-medium hover:bg-hover hover:text-text disabled:opacity-40"
                    >
                      {busy === `row:${row.id}` ? <Loader2 size={12} className="animate-spin" /> : <Undo2 size={12} />} Annuler
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {!all && rows.length > 30 && (
            <button onClick={() => setAll(true)} className="mt-1 rounded-full px-2 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text">
              Voir les {rows.length - 30} plus anciennes
            </button>
          )}
        </Fold>
      )}
    </>
  );
}

/** Une ligne de l'historique, en mots : qui a fait quoi. */
function describe(row: MemoryJournalRow, nameOf: (id?: string) => string, text: string, entries: MemoryEntry[]): string {
  const by = row.by;
  const quoted = `« ${text} »`;
  if (by.kind === "expiry") return `Fin de validité : ${quoted}`;
  if (row.action === "reverted") return `Défait, la tâche a été arrêtée : ${quoted}`;
  if (by.night && row.action === "added") return `Appris la nuit : ${quoted}`;
  if (by.night && row.action === "updated") return `Corrigé la nuit : « ${row.before ?? ""} » → « ${row.after ?? ""} »`;
  if (by.kind === "agent") {
    const name = nameOf(by.agentId);
    if (row.action === "added") return `${name} a retenu ${quoted}`;
    if (row.action === "struck") return `${name} a oublié ${quoted}`;
    if (row.action === "updated") return `${name} a mis à jour « ${row.before ?? ""} » → « ${row.after ?? ""} »`;
  }
  if (by.kind === "import") return `Importé : ${quoted}`;
  // « Annuler » : ce que l'annulation a remis en place.
  if (row.undoOf) {
    if (row.action === "struck") return `Toi : annulé, ${quoted} est oublié`;
    if (row.action === "restored") return `Toi : annulé, ${quoted} est remis`;
    if (row.action === "updated" || row.action === "edited") return `Toi : annulé, « ${row.before ?? ""} » redevient « ${row.after ?? ""} »`;
    if (row.action === "pinned") return `Toi : annulé, ${quoted} est punaisé`;
    if (row.action === "unpinned") return `Toi : annulé, ${quoted} n'est plus punaisé`;
    if (row.action === "dated") return `Toi : annulé, la date de fin de « ${entries.find((e) => e.id === row.entryId)?.text ?? ""} » est remise`;
  }
  const where = by.elsewhere ? " (sur un autre appareil)" : "";
  switch (row.action) {
    case "added":
      return `Toi, depuis la fiche${where} : ajouté ${quoted}`;
    case "struck":
      return `Toi${where} : oublié ${quoted}`;
    case "restored":
      return `Toi : remis ${quoted}`;
    case "updated":
      return `Toi : « ${row.before ?? ""} » → « ${row.after ?? ""} »`;
    case "edited":
      return `Toi, depuis la fiche : corrigé « ${row.before ?? ""} » → « ${row.after ?? ""} »`;
    case "pinned":
      return `Toi : punaisé ${quoted}`;
    case "unpinned":
      return `Toi : punaise retirée de ${quoted}`;
    case "dated": {
      const subject = `« ${entries.find((e) => e.id === row.entryId)?.text ?? ""} »`;
      return row.after ? `Toi : date de fin le ${shortDate(row.after)} pour ${subject}` : `Toi : date de fin retirée de ${subject}`;
    }
    default:
      return `${quoted}`;
  }
}
