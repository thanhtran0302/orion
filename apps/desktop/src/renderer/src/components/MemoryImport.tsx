import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, FileText, Loader2, MoreHorizontal, ShieldAlert, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ImportedFact, ImportReason, ImportResult, ImportSort, ImportSource, MemoryTarget } from "@shared/types";
import { categoryLabel, importPrompt, IMPORT_CHARS, learnedLabel, planOf, restOf, SOURCES } from "@shared/memoryImport";
import { isIOS, usePhoneLayout } from "../lib/platform";
import { forgetStep, memoryChanged, onMemoryChanged, onOpenMemoryImport, openMemoryImport, saveStep, savedStep, type SavedStep } from "../lib/memoryImport";
import { Menu, MenuItem } from "./Menu";
import { Modal, ipcError } from "./Modal";
import { thatName } from "@shared/text";

type Step = "source" | "ask" | "paste" | "sorting" | "review" | "writing" | "done" | "undone";

/** Ce que dit une ligne mise de côté, ou jamais gardée. */
const REASONS: Record<ImportReason, string> = {
  known: "Déjà connu",
  old: "Peut-être dépassé",
  health: "Santé : à toi de choisir",
  room: "Plus de place",
  vague: "Trop vague",
  contradiction: "Contredit par un souvenir plus récent",
  doubtful: "Ressemble à une consigne, pas à un souvenir",
  secret: "Information sensible",
  refused: "Refusé par la mémoire d'Orion",
};

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("fr-FR")} ${n > 1 ? many : one}`;

/** Un souvenir corrigé : sur une ligne, sans « § » (le séparateur de la mémoire), 400 caractères au plus. */
const cleanFact = (text: string) => text.replace(/\s+/g, " ").replace(/§/g, "").trim().slice(0, 400);

/** Une correction tapée, pas encore validée en quittant le champ. */
type Correction = { id: string; text: string };

/** La liste avec cette correction, si elle n'est pas vide (vide, le souvenir garde son texte, comme au blur). */
function withCorrection(list: ImportedFact[], correction: Correction | null): ImportedFact[] {
  const text = correction ? cleanFact(correction.text) : "";
  return correction && text ? list.map((f) => (f.id === correction.id ? { ...f, text } : f)) : list;
}

/**
 * La fenêtre de l'import (une page entière qui monte du bas sur iPhone), montée une fois dans App.tsx : elle s'ouvre
 * depuis la carte d'accueil, la fiche d'Orion ou les Réglages (`openMemoryImport`). Sur iPhone, l'étape en cours revient
 * si iOS a fermé Orion pendant qu'on était chez ChatGPT. `onShowMemory` : « Voir sa mémoire » ouvre la fiche d'Orion.
 */
export function MemoryImportHost({ onShowMemory }: { onShowMemory: () => void }) {
  const [open, setOpen] = useState<{ from?: "memory"; initial?: SavedStep } | null>(() => {
    const initial = isIOS ? savedStep() : null;
    return initial ? { initial } : null;
  });
  useEffect(() => onOpenMemoryImport((from) => setOpen((current) => current ?? { from })), []);
  if (!open) return null;
  const close = () => {
    forgetStep();
    setOpen(null);
  };
  return (
    <MemoryImport
      initial={open.initial}
      onClose={close}
      onShowMemory={() => {
        close();
        if (open.from !== "memory") onShowMemory();
      }}
    />
  );
}

/**
 * Sur l'accueil d'Orion, tant qu'il ne sait rien de toi et que la carte n'a pas été écartée. « Plus tard » la cache sur
 * tous tes appareils (préférence `memoryImport`, synchronisée). Sans le service du serveur, on ne sait pas si sa mémoire
 * est vide sans faire travailler l'agent : la carte s'affiche quand même.
 */
export function MemoryImportCard() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    let alive = true;
    const check = async () => {
      const prefs = await window.orion.preferences.get();
      if (prefs.memoryImport) {
        if (alive) setShow(false);
        return;
      }
      const knows = await window.orion.memoryImport.knowsYou().catch(() => null);
      if (alive) setShow(knows !== true);
    };
    void check();
    const offs = [window.orion.onSync(() => void check()), onMemoryChanged(() => void check())];
    return () => {
      alive = false;
      offs.forEach((off) => off());
    };
  }, []);
  if (!show) return null;

  const later = () => {
    setShow(false);
    void window.orion.preferences.set({ memoryImport: { state: "dismissed", at: Date.now() } }).catch(() => {});
  };

  return (
    <div className="fade-in mt-8 -mb-3 w-full rounded-2xl border border-border bg-surface p-4 text-left">
      <div className="flex items-start gap-3">
        <Sparkles size={18} className="mt-0.5 shrink-0 text-accent" />
        <div className="min-w-0">
          <p className="text-[14px] font-medium">Orion ne te connaît pas encore</p>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">
            Si tu utilises ChatGPT, Claude ou Grok, ils savent déjà beaucoup de choses sur toi. Récupère-les en deux minutes : Orion n'aura pas à te les redemander.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button onClick={() => openMemoryImport()} className="send-button rounded-full px-3.5 py-1.5 text-[13px] font-medium">
              Importer ce qu'ils savent de moi
            </button>
            <button onClick={later} className="rounded-full px-3 py-1.5 text-[13px] font-medium text-muted hover:bg-hover hover:text-text">
              Plus tard
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function MemoryImport({ initial, onClose, onShowMemory }: { initial?: SavedStep; onClose: () => void; onShowMemory: () => void }) {
  const phone = usePhoneLayout();
  const [step, setStep] = useState<Step>(initial?.step ?? "source");
  const [source, setSource] = useState<ImportSource | null>(initial?.source ?? null);
  const [raw, setRaw] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<ImportSort | null>(null);
  const [facts, setFacts] = useState<ImportedFact[]>([]);
  const [keepRest, setKeepRest] = useState(true);
  const [fitting, setFitting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const who = SOURCES[source ?? "other"];
  const busy = step === "sorting" || step === "writing" || fitting || undoing;
  // La correction en cours : sur iPhone, toucher « Ajouter » ou un autre souvenir ne fait pas quitter le champ, et elle
  // ne rejoignait la liste qu'au blur. Le souvenir partait alors tel qu'avant la correction.
  const pending = useRef<Correction | null>(null);
  const takePending = () => {
    const correction = pending.current;
    pending.current = null;
    return correction;
  };

  // Sur iPhone, l'étape reste en place pendant le passage chez ChatGPT (jamais le texte collé).
  useEffect(() => {
    if (step === "source" || step === "ask" || step === "paste") saveStep({ step, source });
    else forgetStep();
  }, [step, source]);

  // Échap : d'abord le menu ou la ligne en cours de correction, puis la fenêtre. Écouté avant tout le reste, pour ne pas
  // refermer aussi la fiche d'Orion ouverte en dessous.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (menu) setMenu(null);
      else if (editing) {
        pending.current = null;
        setEditing(null);
      } else if (!busy) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [menu, editing, busy, onClose]);

  const plan = useMemo(() => (sort ? planOf(facts, sort.current, sort.limits) : null), [facts, sort]);
  const count = plan ? plan.add.user.length + plan.add.memory.length : 0;
  const rest = plan ? restOf(facts, plan.overflow) : [];

  const change = (id: string, patch: Partial<ImportedFact>) => setFacts((list) => list.map((f) => (f.id === id ? { ...f, ...patch } : f)));

  const sortNow = async () => {
    if (!source) return;
    setError(null);
    setStep("sorting");
    try {
      const sorted = await window.orion.memoryImport.sort(source, raw);
      if (!sorted.facts.length) {
        setStep("paste");
        setError(`Je n'ai rien trouvé à retenir dans ce texte. Vérifie que tu as collé toute la réponse de ${who.name}.`);
        return;
      }
      setSort(sorted);
      setFacts(sorted.facts);
      setStep("review");
    } catch (e) {
      setStep("paste");
      setError(ipcError(e));
    }
  };

  const fit = async () => {
    const list = withCorrection(facts, takePending());
    setFacts(list);
    setEditing(null);
    setFitting(true);
    setError(null);
    try {
      setFacts(await window.orion.memoryImport.fit(list));
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setFitting(false);
    }
  };

  const add = async () => {
    const list = withCorrection(facts, takePending());
    setFacts(list);
    setError(null);
    setEditing(null);
    setStep("writing");
    try {
      const done = await window.orion.memoryImport.apply(list, keepRest && Boolean(sort?.documents));
      setResult(done);
      setFacts((list) => list.map((f) => (done.refused.includes(f.id) ? { ...f, target: "skip", reason: "refused", checked: false } : f)));
      setStep("done");
      memoryChanged();
    } catch (e) {
      setStep("review");
      setError(ipcError(e));
    }
  };

  const undo = async () => {
    if (!result) return;
    setUndoing(true);
    setError(null);
    try {
      await window.orion.memoryImport.undo(result);
      setStep("undone");
      memoryChanged();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setUndoing(false);
    }
  };

  const back = step === "ask" ? () => setStep("source") : step === "paste" ? () => setStep("ask") : step === "review" ? () => setStep("paste") : undefined;

  return (
    <Modal title={`Ce ${thatName(who.name)} sait déjà de toi`} onClose={busy ? undefined : onClose} onBack={busy ? undefined : back} width="max-w-xl">
      <div style={phone ? { minHeight: "calc(100dvh - env(safe-area-inset-top) - 150px)" } : undefined}>
        {step === "source" && (
          <>
            <StepTitle n={1}>D'où viens-tu ?</StepTitle>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {(Object.keys(SOURCES) as ImportSource[]).map((key) => (
                <button
                  key={key}
                  onClick={() => {
                    setSource(key);
                    setCopied(false);
                    setStep("ask");
                  }}
                  className={`flex items-center justify-between gap-2 rounded-2xl border px-4 py-3 text-left hover:bg-hover ${source === key ? "border-accent" : "border-border"}`}
                >
                  <span>
                    <span className="block text-[14px] font-medium">{SOURCES[key].label}</span>
                    {SOURCES[key].hint && <span className="mt-0.5 block text-[12px] text-muted">{SOURCES[key].hint}</span>}
                  </span>
                  <ChevronRight size={16} className="shrink-0 text-faint" />
                </button>
              ))}
            </div>
          </>
        )}

        {step === "ask" && source && (
          <>
            <StepTitle n={2}>Demande-lui ce qu'il sait de toi</StepTitle>
            <p className="mt-3 text-[13px] font-medium">1. Copie ce texte.</p>
            <pre className="selectable mt-1.5 max-h-48 font-[inherit] overflow-y-auto rounded-xl bg-field px-3 py-2.5 text-[12px] leading-relaxed whitespace-pre-wrap">{importPrompt(source)}</pre>
            <button
              onClick={() => void window.orion.copy(importPrompt(source)).then(() => setCopied(true))}
              className="mt-2 flex items-center gap-1.5 rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover"
            >
              {copied ? <Check size={14} className="text-accent" /> : <Copy size={14} />}
              {copied ? "Copié" : "Copier"}
            </button>
            <p className="mt-4 text-[13px] font-medium">2. Colle-le dans une nouvelle conversation avec {who.name}.</p>
            {who.url && (
              <button
                onClick={() => window.open(who.url)}
                className="mt-1.5 flex items-center gap-1.5 rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover"
              >
                <ExternalLink size={14} /> Ouvrir {who.name}
              </button>
            )}
            <p className="mt-4 text-[13px] font-medium">3. Copie toute sa réponse, puis reviens ici.</p>
            <div className="mt-6 flex justify-end">
              <button onClick={() => setStep("paste")} className="send-button rounded-full px-4 py-2 text-[13px] font-medium">
                J'ai sa réponse
              </button>
            </div>
          </>
        )}

        {step === "paste" && (
          <>
            <StepTitle n={3}>Colle sa réponse</StepTitle>
            <textarea
              value={raw}
              onChange={(e) => {
                setRaw(e.target.value);
                setError(null);
              }}
              placeholder={`Colle ici la réponse de ${who.name}`}
              aria-label={`La réponse de ${who.name}`}
              className="selectable mt-3 h-56 w-full resize-none rounded-xl border border-transparent bg-field px-3 py-2.5 text-[13px] leading-relaxed outline-none placeholder:text-faint focus:border-accent focus:bg-surface phone:h-[40vh]"
            />
            {raw.length > IMPORT_CHARS && (
              <p className="mt-2 text-[12px] text-muted">Sa réponse est très longue : Orion lit les {IMPORT_CHARS.toLocaleString("fr-FR")} premiers caractères.</p>
            )}
            {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
            <div className="mt-4 flex justify-end">
              <button disabled={!raw.trim()} onClick={() => void sortNow()} className="send-button rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40">
                Continuer
              </button>
            </div>
          </>
        )}

        {step === "sorting" && (
          <>
            <StepTitle n={4}>Orion trie</StepTitle>
            <p className="mt-4 flex items-start gap-2 text-[13px] leading-relaxed text-muted" role="status">
              <Loader2 size={15} className="mt-0.5 shrink-0 animate-spin" /> Orion trie… Il garde ce qui compte et met de côté ce qui ne doit pas être gardé.
            </p>
          </>
        )}

        {(step === "review" || step === "writing") && sort && plan && (
          <>
            <StepTitle n={5}>Relis avant d'ajouter</StepTitle>
            {sort.sortedBy === "rules" && (
              <p className="mt-2 rounded-xl bg-field px-3 py-2 text-[12px] leading-relaxed text-muted">
                Orion n'a pas pu trier tout seul : voici la liste telle quelle. Coche ce que tu veux garder.
              </p>
            )}
            <div className="mt-3 space-y-2">
              <Gauge label="Ce qu'Orion sait de toi" used={plan.used.user} limit={sort.limits.user} />
              <Gauge label="Ses notes" used={plan.used.memory} limit={sort.limits.memory} />
            </div>

            <FactSection title="Sur toi" facts={facts.filter((f) => f.target === "user" && !f.reason)} {...rowProps()} />
            <FactSection title="Dans ses notes" facts={facts.filter((f) => f.target === "memory" && !f.reason)} {...rowProps()} />
            <FactSection title="Mis de côté" folded facts={facts.filter((f) => f.target !== "skip" && f.reason)} {...rowProps()} />
            <FactSection title="Jamais gardé" folded facts={facts.filter((f) => f.target === "skip")} {...rowProps()} />

            {(plan.overflow.length > 0 || (sort.documents && rest.length > 0)) && (
              <div className="mt-4 rounded-xl border border-border px-3 py-2.5">
                {plan.overflow.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 flex-1 text-[13px]">Plus de place pour {plural(plan.overflow.length, "souvenir", "souvenirs")}.</p>
                    <button
                      onClick={() => void fit()}
                      disabled={busy}
                      className="flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-[13px] font-medium hover:bg-hover disabled:opacity-40"
                    >
                      {fitting && <Loader2 size={14} className="animate-spin" />} Faire tenir
                    </button>
                  </div>
                )}
                {sort.documents && rest.length > 0 && (
                  <label className={`flex items-center gap-3 text-[13px] ${plan.overflow.length > 0 ? "mt-2.5" : ""}`}>
                    <span className="min-w-0 flex-1 text-muted">Garder le reste dans tes documents. Tes agents le liront au besoin.</span>
                    <input type="checkbox" role="switch" checked={keepRest} onChange={(e) => setKeepRest(e.target.checked)} className="size-4 shrink-0 accent-[var(--accent)]" />
                  </label>
                )}
              </div>
            )}

            {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}

            <div className="mt-5 flex items-center justify-end gap-2">
              {step === "writing" && (
                <p className="mr-auto flex items-center gap-2 text-[13px] text-muted" role="status">
                  <Loader2 size={15} className="animate-spin" /> Orion range ses souvenirs…
                </p>
              )}
              <button onClick={onClose} disabled={busy} className="rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40">
                Annuler
              </button>
              <button onClick={() => void add()} disabled={busy || count === 0} className="send-button rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40">
                Ajouter {plural(count, "souvenir", "souvenirs")}
              </button>
            </div>
          </>
        )}

        {step === "done" && result && (
          <>
            <p className="mt-2 text-[14px] leading-relaxed">
              {result.added.length
                ? `C'est fait : Orion connaît maintenant ${plural(result.added.length, "chose", "choses")} de plus sur toi. Ça compte dès ta prochaine conversation.`
                : "Rien n'a été ajouté à la mémoire d'Orion."}
            </p>
            {result.document && (
              <p className="mt-2 flex items-start gap-2 text-[13px] text-muted">
                <FileText size={14} className="mt-0.5 shrink-0" /> Le reste est dans tes documents : « {result.document.name} ».
              </p>
            )}
            {result.intruders > 0 && (
              <p className="mt-2 text-[13px] text-muted">
                Pendant le tri, la mémoire d'Orion avait déjà pris {plural(result.intruders, "ligne collée", "lignes collées")} sans ton accord : c'est retiré.
              </p>
            )}
            {result.missing.length > 0 && (
              <div className="mt-3 rounded-xl bg-field px-3 py-2.5 text-[13px]">
                <p className="text-warn-text">{result.missing.length > 1 ? "Ces souvenirs n'ont pas été recopiés tels quels" : "Ce souvenir n'a pas été recopié tel quel"} : vérifie dans sa mémoire.</p>
                <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-muted">
                  {result.missing.map((text) => (
                    <li key={text}>{text}</li>
                  ))}
                </ul>
              </div>
            )}
            {result.refused.length > 0 && (
              <FactSection title="Jamais gardé" facts={facts.filter((f) => result.refused.includes(f.id))} {...rowProps()} />
            )}
            {result.added.length > 0 && (
              <p className="mt-4 text-[13px] text-muted">
                Tu peux maintenant effacer ces souvenirs chez {who.name}, dans ses réglages{source === "other" ? "" : " (Mémoire)"}.
              </p>
            )}
            {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}
            <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
              {result.added.length > 0 && (
                <button onClick={onShowMemory} disabled={undoing} className="mr-auto rounded-full px-3 py-2 text-[13px] font-medium text-accent hover:bg-hover disabled:opacity-40">
                  Voir sa mémoire
                </button>
              )}
              {(result.added.length > 0 || result.document) && (
                <button
                  onClick={() => void undo()}
                  disabled={undoing}
                  className="flex items-center gap-1.5 rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40"
                >
                  {undoing && <Loader2 size={14} className="animate-spin" />} Annuler l'import
                </button>
              )}
              <button onClick={onClose} disabled={undoing} className="send-button rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40">
                Fermer
              </button>
            </div>
          </>
        )}

        {step === "undone" && (
          <>
            <p className="mt-2 text-[14px] leading-relaxed">C'est annulé : la mémoire d'Orion est comme avant l'import.</p>
            <div className="mt-6 flex justify-end">
              <button onClick={onClose} className="send-button rounded-full px-4 py-2 text-[13px] font-medium">
                Fermer
              </button>
            </div>
          </>
        )}

        {(step === "source" || step === "ask" || step === "undone") && error && <p className="mt-4 text-[13px] text-danger">{error}</p>}
      </div>
    </Modal>
  );

  /** Ce que chaque ligne sait faire : cocher, corriger, changer de section, écarter. */
  function rowProps(): RowActions {
    return {
      locked: busy || step === "done",
      editing,
      menu,
      // Passer à un autre souvenir sans avoir quitté le champ (iPhone) : la correction du premier compte.
      onEdit: (id) => {
        const correction = takePending();
        if (correction && correction.id !== id) setFacts((list) => withCorrection(list, correction));
        setEditing(id);
      },
      onDraft: (id, text) => {
        pending.current = text === null ? null : { id, text };
      },
      onMenu: setMenu,
      onChange: change,
    };
  }
}

function StepTitle({ n, children }: { n: number; children: ReactNode }) {
  return (
    <h3 className="mt-1 text-[14px] font-semibold">
      <span className="mr-1.5 text-faint">{n}.</span>
      {children}
    </h3>
  );
}

/** « Ce qu'Orion sait de toi : 1 120 / 1 375 caractères », avec ce qui sera ajouté. */
function Gauge({ label, used, limit }: { label: string; used: number; limit: number }) {
  const full = used / limit;
  return (
    <div>
      <p className={`text-[12px] ${full > 1 ? "text-danger" : "text-muted"}`}>
        {label} : {used.toLocaleString("fr-FR")} / {limit.toLocaleString("fr-FR")} caractères
      </p>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-field">
        <div className={`h-full rounded-full ${full > 1 ? "bg-danger" : "bg-accent"}`} style={{ width: `${Math.min(100, full * 100)}%` }} />
      </div>
    </div>
  );
}

type RowActions = {
  locked: boolean;
  editing: string | null;
  menu: string | null;
  onEdit: (id: string | null) => void;
  /** Ce qu'on tape dans la correction, à chaque frappe ; null : validée ou abandonnée. */
  onDraft: (id: string, text: string | null) => void;
  onMenu: (id: string | null) => void;
  onChange: (id: string, patch: Partial<ImportedFact>) => void;
};

/** Une section de la relecture ; « Mis de côté » et « Jamais gardé » sont repliées. */
function FactSection({ title, facts, folded = false, ...actions }: { title: string; facts: ImportedFact[]; folded?: boolean } & RowActions) {
  const [open, setOpen] = useState(!folded);
  if (!facts.length) return null;
  const checked = facts.filter((f) => f.checked).length;
  return (
    <section className="mt-5">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-baseline gap-2 text-left" aria-expanded={open}>
        <ChevronDown size={14} className={`shrink-0 self-center text-faint transition-transform ${open ? "" : "-rotate-90"}`} />
        <h4 className="text-[13px] font-semibold">{title}</h4>
        <span className="ml-auto text-[11px] text-faint">{facts[0].target === "skip" ? facts.length : `${checked} / ${facts.length}`}</span>
      </button>
      {open && (
        <ul className="mt-2 space-y-1.5">
          {facts.map((fact) => (
            <FactRow key={fact.id} fact={fact} {...actions} />
          ))}
        </ul>
      )}
    </section>
  );
}

function FactRow({ fact, locked, editing, menu, onEdit, onDraft, onMenu, onChange }: { fact: ImportedFact } & RowActions) {
  const [draft, setDraft] = useState(fact.text);
  const never = fact.target === "skip";
  const other: MemoryTarget = fact.target === "user" ? "memory" : "user";
  const commit = () => {
    const text = cleanFact(draft);
    onDraft(fact.id, null);
    if (text) onChange(fact.id, { text });
    else setDraft(fact.text);
    onEdit(null);
  };

  if (never) {
    return (
      <li className="flex items-start gap-2.5 rounded-xl border border-border px-3 py-2">
        <ShieldAlert size={15} className="mt-0.5 shrink-0 text-faint" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium">{fact.reason === "secret" ? `${REASONS.secret} : ${fact.secret ?? "un secret"}` : REASONS.refused}</p>
          <p className="mt-0.5 text-[12px] break-words text-faint">{fact.text}</p>
        </div>
      </li>
    );
  }

  return (
    <li className={`flex items-start gap-2.5 rounded-xl border border-border px-3 py-2 ${fact.checked ? "" : "opacity-70"}`}>
      <input
        type="checkbox"
        checked={fact.checked}
        disabled={locked}
        onChange={(e) => onChange(fact.id, { checked: e.target.checked })}
        className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]"
        aria-label={fact.checked ? `Ne pas garder : ${fact.text}` : `Garder : ${fact.text}`}
      />
      <div className="min-w-0 flex-1">
        {editing === fact.id ? (
          <textarea
            autoFocus
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              onDraft(fact.id, e.target.value);
            }}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                commit();
              }
            }}
            maxLength={400}
            rows={2}
            className="selectable w-full resize-none rounded-lg border border-accent bg-surface px-2 py-1 text-[13px] leading-relaxed outline-none"
            aria-label="Corriger ce souvenir"
          />
        ) : (
          <button
            disabled={locked}
            onClick={() => {
              setDraft(fact.text);
              onEdit(fact.id);
            }}
            className="block w-full text-left text-[13px] leading-relaxed break-words disabled:cursor-default"
            title="Corriger"
          >
            {fact.text}
          </button>
        )}
        <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-faint">
          {fact.reason !== "health" && <span className="rounded-full bg-field px-1.5 py-px text-muted">{categoryLabel(fact.category)}</span>}
          {fact.reason && <span className="text-muted">{REASONS[fact.reason]}</span>}
          {fact.reason && fact.learned && <span aria-hidden="true">·</span>}
          {fact.learned && <span>appris en {learnedLabel(fact.learned)}</span>}
        </p>
      </div>
      <div className="relative shrink-0">
        <button
          onClick={() => onMenu(menu === fact.id ? null : fact.id)}
          disabled={locked}
          className="touch-target -my-1 rounded-lg p-1 text-faint hover:bg-hover hover:text-text disabled:opacity-40"
          aria-label="Plus d'options"
        >
          <MoreHorizontal size={15} />
        </button>
        {menu === fact.id && (
          <Menu onClose={() => onMenu(null)} className="top-full right-0 mt-1" label="Ce souvenir">
            <MenuItem
              label={other === "memory" ? "Mettre dans ses notes" : "Mettre sur toi"}
              onClick={() => {
                onChange(fact.id, { target: other, checked: true, ...(fact.reason === "room" ? { reason: undefined } : {}) });
                onMenu(null);
              }}
            />
            <MenuItem
              label="Écarter"
              onClick={() => {
                onChange(fact.id, { checked: false });
                onMenu(null);
              }}
            />
          </Menu>
        )}
      </div>
    </li>
  );
}
