import { useEffect, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Loader2, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MASTER_ID, type Agent, type HubSkill, type Skill, type SkillDraft, type SkillPreview, type SkillUpdate } from "@shared/types";
import { useAgents } from "../lib/agents";
import { holdersOf, readableName, sourceLabel } from "../lib/skills";
import { updatedNotice } from "@shared/skills";
import { AgentAvatar } from "./AgentAvatar";
import { Modal, inputClass, fieldClass, ipcError, labelClass } from "./Modal";

const orion = window.orion;
const plugins = [remarkGfm];

/** Choisir des agents : une pastille par agent (Orion d'abord), cochée ou non. */
export function AgentPicker({ value, onChange, disabled }: { value: string[]; onChange: (ids: string[]) => void; disabled?: boolean }) {
  const agents = useAgents();
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  return (
    <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Agents">
      {agents.map((a) => {
        const on = value.includes(a.id);
        return (
          <button
            key={a.id}
            type="button"
            role="checkbox"
            aria-checked={on}
            disabled={disabled}
            onClick={() => toggle(a.id)}
            className={`flex items-center gap-1.5 rounded-full border py-1 pr-3 pl-1 text-[13px] disabled:opacity-50 ${on ? "border-accent bg-accent-soft text-text" : "border-border text-muted hover:text-text"}`}
          >
            <AgentAvatar agent={a} size={20} />
            {a.name}
            {on && <Check size={13} className="text-accent" />}
          </button>
        );
      })}
    </div>
  );
}

/** La méthode, mise en page (Markdown), dans un cadre qui défile. */
function Method({ text }: { text: string }) {
  return (
    <div className="md selectable mt-2 max-h-72 overflow-y-auto rounded-xl border border-border bg-bg px-3 py-2 text-[13px]">
      <Markdown remarkPlugins={plugins}>{text}</Markdown>
    </div>
  );
}

/**
 * Un savoir-faire de la bibliothèque : qui s'en sert (changé tout de suite), comment il fait, et de quoi le modifier
 * (ceux écrits pour toi) ou le supprimer (sauf ceux de base).
 */
export function SkillDetail({ skill, onClose, onUpdate }: { skill: Skill; onClose: () => void; onUpdate?: () => void }) {
  const agents = useAgents();
  const [holders, setHolders] = useState(() => holdersOf(skill.name, agents).map((a) => a.id));
  const [method, setMethod] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void orion.skills.method(skill.name).then(setMethod, (e) => setError(ipcError(e)));
  }, [skill.name]);

  const assign = async (ids: string[]) => {
    setHolders(ids);
    setError(null);
    try {
      await orion.skills.assign(skill.name, ids);
    } catch (e) {
      setError(ipcError(e));
    }
  };

  if (editing && method !== null)
    return (
      <SkillEditor
        initial={{ title: skill.title, summary: skill.summary, method }}
        methodEditable={skill.origin === "learned"}
        onCancel={() => setEditing(false)}
        onSave={async (draft) => {
          const changes: Partial<SkillDraft> = { title: draft.title, summary: draft.summary, ...(skill.origin === "learned" && draft.method !== method ? { method: draft.method } : {}) };
          await orion.skills.update(skill.name, changes);
          if (changes.method) setMethod(changes.method);
          setEditing(false);
        }}
      />
    );

  return (
    <Modal title={skill.title} subtitle={skill.summary} onClose={onClose} width="max-w-lg">
      <p className={labelClass}>Qui s'en sert</p>
      <p className="mt-0.5 text-[12px] text-muted">Il part avec chaque tâche de ces agents, qui le suivent quand la tâche y correspond.</p>
      <AgentPicker value={holders} onChange={(ids) => void assign(ids)} />

      <p className={labelClass}>Comment il fait</p>
      {method === null ? (
        !error && (
          <p className="mt-2 flex items-center gap-2 text-[13px] text-muted">
            <Loader2 size={14} className="animate-spin" /> Lecture de la méthode…
          </p>
        )
      ) : (
        <Method text={method || "_Pas de méthode écrite._"} />
      )}
      {skill.origin === "base" && <p className="mt-2 text-[12px] text-faint">Fourni avec ton serveur : il ne se supprime pas, mais tu choisis qui s'en sert.</p>}
      {skill.origin === "added" && <p className="mt-2 text-[12px] text-faint">Ajouté depuis un catalogue : sa méthode est celle de son auteur.</p>}
      {skill.update && onUpdate && (
        <div className="mt-3 flex items-center gap-3 rounded-xl bg-accent-soft px-3 py-2.5 text-[13px]">
          <RefreshCw size={15} className="shrink-0 text-accent" />
          <span className="min-w-0 flex-1">Son auteur en a écrit une nouvelle version.</span>
          <button onClick={onUpdate} className="shrink-0 font-medium text-accent hover:underline">
            Mettre à jour
          </button>
        </div>
      )}

      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}

      <div className="mt-6 flex items-center gap-2">
        {skill.origin !== "base" && (
          <button
            disabled={busy}
            onClick={async () => {
              if (!window.confirm(`Supprimer « ${skill.title} » ? Plus aucun agent ne s'en servira.`)) return;
              setBusy(true);
              setError(null);
              try {
                await orion.skills.remove(skill.name);
                onClose();
              } catch (e) {
                setError(ipcError(e));
                setBusy(false);
              }
            }}
            className="rounded-full px-3 py-2 text-[13px] font-medium text-danger hover:bg-hover disabled:opacity-50"
          >
            {busy ? "Suppression…" : "Supprimer"}
          </button>
        )}
        <button disabled={method === null} onClick={() => setEditing(true)} className="ml-auto rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40">
          Modifier
        </button>
        <button onClick={onClose} className="send-button rounded-full px-4 py-2 text-[13px] font-medium">
          Fermer
        </button>
      </div>
    </Modal>
  );
}

const EXAMPLE = `Quand s'en servir : pour prendre un rendez-vous en préfecture.

1. Ouvrir le site de la préfecture, rubrique « Prendre rendez-vous ».
2. Les créneaux s'ouvrent à 8 h : y aller à 8 h pile.
3. Choisir le motif, puis le premier créneau libre.

Pièges : la page se recharge seule, ne pas valider deux fois.
Vérifier : un mail de confirmation arrive.`;

/** Écrire un savoir-faire (ou le modifier) : son titre, à quoi il sert, la méthode ; et, s'il est nouveau, qui le reçoit. */
export function SkillEditor({
  initial,
  methodEditable = true,
  onSave,
  onCancel,
}: {
  initial?: SkillDraft;
  methodEditable?: boolean;
  onSave: (draft: SkillDraft, agentIds: string[]) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<SkillDraft>(initial ?? { title: "", summary: "", method: "" });
  const [holders, setHolders] = useState<string[]>([MASTER_ID]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<SkillDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const ready = draft.title.trim() && draft.summary.trim() && draft.method.trim();

  return (
    <Modal
      title={initial ? `Modifier « ${initial.title} »` : "Nouveau savoir-faire"}
      subtitle={initial ? undefined : "Une méthode que tes agents suivront, en étapes simples, pour une tâche qui revient."}
      onClose={onCancel}
      width="max-w-lg"
    >
      <label className={labelClass} htmlFor="skill-title">Titre</label>
      <input id="skill-title" value={draft.title} onChange={(e) => set({ title: e.target.value })} placeholder="Prendre rendez-vous à la préfecture" maxLength={80} className={inputClass} autoFocus />

      <label className={labelClass} htmlFor="skill-summary">À quoi il sert</label>
      <input id="skill-summary" value={draft.summary} onChange={(e) => set({ summary: e.target.value })} placeholder="Trouve et réserve le premier créneau libre." maxLength={200} className={inputClass} />

      <label className={labelClass} htmlFor="skill-method">La méthode</label>
      {methodEditable ? (
        <>
          <p className="mt-0.5 text-[12px] text-muted">Quand s'en servir, les étapes, les pièges, et comment vérifier que c'est fait. Jamais de mot de passe.</p>
          <textarea id="skill-method" value={draft.method} onChange={(e) => set({ method: e.target.value })} rows={10} maxLength={20_000} placeholder={EXAMPLE} className={fieldClass("resize-none leading-relaxed")} />
        </>
      ) : (
        <p className="mt-1 text-[12px] text-muted">Celle de son auteur : elle ne se modifie pas d'ici. Écris plutôt ton propre savoir-faire.</p>
      )}

      {!initial && (
        <>
          <p className={labelClass}>Qui s'en sert</p>
          <AgentPicker value={holders} onChange={setHolders} />
        </>
      )}

      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}

      <div className="mt-6 flex justify-end gap-2">
        <button onClick={onCancel} className="rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover">
          Annuler
        </button>
        <button
          disabled={!ready || saving}
          onClick={async () => {
            setSaving(true);
            setError(null);
            try {
              await onSave({ title: draft.title.trim(), summary: draft.summary.trim(), method: draft.method.trim() }, holders);
            } catch (e) {
              setError(ipcError(e));
              setSaving(false);
            }
          }}
          className="send-button rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40"
        >
          {saving ? "Enregistrement…" : initial ? "Enregistrer" : "Créer"}
        </button>
      </div>
    </Modal>
  );
}

/** Ce que la vérification du serveur a dit, en mots simples. */
function Check_({ preview }: { preview: Pick<SkillPreview, "check" | "warnings"> }) {
  const box = "mt-4 flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-[13px]";
  if (preview.check === "block")
    return (
      <p className={`${box} bg-danger/10 text-danger`}>
        <ShieldAlert size={16} className="mt-0.5 shrink-0" /> Ce savoir-faire n'est pas sûr : il ne peut pas être installé.
      </p>
    );
  if (preview.check === "warn")
    return (
      <div className={`${box} border border-warn-border bg-warn-bg text-warn-text`}>
        <AlertTriangle size={16} className="mt-0.5 shrink-0" />
        <div>
          <p className="font-medium">La vérification a relevé des points à lire avant d'installer.</p>
          {preview.warnings.length > 0 && (
            <ul className="mt-1 list-disc pl-4 text-[12px] text-muted">
              {preview.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
    );
  if (preview.check === "unknown")
    return (
      <p className={`${box} bg-field text-muted`}>
        <AlertTriangle size={16} className="mt-0.5 shrink-0" /> La vérification n'a pas pu se faire.
      </p>
    );
  return (
    <p className={`${box} bg-ok/10 text-ok`}>
      <ShieldCheck size={16} className="mt-0.5 shrink-0" /> Vérifié : rien à signaler.
    </p>
  );
}

/** L'aperçu d'un savoir-faire d'un catalogue : la vérification, la méthode, qui le recevra, et « Installer ». */
export function HubPreview({ item, onClose, onInstalled }: { item: HubSkill; onClose: () => void; onInstalled: (skill: Skill, agents: Agent[]) => void }) {
  const agents = useAgents();
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [holders, setHolders] = useState<string[]>([MASTER_ID]);
  const [agreed, setAgreed] = useState(false);
  const [showMethod, setShowMethod] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void orion.skills.preview(item.id).then(setPreview, (e) => setError(ipcError(e)));
  }, [item.id]);

  const needsAgreement = Boolean(preview && (preview.check === "warn" || preview.hasCode));
  const canInstall = preview && preview.check !== "block" && !item.installed && (!needsAgreement || agreed) && !installing;

  return (
    <Modal title={readableName(item.name)} subtitle={item.summary || undefined} onClose={installing ? undefined : onClose} width="max-w-lg">
      <p className="mt-2 text-[12px] text-faint">
        {sourceLabel(item.source, item.official)} · écrit en anglais par son auteur ; une fois installé, Orion lui donne un titre en français.
      </p>

      {!preview && !error && (
        <p className="mt-4 flex items-center gap-2 text-[13px] text-muted">
          <Loader2 size={14} className="animate-spin" /> Vérification en cours…
        </p>
      )}

      {preview && (
        <>
          <Check_ preview={preview} />
          {preview.hasCode && (
            <p className="mt-2 flex items-start gap-2.5 rounded-xl border border-warn-border bg-warn-bg text-warn-text px-3 py-2.5 text-[13px]">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              Il s'appuie sur des programmes que tes agents ne peuvent pas lancer : seule sa méthode écrite leur servira, et il risque de mal marcher.
            </p>
          )}

          <button onClick={() => setShowMethod((v) => !v)} className="mt-4 text-[13px] font-medium text-accent hover:underline">
            {showMethod ? "Masquer la méthode" : "Voir la méthode"}
          </button>
          {showMethod && <Method text={preview.method || "_Pas de méthode écrite._"} />}

          {item.installed ? (
            <p className="mt-4 flex items-center gap-2 text-[13px] text-ok">
              <CheckCircle2 size={14} /> Déjà dans ta bibliothèque.
            </p>
          ) : (
            preview.check !== "block" && (
              <>
                <p className={labelClass}>Qui s'en servira</p>
                <AgentPicker value={holders} onChange={setHolders} disabled={installing} />
                {needsAgreement && (
                  <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-[13px]">
                    <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5" disabled={installing} />
                    J'ai lu ce qui précède : je l'installe quand même.
                  </label>
                )}
              </>
            )
          )}
        </>
      )}

      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}

      <div className="mt-6 flex justify-end gap-2">
        <button disabled={installing} onClick={onClose} className="rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40">
          {item.installed ? "Fermer" : "Annuler"}
        </button>
        {!item.installed && (
          <button
            disabled={!canInstall}
            onClick={async () => {
              setInstalling(true);
              setError(null);
              try {
                const skill = await orion.skills.install(item.id, holders);
                onInstalled(skill, agents.filter((a) => holders.includes(a.id)));
              } catch (e) {
                setError(ipcError(e));
                setInstalling(false);
              }
            }}
            className="send-button flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40"
          >
            {installing && <Loader2 size={14} className="animate-spin" />}
            {installing ? "Installation… (jusqu'à une minute)" : "Installer"}
          </button>
        )}
      </div>
    </Modal>
  );
}

/**
 * « Mettre à jour » les savoir-faire des catalogues (ticket #22) : la vérification de chaque nouvelle version, comme
 * avant une installation. Le serveur les met toutes à jour d'un coup : une seule case et un seul bouton.
 */
export function SkillUpdates({ onClose, onDone }: { onClose: () => void; onDone: (notice: string) => void }) {
  const [updates, setUpdates] = useState<SkillUpdate[] | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void orion.skills.updates().then(setUpdates, (e) => setError(ipcError(e)));
  }, []);

  const blocked = updates?.find((u) => u.check === "block");
  const needsAgreement = Boolean(updates?.some((u) => u.check !== "ok" || u.hasCode));
  const canUpdate = updates && updates.length > 0 && !blocked && (!needsAgreement || agreed) && !updating;
  const several = (updates?.length ?? 0) > 1;

  return (
    <Modal title={several ? "Mises à jour disponibles" : "Mise à jour disponible"} subtitle="Une nouvelle version, écrite par l'auteur du savoir-faire." onClose={updating ? undefined : onClose} width="max-w-lg">
      {!updates && !error && (
        <p className="mt-4 flex items-center gap-2 text-[13px] text-muted">
          <Loader2 size={14} className="animate-spin" /> Vérification des nouvelles versions…
        </p>
      )}
      {updates?.length === 0 && <p className="mt-4 text-[13px] text-muted">Tes savoir-faire sont à jour.</p>}
      {updates?.map((u) => (
        <section key={u.name} className="mt-4">
          <p className="text-[14px] font-medium">{u.title}</p>
          <Check_ preview={u} />
          {u.hasCode && (
            <p className="mt-2 flex items-start gap-2.5 rounded-xl border border-warn-border bg-warn-bg px-3 py-2.5 text-[13px] text-warn-text">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              Il s'appuie sur des programmes que tes agents ne peuvent pas lancer : seule sa méthode écrite leur servira.
            </p>
          )}
        </section>
      ))}
      {several && !blocked && <p className="mt-4 text-[12px] text-faint">Ton serveur les met toutes à jour ensemble.</p>}
      {blocked && <p className="mt-4 text-[13px] text-danger">Rien ne peut être mis à jour tant que « {blocked.title} » est là : supprime-le pour mettre à jour les autres.</p>}
      {updates && updates.length > 0 && !blocked && needsAgreement && (
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-[13px]">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5" disabled={updating} />
          J'ai lu ce qui précède : je mets à jour quand même.
        </label>
      )}

      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}

      <div className="mt-6 flex justify-end gap-2">
        <button disabled={updating} onClick={onClose} className="rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40">
          {updates?.length === 0 ? "Fermer" : "Plus tard"}
        </button>
        {updates && updates.length > 0 && (
          <button
            disabled={!canUpdate}
            onClick={async () => {
              setUpdating(true);
              setError(null);
              try {
                const { updated, left } = await orion.skills.applyUpdates(needsAgreement && agreed);
                onDone(updatedNotice(updates, updated, left));
              } catch (e) {
                setError(ipcError(e));
                setUpdating(false);
              }
            }}
            className="send-button flex items-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40"
          >
            {updating && <Loader2 size={14} className="animate-spin" />}
            {updating ? "Mise à jour… (quelques minutes au plus)" : several ? `Tout mettre à jour (${updates.length})` : "Mettre à jour"}
          </button>
        )}
      </div>
    </Modal>
  );
}

/** Dans la fiche d'un agent : les savoir-faire de la bibliothèque, cochés pour ceux qu'il a (les siens d'abord). */
export function SkillChooser({ list, value, onChange, name }: { list: Skill[]; value: string[]; onChange: (names: string[]) => void; name: string }) {
  const [query, setQuery] = useState("");
  // L'ordre est figé à l'ouverture : une case cochée ne fait pas sauter la liste.
  const [first] = useState(() => new Set(value));
  const needle = query.trim().toLowerCase();
  const shown = list
    .filter((s) => !needle || `${s.title} ${s.summary}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(first.has(b.name)) - Number(first.has(a.name)));
  const toggle = (skill: string) => onChange(value.includes(skill) ? value.filter((v) => v !== skill) : [...value, skill]);

  return (
    <>
      <p className="mt-4 text-[12px] leading-relaxed text-muted">
        Les méthodes que {name} suit quand une tâche y correspond. Pour en ajouter à la bibliothèque ou écrire les tiennes : « Savoir-faire », dans le menu en bas à gauche.
      </p>
      {list.length === 0 ? (
        <p className="mt-4 text-center text-[13px] text-muted">La bibliothèque est vide pour l'instant.</p>
      ) : (
        <>
          {list.length >= 8 && (
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher un savoir-faire" className={inputClass} />
          )}
          <div className="mt-3 max-h-80 divide-y divide-border overflow-y-auto rounded-xl border border-border">
            {shown.map((s) => (
              <label key={s.name} className="flex cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-hover">
                <input type="checkbox" checked={value.includes(s.name)} onChange={() => toggle(s.name)} className="mt-1" />
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium">{s.title}</span>
                  <span className="block text-[12px] text-muted">{s.summary}</span>
                </span>
              </label>
            ))}
            {shown.length === 0 && <p className="px-3 py-4 text-center text-[13px] text-muted">Aucun savoir-faire ne correspond.</p>}
          </div>
          <p className="mt-2 text-[12px] text-faint">{value.length === 0 ? "Aucun pour l'instant." : `${value.length} savoir-faire.`}</p>
        </>
      )}
    </>
  );
}
