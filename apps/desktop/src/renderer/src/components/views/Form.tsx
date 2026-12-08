import { Check, Minus, Pencil, Plus, Send } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { FormField } from "@shared/views";
import { useDocuments } from "../../lib/documents";
import { putItem, say } from "../../lib/views";
import { ipcError } from "../Modal";
import { Action, dayLabel } from "./Frame";
import type { Body } from "./types";

type Values = Record<string, unknown>;

/**
 * Vue Formulaire (ticket 35) : les informations demandées d'un coup, préremplies avec ce que l'agent sait. L'envoi part
 * dans la conversation comme un message de l'utilisateur, lisible ; le formulaire se fige alors en résumé, et
 * « Modifier » le rouvre. Jamais de mot de passe ni de code : shared/views.ts écarte ces champs.
 */
export function FormBody({ view, items, live, conversationId }: Body) {
  const fields = (view.spec.fields as FormField[] | undefined) ?? [];
  const stored = items.find((x) => x.id === `${view.id}_values`)?.data;
  // Un nombre part de ce qu'il affiche (son minimum, sinon 0) : vide, il montrait 0 mais comptait comme non rempli.
  const initial = useMemo(
    () => Object.fromEntries(fields.map((f) => [f.id, f.value ?? (f.kind === "toggle" ? false : f.kind === "choice" && f.multiple ? [] : f.kind === "number" ? (f.min ?? 0) : "")])),
    [fields],
  );
  const [values, setValues] = useState<Values>(() => ({ ...initial, ...((stored?.values as Values | undefined) ?? {}) }));
  const [editing, setEditing] = useState(!stored?.submittedAt);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const documents = useDocuments().list;
  // Le formulaire du fil et celui de « Ouvrir en grand » sont deux formulaires (Frame), et un autre appareil peut aussi
  // l'envoyer. Envoyé ailleurs, celui-ci restait modifiable avec les valeurs d'avant, et « Envoyer » les renvoyait :
  // à chaque nouvel envoi gardé, il reprend ce qui est parti et se fige en résumé.
  const submittedAt = Number(stored?.submittedAt ?? 0);
  useEffect(() => {
    if (!submittedAt) return;
    setValues({ ...initial, ...((stored?.values as Values | undefined) ?? {}) });
    setEditing(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submittedAt]);

  const missing = fields.filter((f) => f.required && (values[f.id] === undefined || values[f.id] === "" || (Array.isArray(values[f.id]) && !(values[f.id] as unknown[]).length)));
  const invalid = fields.find((f) => {
    const v = values[f.id];
    if (typeof v !== "string" || !v) return false;
    if (f.kind === "email") return !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
    if (f.kind === "phone") return !/^[+\d][\d\s.()-]{5,}$/.test(v);
    return false;
  });
  const set = (id: string, v: unknown) => setValues((prev) => ({ ...prev, [id]: v }));
  const shown = (f: FormField, from: Values = values): string => {
    const v = from[f.id];
    if (Array.isArray(v)) return v.join(", ");
    if (typeof v === "boolean") return v ? "oui" : "non";
    if (f.kind === "date" && typeof v === "string") return dayLabel(v);
    if (f.kind === "document" && typeof v === "string") return documents.find((d) => d.id === v)?.name ?? v;
    return v === undefined || v === "" ? "—" : String(v);
  };

  const submit = async () => {
    // Entrée deux fois, ou sans conversation où l'envoyer : rien ne part (le bouton est déjà grisé dans ces cas).
    if (busy || !conversationId || missing.length || invalid) return;
    setBusy(true);
    setError(null);
    try {
      // Un nombre part borné, jamais vide : sur iPhone, toucher « Envoyer » ne fait pas quitter le champ.
      const sent: Values = { ...values };
      for (const f of fields) if (f.kind === "number") sent[f.id] = bounded(f, sent[f.id]);
      const lines = fields.filter((f) => sent[f.id] !== "" && sent[f.id] !== undefined).map((f) => `- ${f.label} : ${shown(f, sent)}`);
      if (live) await putItem(view.id, `${view.id}_values`, { values: sent, submittedAt: Date.now() });
      await say(conversationId, `Voici les informations pour « ${view.title || "le formulaire"} » :\n${lines.join("\n")}`);
      setValues(sent);
      setEditing(false);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <div className="flex flex-col gap-2">
        <p className="flex items-center gap-1.5 text-[13px] font-medium text-ok">
          <Check size={14} /> Envoyé
        </p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
          {fields.map((f) => (
            <div key={f.id} className="contents">
              <dt className="text-muted">{f.label}</dt>
              <dd>{shown(f)}</dd>
            </div>
          ))}
        </dl>
        <div>
          <Action icon={Pencil} onClick={() => setEditing(true)}>
            Modifier
          </Action>
        </div>
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {typeof view.spec.intro === "string" && <p className="text-[13px] text-muted">{view.spec.intro}</p>}
      {fields.map((f) => (
        <label key={f.id} className="flex flex-col gap-1">
          <span className="flex items-center gap-2 text-[12px] font-medium text-muted">
            {f.label}
            {f.required && <span className="text-danger">*</span>}
            {f.known && <span className="rounded-full bg-accent-soft px-1.5 py-px text-[10px] font-semibold text-accent">déjà connu</span>}
            {!f.required && f.kind !== "toggle" && <span className="text-faint">facultatif</span>}
          </span>
          <Field field={f} value={values[f.id]} onChange={(v) => set(f.id, v)} documents={documents} />
        </label>
      ))}
      {invalid && <p className="text-[12px] text-danger">« {invalid.label} » ne semble pas complet.</p>}
      {error && <p className="text-[12px] text-danger">{error}</p>}
      <div>
        <Action icon={Send} primary disabled={busy || missing.length > 0 || !!invalid || !conversationId} onClick={() => void submit()}>
          {String(view.spec.submit ?? "Envoyer")}
        </Action>
        {missing.length > 0 && <span className="ml-3 text-[12px] text-faint">Il manque : {missing.map((f) => f.label).join(", ")}</span>}
      </div>
    </form>
  );
}

const box = "rounded-xl border border-border bg-field px-3 py-2 text-[14px] text-text outline-none focus:border-accent";
const input = `w-full ${box}`;

/** Un nombre du formulaire, entre son minimum et son maximum ; vide ou illisible, son minimum (sinon 0). */
function bounded(f: FormField, x: unknown): number {
  const n = typeof x === "number" ? x : typeof x === "string" && x.trim() ? Number(x) : NaN;
  return Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, Number.isFinite(n) ? n : (f.min ?? 0)));
}

/**
 * Un nombre, avec − et + : ce qu'on tape s'affiche tel quel jusqu'à ce qu'on quitte le champ. Vidé pour écrire « 4 », il
 * redevenait « 1 » (son minimum) sous les doigts, et l'on envoyait 14. Le formulaire, lui, reçoit toujours le nombre
 * borné : un champ vide ne part jamais vide.
 */
function NumberField({ field: f, value, onChange }: { field: FormField; value: unknown; onChange: (v: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const n = bounded(f, value);
  const step = (by: number) => {
    setTyped(null);
    onChange(bounded(f, n + by));
  };
  return (
    <span className="flex items-center gap-2">
      <button type="button" onClick={() => step(-1)} aria-label="Moins" className="rounded-full border border-border p-1.5 hover:bg-hover">
        <Minus size={14} />
      </button>
      <input
        type="number"
        value={typed ?? n}
        min={f.min}
        max={f.max}
        onChange={(e) => {
          setTyped(e.target.value);
          onChange(bounded(f, e.target.value));
        }}
        onBlur={() => setTyped(null)}
        className={`${box} w-20 text-center tabular-nums`}
      />
      <button type="button" onClick={() => step(1)} aria-label="Plus" className="rounded-full border border-border p-1.5 hover:bg-hover">
        <Plus size={14} />
      </button>
    </span>
  );
}

function Field({ field: f, value, onChange, documents }: { field: FormField; value: unknown; onChange: (v: unknown) => void; documents: { id: string; name: string }[] }) {
  switch (f.kind) {
    case "longtext":
      return <textarea rows={3} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} placeholder={f.placeholder} className={input} />;
    case "number":
      return <NumberField field={f} value={value} onChange={onChange} />;
    case "date":
    case "time":
      return <input type={f.kind} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} className={input} />;
    case "toggle":
      return (
        <button type="button" role="switch" aria-checked={value === true} onClick={() => onChange(value !== true)} className={`relative h-6 w-11 rounded-full transition-colors ${value === true ? "bg-accent" : "bg-field border border-border"}`}>
          <span className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-[left] ${value === true ? "left-[22px]" : "left-0.5"}`} />
        </button>
      );
    case "choice": {
      const chosen = Array.isArray(value) ? (value as string[]) : typeof value === "string" && value ? [value] : [];
      return (
        <span className="flex flex-wrap gap-1.5">
          {(f.options ?? []).map((o) => {
            const on = chosen.includes(o);
            return (
              <button
                key={o}
                type="button"
                aria-pressed={on}
                onClick={() => onChange(f.multiple ? (on ? chosen.filter((x) => x !== o) : [...chosen, o]) : o)}
                className={`rounded-full border px-3 py-1 text-[13px] ${on ? "border-accent bg-accent-soft font-medium text-accent" : "border-border hover:bg-hover"}`}
              >
                {o}
              </button>
            );
          })}
        </span>
      );
    }
    case "document":
      return (
        <select value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} className={input}>
          <option value="">Choisir dans mes documents…</option>
          {documents.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      );
    default:
      return (
        <input
          type={f.kind === "email" ? "email" : f.kind === "phone" ? "tel" : "text"}
          value={String(value ?? "")}
          onChange={(e) => onChange(e.target.value)}
          placeholder={f.placeholder}
          autoComplete={f.kind === "email" ? "email" : f.kind === "phone" ? "tel" : f.kind === "address" ? "street-address" : "off"}
          className={input}
        />
      );
  }
}
