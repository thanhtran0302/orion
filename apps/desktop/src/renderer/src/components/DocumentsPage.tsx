import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Loader2, Plus, Search, X } from "lucide-react";
import type { DocumentsUsage, UserDocument } from "@shared/types";
import { day, fileSize, useDocuments } from "../lib/documents";
import { useUploads } from "../lib/uploads";
import { BackButton } from "./BackButton";
import { kindOf } from "./Files";
import { ipcError } from "./Modal";

const orion = window.orion;

type Props = {
  onClose: () => void;
  /** Sur iPhone : revenir à la liste, à la place de la croix. */
  onBack?: () => void;
};

/**
 * Page « Documents » : ce que tu as envoyé à Orion, gardé sur ton serveur pour que tes agents s'en resservent (un CV
 * pour une candidature, une pièce d'identité pour une démarche). Toucher un document l'ouvre en grand (DocumentViewer).
 */
export function DocumentsPage({ onClose, onBack }: Props) {
  const { list, open } = useDocuments();
  const [usage, setUsage] = useState<DocumentsUsage | null | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  // La place prise : relue quand la liste change (un document ajouté ou supprimé, ici ou ailleurs). `null` veut dire
  // « ce serveur ne garde pas les documents » : une erreur (hors ligne) ne le dit pas, on garde ce qu'on savait. Juste
  // après le lancement, le serveur n'a pas encore dit ce qu'il sait faire : on relit à chaque synchro tant que c'est non.
  const usageNow = useRef(usage);
  usageNow.current = usage;
  useEffect(() => {
    let live = true;
    const read = () =>
      void orion.documents.usage().then(
        (u) => live && setUsage(u),
        () => {},
      );
    read();
    const off = orion.onSync(() => {
      if (usageNow.current === null) read();
    });
    return () => {
      live = false;
      off();
    };
  }, [list]);

  const categories = useMemo(() => [...new Set(list.map((d) => d.category).filter((c): c is string => Boolean(c)))].sort((a, b) => a.localeCompare(b, "fr")), [list]);
  const needle = query.trim().toLowerCase();
  // Une catégorie dont le dernier document est parti : plus de filtre (ses pastilles, « Tous » compris, ne s'affichent plus).
  const active = category && categories.includes(category) ? category : null;
  const shown = list.filter((d) => (!active || d.category === active) && (!needle || `${d.name} ${d.category ?? ""} ${d.description ?? ""}`.toLowerCase().includes(needle)));

  const add = async (files: File[]) => {
    if (!files.length) return;
    setAdding(true);
    setError(null);
    try {
      await orion.documents.add(files);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setAdding(false);
    }
  };

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
      <header className="drag safe-top flex h-[64px] shrink-0 items-center gap-2 px-6 phone:h-[52px] phone:gap-1 phone:px-2">
        {onBack && <BackButton onClick={onBack} />}
        <h1 className="display text-[17px] font-semibold">Documents</h1>
        {usage !== null && (
          <button
            onClick={() => picker.current?.click()}
            disabled={adding || usage === undefined}
            className="send-button no-drag ml-auto flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-60"
          >
            {adding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={15} />}
            Ajouter
          </button>
        )}
        {!onBack && (
          <button onClick={onClose} className={`touch-target no-drag rounded-full p-2 text-muted hover:bg-hover hover:text-text ${usage === null ? "ml-auto" : ""}`} aria-label="Fermer" title="Fermer (Échap)">
            <X size={18} />
          </button>
        )}
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            void add(files);
          }}
        />
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[680px] px-6 pb-12 phone:px-4">
          <p className="mt-1 px-1 text-[13px] leading-relaxed text-muted">
            Ce que tu envoies à Orion est gardé ici, sur ton serveur. Tes agents s'en resservent quand il le faut (ton CV pour une candidature, un justificatif pour une démarche), et te demandent d'abord s'il est encore à jour.
          </p>

          {usage === null ? (
            <p className="mt-6 rounded-2xl border border-border bg-surface px-4 py-6 text-center text-[13px] text-muted">
              Ton serveur ne garde pas encore les documents. Il faut mettre à jour son service Orion.
            </p>
          ) : (
            <>
              {usage && <UsageBar usage={usage} />}
              <Uploads />
              {error && <p className="mt-3 px-1 text-[13px] text-danger">{error}</p>}

              {list.length > 0 && (
                <div className="mt-5 space-y-2.5">
                  <div className="relative">
                    <Search size={14} className="absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Rechercher un document"
                      className="selectable w-full rounded-xl border border-border bg-surface py-2 pr-3 pl-8 text-[13px] outline-none placeholder:text-faint focus:border-accent"
                    />
                  </div>
                  {categories.length > 1 && (
                    <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
                      {[null, ...categories].map((c) => (
                        <button
                          key={c ?? ""}
                          onClick={() => setCategory(c)}
                          className={`shrink-0 rounded-full border px-3 py-1 text-[12px] font-medium ${active === c ? "border-transparent bg-button text-button-text" : "border-border bg-surface text-muted hover:text-text"}`}
                        >
                          {c ?? "Tous"}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="mt-4 divide-y divide-border rounded-2xl border border-border bg-surface">
                {list.length === 0 ? (
                  <p className="px-4 py-8 text-center text-[13px] text-muted">Aucun document pour l'instant. Joins un fichier dans une conversation, ou ajoute-le ici.</p>
                ) : shown.length === 0 ? (
                  <p className="px-4 py-6 text-center text-[13px] text-muted">Aucun document ne correspond.</p>
                ) : (
                  shown.map((doc) => <Row key={doc.id} doc={doc} onOpen={() => open(doc.id)} />)
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

/** La place prise sur le serveur, et le plafond. */
function UsageBar({ usage }: { usage: DocumentsUsage }) {
  const ratio = Math.min(1, usage.used / Math.max(1, usage.quota));
  return (
    <div className="mt-4 px-1">
      <div className="h-1.5 overflow-hidden rounded-full bg-field">
        <div className={`h-full rounded-full ${ratio > 0.9 ? "bg-danger" : "bg-accent"}`} style={{ width: `${Math.max(ratio * 100, usage.used > 0 ? 1 : 0)}%` }} />
      </div>
      <p className="mt-1.5 text-[12px] text-faint">
        {fileSize(usage.used)} utilisés sur {fileSize(usage.quota)}
        {usage.maxFile !== undefined && ` · ${fileSize(usage.maxFile)} au plus par fichier`}
      </p>
    </div>
  );
}

/** Les fichiers qui partent (d'ici ou avec un message) : un gros fichier met du temps, on voit où il en est. */
function Uploads() {
  const uploads = useUploads();
  if (uploads.length === 0) return null;
  return (
    <div className="mt-4 space-y-3 px-1">
      {uploads.map((u) => (
        <div key={u.id}>
          <p className="flex gap-3 text-[12px] text-muted">
            <span className="min-w-0 flex-1 truncate">Envoi de « {u.name} »</span>
            <span className="shrink-0 tabular-nums">
              {fileSize(u.sent)} sur {fileSize(u.size)}
            </span>
          </p>
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-field">
            <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${(u.sent / Math.max(1, u.size)) * 100}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Un document : sa vignette (ou son genre), son nom, ce que l'agent en a dit, et quand il est arrivé. */
function Row({ doc, onOpen }: { doc: UserDocument; onOpen: () => void }) {
  const { label, icon: Icon } = kindOf(doc.name);
  return (
    <button onClick={onOpen} className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-hover" aria-label={`Ouvrir ${doc.name}`}>
      {doc.preview ? (
        <img src={doc.preview} alt="" className="size-11 shrink-0 rounded-xl border border-border object-cover" />
      ) : (
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <Icon size={20} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium">{doc.name}</span>
        <span className="block truncate text-[12px] text-muted">{[doc.category ?? label, doc.description].filter(Boolean).join(" · ")}</span>
        <span className="block text-[11px] text-faint">
          Ajouté le {day(doc.addedAt)} · {fileSize(doc.size)}
        </span>
      </span>
      <ChevronRight size={15} className="shrink-0 text-faint" />
    </button>
  );
}
