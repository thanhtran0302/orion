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
      <p className={labelClass}>Who uses it</p>
      <p className="mt-0.5 text-[12px] text-muted">It goes with every task of these agents, who follow it when the task matches.</p>
      <AgentPicker value={holders} onChange={(ids) => void assign(ids)} />

      <p className={labelClass}>How it works</p>
      {method === null ? (
        !error && (
          <p className="mt-2 flex items-center gap-2 text-[13px] text-muted">
            <Loader2 size={14} className="animate-spin" /> Reading the method…
          </p>
        )
      ) : (
        <Method text={method || "_No written method._"} />
      )}
      {skill.origin === "base" && <p className="mt-2 text-[12px] text-faint">Comes with your server: it can't be deleted, but you choose who uses it.</p>}
      {skill.origin === "added" && <p className="mt-2 text-[12px] text-faint">Added from a catalog: its method is its author's.</p>}
      {skill.update && onUpdate && (
        <div className="mt-3 flex items-center gap-3 rounded-xl bg-accent-soft px-3 py-2.5 text-[13px]">
          <RefreshCw size={15} className="shrink-0 text-accent" />
          <span className="min-w-0 flex-1">Its author has written a new version.</span>
          <button onClick={onUpdate} className="shrink-0 font-medium text-accent hover:underline">
            Update
          </button>
        </div>
      )}

      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}

      <div className="mt-6 flex items-center gap-2">
        {skill.origin !== "base" && (
          <button
            disabled={busy}
            onClick={async () => {
              if (!window.confirm(`Delete “${skill.title}”? No agent will use it anymore.`)) return;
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
            {busy ? "Deleting…" : "Delete"}
          </button>
        )}
        <button disabled={method === null} onClick={() => setEditing(true)} className="ml-auto rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40">
          Edit
        </button>
        <button onClick={onClose} className="send-button rounded-full px-4 py-2 text-[13px] font-medium">
          Close
        </button>
      </div>
    </Modal>
  );
}

const EXAMPLE = `When to use it: to book an appointment at the passport office.

1. Open the passport office's website, “Book an appointment” section.
2. Slots open at 8 a.m.: be there at 8 sharp.
3. Pick the reason, then the first free slot.

Pitfalls: the page reloads by itself, don't confirm twice.
Check: a confirmation email arrives.`;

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
      title={initial ? `Edit “${initial.title}”` : "New skill"}
      subtitle={initial ? undefined : "A method your agents will follow, in simple steps, for a recurring task."}
      onClose={onCancel}
      width="max-w-lg"
    >
      <label className={labelClass} htmlFor="skill-title">Title</label>
      <input id="skill-title" value={draft.title} onChange={(e) => set({ title: e.target.value })} placeholder="Book an appointment at the passport office" maxLength={80} className={inputClass} autoFocus />

      <label className={labelClass} htmlFor="skill-summary">What it's for</label>
      <input id="skill-summary" value={draft.summary} onChange={(e) => set({ summary: e.target.value })} placeholder="Finds and books the first free slot." maxLength={200} className={inputClass} />

      <label className={labelClass} htmlFor="skill-method">The method</label>
      {methodEditable ? (
        <>
          <p className="mt-0.5 text-[12px] text-muted">When to use it, the steps, the pitfalls, and how to check it's done. Never a password.</p>
          <textarea id="skill-method" value={draft.method} onChange={(e) => set({ method: e.target.value })} rows={10} maxLength={20_000} placeholder={EXAMPLE} className={fieldClass("resize-none leading-relaxed")} />
        </>
      ) : (
        <p className="mt-1 text-[12px] text-muted">Its author's: it can't be edited from here. Write your own skill instead.</p>
      )}

      {!initial && (
        <>
          <p className={labelClass}>Who uses it</p>
          <AgentPicker value={holders} onChange={setHolders} />
        </>
      )}

      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}

      <div className="mt-6 flex justify-end gap-2">
        <button onClick={onCancel} className="rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover">
          Cancel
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
          {saving ? "Saving…" : initial ? "Save" : "Create"}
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
        <ShieldAlert size={16} className="mt-0.5 shrink-0" /> This skill isn't safe: it can't be installed.
      </p>
    );
  if (preview.check === "warn")
    return (
      <div className={`${box} border border-warn-border bg-warn-bg text-warn-text`}>
        <AlertTriangle size={16} className="mt-0.5 shrink-0" />
        <div>
          <p className="font-medium">The check found points to read before installing.</p>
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
        <AlertTriangle size={16} className="mt-0.5 shrink-0" /> The check couldn't run.
      </p>
    );
  return (
    <p className={`${box} bg-ok/10 text-ok`}>
      <ShieldCheck size={16} className="mt-0.5 shrink-0" /> Checked: nothing to report.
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
        {sourceLabel(item.source, item.official)} · written by its author; once installed, Orion gives it a title in your language.
      </p>

      {!preview && !error && (
        <p className="mt-4 flex items-center gap-2 text-[13px] text-muted">
          <Loader2 size={14} className="animate-spin" /> Checking…
        </p>
      )}

      {preview && (
        <>
          <Check_ preview={preview} />
          {preview.hasCode && (
            <p className="mt-2 flex items-start gap-2.5 rounded-xl border border-warn-border bg-warn-bg text-warn-text px-3 py-2.5 text-[13px]">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              It relies on programs your agents can't run: only its written method will help them, and it may not work well.
            </p>
          )}

          <button onClick={() => setShowMethod((v) => !v)} className="mt-4 text-[13px] font-medium text-accent hover:underline">
            {showMethod ? "Hide the method" : "Show the method"}
          </button>
          {showMethod && <Method text={preview.method || "_No written method._"} />}

          {item.installed ? (
            <p className="mt-4 flex items-center gap-2 text-[13px] text-ok">
              <CheckCircle2 size={14} /> Already in your library.
            </p>
          ) : (
            preview.check !== "block" && (
              <>
                <p className={labelClass}>Who will use it</p>
                <AgentPicker value={holders} onChange={setHolders} disabled={installing} />
                {needsAgreement && (
                  <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-[13px]">
                    <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5" disabled={installing} />
                    I've read the above: install it anyway.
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
          {item.installed ? "Close" : "Cancel"}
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
            {installing ? "Installing… (up to a minute)" : "Install"}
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
    <Modal title={several ? "Updates available" : "Update available"} subtitle="A new version, written by the skill's author." onClose={updating ? undefined : onClose} width="max-w-lg">
      {!updates && !error && (
        <p className="mt-4 flex items-center gap-2 text-[13px] text-muted">
          <Loader2 size={14} className="animate-spin" /> Checking for new versions…
        </p>
      )}
      {updates?.length === 0 && <p className="mt-4 text-[13px] text-muted">Your skills are up to date.</p>}
      {updates?.map((u) => (
        <section key={u.name} className="mt-4">
          <p className="text-[14px] font-medium">{u.title}</p>
          <Check_ preview={u} />
          {u.hasCode && (
            <p className="mt-2 flex items-start gap-2.5 rounded-xl border border-warn-border bg-warn-bg px-3 py-2.5 text-[13px] text-warn-text">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              It relies on programs your agents can't run: only its written method will help them.
            </p>
          )}
        </section>
      ))}
      {several && !blocked && <p className="mt-4 text-[12px] text-faint">Your server updates them all together.</p>}
      {blocked && <p className="mt-4 text-[13px] text-danger">Nothing can be updated while “{blocked.title}” is there: delete it to update the others.</p>}
      {updates && updates.length > 0 && !blocked && needsAgreement && (
        <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-[13px]">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5" disabled={updating} />
          I've read the above: update anyway.
        </label>
      )}

      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}

      <div className="mt-6 flex justify-end gap-2">
        <button disabled={updating} onClick={onClose} className="rounded-full border border-border px-4 py-2 text-[13px] font-medium hover:bg-hover disabled:opacity-40">
          {updates?.length === 0 ? "Close" : "Later"}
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
            {updating ? "Updating… (a few minutes at most)" : several ? `Update all (${updates.length})` : "Update"}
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
        The methods {name} follows when a task matches. To add some to the library or write your own: “Skills”, in the menu at the bottom left.
      </p>
      {list.length === 0 ? (
        <p className="mt-4 text-center text-[13px] text-muted">The library is empty for now.</p>
      ) : (
        <>
          {list.length >= 8 && (
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search skills" className={inputClass} />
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
            {shown.length === 0 && <p className="px-3 py-4 text-center text-[13px] text-muted">No matching skills.</p>}
          </div>
          <p className="mt-2 text-[12px] text-faint">{value.length === 0 ? "None yet." : `${value.length} skill${value.length === 1 ? "" : "s"}.`}</p>
        </>
      )}
    </>
  );
}
