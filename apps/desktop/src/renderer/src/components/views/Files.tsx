import { ArrowUpRight, Check, Download, FileText, FolderOpen, Image as ImageIcon, RefreshCw, Sparkles, TriangleAlert } from "lucide-react";
import { useContext, useState } from "react";
import { useDocuments } from "../../lib/documents";
import { MessageContext } from "../../lib/screen";
import { openLink, putItem, say } from "../../lib/views";
import { ipcError } from "../Modal";
import { Action, hostOf } from "./Frame";
import type { Body } from "./types";

type FileSpec = { name?: string; document?: string; path?: string; url?: string; source?: string; size?: string; note?: string };
type ImageSpec = { src?: string; path?: string; alt?: string; page?: string; site?: string };

/** Télécharger un fichier de l'agent (son bac à sable, son navigateur) : sur le Mac dans Téléchargements, sur iOS la feuille de partage. */
export function useAgentFile(): (path: string) => Promise<{ saved: string | null }> {
  const message = useContext(MessageContext);
  return (path: string) => window.orion.files.download(path, message?.profile);
}

const nameOf = (f: FileSpec) => f.name ?? f.path?.split("/").pop() ?? hostOf(f.url) ?? "Fichier";
const isPdf = (n: string) => /\.pdf$/i.test(n);

/**
 * Vue Fichiers (ticket 39) : des fichiers de sources différentes (les Documents, Drive, le bac à sable de l'agent), avec
 * les bons gestes sur chacun, et ce qui manque encore.
 */
export function FilesBody({ view, conversationId }: Body) {
  const files = (view.spec.files as FileSpec[] | undefined) ?? [];
  const missing = (view.spec.missing as string[] | undefined) ?? [];
  const documents = useDocuments();
  const download = useAgentFile();
  const [state, setState] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const get = (i: number, f: FileSpec) => {
    if (f.document && documents.list.some((d) => d.id === f.document)) return documents.open(f.document);
    if (f.url) return openLink(f.url);
    if (!f.path) return;
    setState((s) => ({ ...s, [i]: "…" }));
    download(f.path).then(
      ({ saved }) => setState((s) => ({ ...s, [i]: saved ? "Dans tes Téléchargements" : "Prêt" })),
      (e: unknown) => (setState((s) => ({ ...s, [i]: "" })), setError(ipcError(e))),
    );
  };
  return (
    <div className="flex flex-col gap-1.5">
      {files.map((f, i) => {
        const name = nameOf(f);
        const doc = f.document ? documents.list.find((d) => d.id === f.document) : undefined;
        return (
          <div key={i} className="flex items-center gap-3 rounded-xl border border-border px-3 py-2">
            <span className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${isPdf(name) ? "bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] text-danger" : "bg-accent-soft text-accent"}`}>
              <FileText size={16} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[14px] font-medium">{doc?.name ?? name}</p>
              <p className="truncate text-[12px] text-muted">{[f.source ?? (f.document ? "Documents" : f.url ? hostOf(f.url) : "Préparé par l'agent"), f.size, f.note].filter(Boolean).join(" · ")}</p>
            </div>
            {state[i] && <span className="shrink-0 text-[12px] text-ok">{state[i]}</span>}
            <button type="button" onClick={() => get(i, f)} aria-label={`Ouvrir ${name}`} className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-2.5 py-1 text-[12px] font-medium hover:bg-hover">
              {f.document ? <FolderOpen size={12} /> : f.url ? <ArrowUpRight size={12} /> : <Download size={12} />}
              {f.document ? "Ouvrir" : f.url ? "Voir" : "Télécharger"}
            </button>
          </div>
        );
      })}
      {missing.map((m) => (
        <div key={m} className="flex items-center gap-3 rounded-xl border border-dashed border-warm/60 px-3 py-2">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-warm-soft text-warm">
            <TriangleAlert size={16} />
          </span>
          <p className="min-w-0 flex-1 text-[14px]">
            {m} <span className="text-[12px] text-warm">· manque</span>
          </p>
          <span className="text-[12px] text-muted">Glisse-le dans la conversation</span>
        </div>
      ))}
      {files.some((f) => f.path) && (
        <div className="pt-1">
          <Action icon={FolderOpen} onClick={() => void say(conversationId, `Range ces fichiers dans mes Documents : ${files.map(nameOf).join(", ")}.`).catch((e) => setError(ipcError(e)))}>
            Ranger dans mes Documents
          </Action>
        </div>
      )}
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}

/**
 * Vue Images (ticket 39) : une galerie. Créées par l'agent : « Garder celle-ci », « Refaire plus… ». Trouvées : leur
 * source sous chaque image.
 */
export function ImagesBody({ view, items, live, large, conversationId }: Body) {
  const images = (view.spec.images as ImageSpec[] | undefined) ?? [];
  const generated = view.spec.generated === true;
  const kept = new Set(items.filter((x) => x.data.kept === true).map((x) => String(x.data.image)));
  const [big, setBig] = useState<number | null>(null);
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const download = useAgentFile();
  const keyOf = (im: ImageSpec, i: number) => im.src ?? im.path ?? String(i);
  return (
    <div className="flex flex-col gap-2.5">
      <div className={`grid gap-2 ${large ? "grid-cols-3" : "grid-cols-2"}`}>
        {images.map((im, i) => (
          <figure key={i} className={`relative overflow-hidden rounded-xl border ${kept.has(keyOf(im, i)) ? "border-accent ring-2 ring-accent" : "border-border"}`}>
            {im.src ? (
              <img src={im.src} alt={im.alt ?? ""} loading="lazy" referrerPolicy="no-referrer" onClick={() => setBig(i)} className="aspect-square w-full cursor-zoom-in bg-field object-cover" />
            ) : (
              <button type="button" onClick={() => im.path && void download(im.path).catch((e: unknown) => setError(ipcError(e)))} className="flex aspect-square w-full flex-col items-center justify-center gap-1 bg-field text-[12px] text-muted">
                <ImageIcon size={20} /> {im.path?.split("/").pop()}
              </button>
            )}
            {kept.has(keyOf(im, i)) && (
              <span className="absolute top-1.5 right-1.5 rounded-full bg-accent p-1 text-accent-fg">
                <Check size={11} strokeWidth={3} />
              </span>
            )}
            <figcaption className="flex items-center gap-1 px-2 py-1 text-[11px] text-muted">
              {!generated && im.page ? (
                <button type="button" onClick={() => openLink(im.page)} className="truncate hover:text-accent">
                  {im.site ?? hostOf(im.page)}
                </button>
              ) : (
                <span className="truncate">{im.alt}</span>
              )}
              {generated && live && (
                <button type="button" onClick={() => void putItem(view.id, `${view.id}_g${i}`, { image: keyOf(im, i), kept: !kept.has(keyOf(im, i)) }).catch((e) => setError(ipcError(e)))} className="ml-auto shrink-0 font-medium text-accent">
                  {kept.has(keyOf(im, i)) ? "Gardée" : "Garder"}
                </button>
              )}
            </figcaption>
          </figure>
        ))}
      </div>
      {generated && (
        <div className="flex items-center gap-1.5 rounded-full border border-border px-3 py-1">
          <Sparkles size={13} className="shrink-0 text-accent" />
          <input
            value={again}
            onChange={(e) => setAgain(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && again.trim()) {
                void say(conversationId, `Refais les images « ${view.title} » : ${again.trim()}.`).catch((er) => setError(ipcError(er)));
                setAgain("");
              }
            }}
            placeholder="Refaire plus lumineux, en aquarelle…"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none"
            aria-label="Refaire les images"
          />
          <RefreshCw size={13} className="text-faint" />
        </div>
      )}
      {big !== null && images[big]?.src && (
        <button type="button" onClick={() => setBig(null)} className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6" aria-label="Fermer l'image">
          <img src={images[big].src} alt={images[big].alt ?? ""} referrerPolicy="no-referrer" className="max-h-full max-w-full rounded-xl object-contain" />
        </button>
      )}
      {error && <p className="text-[12px] text-danger">{error}</p>}
    </div>
  );
}
