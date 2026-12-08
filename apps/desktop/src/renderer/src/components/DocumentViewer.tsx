import { useEffect, useRef, useState } from "react";
import { Check, Download, Loader2, MessageCircle, Pencil, RefreshCw, Share, Trash2 } from "lucide-react";
import type { UserDocument } from "@shared/types";
import { day, fileSize, previewKind } from "../lib/documents";
import { isIOS } from "../lib/platform";
import { fieldClass, ipcError, Modal } from "./Modal";
import { PdfView } from "./PdfView";

const orion = window.orion;

type Props = {
  doc: UserDocument;
  onClose: () => void;
  /** La conversation d'où il vient, si elle existe encore ici. */
  source?: { title: string; open: () => void };
};

/** Le contenu chargé pour l'aperçu. */
type Content = { status: "loading" } | { status: "error"; message: string } | { status: "image"; url: string } | { status: "pdf"; data: Uint8Array } | { status: "text"; text: string } | { status: "none" };

/**
 * Un document, en grand : son aperçu (image, pages d'un PDF, ou le texte qu'Orion en a tiré), ce que l'agent en a dit,
 * et de quoi le télécharger, le renommer, en mettre une nouvelle version ou le supprimer. Sur iPhone, une feuille.
 */
export function DocumentViewer({ doc, onClose, source }: Props) {
  const content = useContent(doc);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"download" | "replace" | "remove" | "rename" | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const act = async (kind: NonNullable<typeof busy>, task: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  const download = () =>
    act("download", async () => {
      const { saved: name } = await orion.documents.download(doc.id);
      setSaved(name ? `Enregistré dans Téléchargements : ${name}` : null);
    });

  const replace = (file: File) =>
    act("replace", async () => {
      await orion.documents.replace(doc.id, file);
    });

  const remove = () =>
    act("remove", async () => {
      await orion.documents.remove(doc.id);
      onClose();
    });

  const details = [doc.category, `ajouté le ${day(doc.addedAt)}`, fileSize(doc.size)].filter(Boolean).join(" · ");

  return (
    <Modal title={doc.name} subtitle={details} onClose={onClose} width="max-w-3xl">
      {(doc.description || doc.date) && (
        <p className="mt-3 rounded-2xl bg-field px-4 py-3 text-[13px] leading-relaxed">
          {doc.description}
          {doc.date && <span className="text-muted">{doc.description ? " · " : ""}Daté de {doc.date}</span>}
        </p>
      )}

      {renaming ? (
        <Rename
          name={doc.name}
          onCancel={() => setRenaming(false)}
          onSave={(name) =>
            act("rename", async () => {
              await orion.documents.rename(doc.id, name);
              setRenaming(false);
            })
          }
          busy={busy === "rename"}
        />
      ) : confirming ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-2xl border border-border px-4 py-3">
          <p className="mr-auto text-[13px]">Supprimer ce document ? Tes agents ne pourront plus s'en servir.</p>
          <button onClick={() => setConfirming(false)} className="rounded-full px-3 py-1.5 text-[13px] font-medium text-muted hover:bg-hover">
            Annuler
          </button>
          <button onClick={() => void remove()} disabled={busy === "remove"} className="flex items-center gap-1.5 rounded-full bg-danger px-3.5 py-1.5 text-[13px] font-medium text-white disabled:opacity-60">
            {busy === "remove" && <Loader2 size={13} className="animate-spin" />}
            Supprimer
          </button>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          <Action icon={isIOS ? Share : Download} label={isIOS ? "Partager" : "Télécharger"} busy={busy === "download"} onClick={() => void download()} primary />
          <Action icon={Pencil} label="Renommer" onClick={() => setRenaming(true)} />
          <Action icon={RefreshCw} label="Nouvelle version" busy={busy === "replace"} onClick={() => picker.current?.click()} />
          {source && <Action icon={MessageCircle} label="Voir la conversation" onClick={source.open} />}
          <Action icon={Trash2} label="Supprimer" danger onClick={() => setConfirming(true)} />
          <input
            ref={picker}
            type="file"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void replace(file);
            }}
          />
        </div>
      )}
      {saved && (
        <p className="mt-2 flex items-center gap-1.5 text-[12px] text-muted">
          <Check size={13} /> {saved}
        </p>
      )}
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}

      <div className="mt-5">
        {/* Un aperçu neuf à chaque contenu : après une image illisible (HEIC sur le Mac), la nouvelle version restait
            remplacée par la vignette, ou par « ne s'affiche pas ici ». */}
        <Preview key={content.status === "image" ? content.url : content.status} content={content} doc={doc} />
      </div>
    </Modal>
  );
}

/** Charge ce que l'aperçu montre. Une nouvelle version (même document, autre fichier) recharge l'aperçu. */
function useContent(doc: UserDocument): Content {
  const [content, setContent] = useState<Content>({ status: "loading" });
  const kind = previewKind(doc);
  useEffect(() => {
    let cancelled = false;
    let url: string | undefined;
    setContent({ status: "loading" });
    const load = async (): Promise<Content> => {
      if (kind === "none") return { status: "none" };
      if (kind === "text") return { status: "text", text: await orion.documents.text(doc.id) };
      const data = await orion.documents.file(doc.id);
      if (kind === "pdf") return { status: "pdf", data };
      // Fermé pendant la lecture : le nettoyage est déjà passé, une adresse créée maintenant garderait toute l'image en
      // mémoire jusqu'à la fermeture de l'app (sur iPhone, une par ouverture interrompue).
      if (cancelled) return { status: "none" };
      url = URL.createObjectURL(new Blob([data as BlobPart], { type: doc.mime }));
      return { status: "image", url };
    };
    load().then(
      (next) => !cancelled && setContent(next),
      (e: unknown) => !cancelled && setContent({ status: "error", message: ipcError(e) }),
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [doc.id, doc.updatedAt, doc.mime, kind]);
  return content;
}

function Preview({ content, doc }: { content: Content; doc: UserDocument }) {
  const [broken, setBroken] = useState(false);
  switch (content.status) {
    case "loading":
      return (
        <p className="flex items-center justify-center gap-2 py-10 text-[13px] text-muted">
          <Loader2 size={15} className="animate-spin" /> Ouverture du document…
        </p>
      );
    case "error":
      return <p className="py-10 text-center text-[13px] text-danger">{content.message}</p>;
    case "image":
      // Un format que cet appareil ne sait pas afficher (HEIC sur le Mac) : la vignette faite à l'envoi.
      return broken && !doc.preview ? (
        <p className="py-10 text-center text-[13px] text-muted">Cette image ne s'affiche pas ici. Télécharge-la pour la voir.</p>
      ) : (
        <img src={broken ? doc.preview : content.url} alt={doc.name} onError={() => setBroken(true)} className="mx-auto max-h-[70vh] rounded-xl object-contain" />
      );
    case "pdf":
      return <PdfView data={content.data} />;
    case "text":
      return (
        <div>
          <p className="mb-2 text-[12px] text-faint">Le texte qu'Orion a tiré de ce document :</p>
          <pre className="selectable max-h-[60vh] overflow-auto rounded-2xl bg-field px-4 py-3 font-sans text-[13px] leading-relaxed whitespace-pre-wrap">{content.text}</pre>
        </div>
      );
    case "none":
      return <p className="py-10 text-center text-[13px] text-muted">Pas d'aperçu pour ce document. Télécharge-le pour l'ouvrir.</p>;
  }
}

function Action({ icon: Icon, label, onClick, busy, primary, danger }: { icon: typeof Download; label: string; onClick: () => void; busy?: boolean; primary?: boolean; danger?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={busy}
      className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-60 ${primary ? "send-button" : danger ? "bg-field text-danger hover:bg-hover" : "bg-field hover:bg-hover"}`}
    >
      {busy ? <Loader2 size={14} className="animate-spin" /> : <Icon size={14} />}
      {label}
    </button>
  );
}

/** Le nouveau nom : l'extension reste sélectionnée à part, pour ne changer que le nom. */
function Rename({ name, busy, onSave, onCancel }: { name: string; busy: boolean; onSave: (name: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const dot = name.lastIndexOf(".");
    input.current?.focus();
    input.current?.setSelectionRange(0, dot > 0 ? dot : name.length);
  }, [name]);
  const submit = () => value.trim() && value.trim() !== name && onSave(value.trim());
  return (
    <form
      className="mt-4 flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <input ref={input} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onCancel())} className={fieldClass("mt-0")} aria-label="Nom du document" />
      <button type="button" onClick={onCancel} className="shrink-0 rounded-full px-3 py-1.5 text-[13px] font-medium text-muted hover:bg-hover">
        Annuler
      </button>
      <button type="submit" disabled={busy || !value.trim()} className="send-button flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-60">
        {busy && <Loader2 size={13} className="animate-spin" />}
        Renommer
      </button>
    </form>
  );
}
