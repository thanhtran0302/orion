import { useContext, useState } from "react";
import { Check, Download, FileArchive, FileAudio, FileImage, FileSpreadsheet, FileText, FileVideo, Loader2, Presentation, type LucideIcon } from "lucide-react";
import { extension, fileName, isShareable } from "@shared/paths";
import { isIOS } from "../lib/platform";
import { MessageContext } from "../lib/screen";
import { ipcError } from "./Modal";

/** Le genre d'un fichier, en mots simples, et son icône. */
export function kindOf(path: string): { label: string; icon: LucideIcon } {
  const ext = extension(path);
  if (ext === "pdf") return { label: "Document PDF", icon: FileText };
  if (["doc", "docx", "odt", "rtf", "pages"].includes(ext)) return { label: "Document Word", icon: FileText };
  if (["xls", "xlsx", "ods", "csv", "tsv", "numbers"].includes(ext)) return { label: "Tableur", icon: FileSpreadsheet };
  if (["ppt", "pptx", "odp", "key"].includes(ext)) return { label: "Présentation", icon: Presentation };
  if (["png", "jpg", "jpeg", "gif", "webp", "heic", "svg"].includes(ext)) return { label: "Image", icon: FileImage };
  if (["mp3", "m4a", "wav"].includes(ext)) return { label: "Son", icon: FileAudio };
  if (["mp4", "mov", "webm"].includes(ext)) return { label: "Vidéo", icon: FileVideo };
  if (ext === "zip") return { label: "Archive", icon: FileArchive };
  return { label: "Document", icon: FileText };
}

type Download = { state: "idle" | "busy" | "done" | "error"; note?: string; start: () => void };

/** Télécharge le fichier de l'agent qui a écrit la réponse (par son profil dédié, s'il en a un). */
function useDownload(path: string): Download {
  const message = useContext(MessageContext);
  const [state, setState] = useState<Download["state"]>("idle");
  const [note, setNote] = useState<string>();
  const start = () => {
    if (state === "busy") return;
    setState("busy");
    setNote(undefined);
    window.orion.files.download(path, message?.profile).then(
      ({ saved }) => {
        setState("done");
        setNote(saved ? `Dans tes Téléchargements${saved !== fileName(path) ? ` : ${saved}` : ""}` : undefined);
      },
      (e: unknown) => {
        setState("error");
        setNote(ipcError(e));
      },
    );
  };
  return { state, note, start };
}

/**
 * Un fichier qu'un agent donne (bloc ```orion-file```, `{"path": …, "name": …}`) : son nom, son genre et un bouton
 * « Télécharger ». Où il est sur l'ordinateur de l'agent ne s'affiche jamais.
 */
export function FileCard({ json }: { json: string }) {
  const file = parseFile(json);
  const path = typeof file?.path === "string" ? file.path : "";
  const name = typeof file?.name === "string" && file.name.trim() ? file.name.trim() : fileName(path);
  if (!path) return null;
  return <FileBox path={path} name={name} />;
}

function parseFile(json: string): { path?: unknown; name?: unknown } | null {
  try {
    return JSON.parse(json) as { path?: unknown; name?: unknown };
  } catch {
    return null; // encore en cours d'écriture
  }
}

function FileBox({ path, name }: { path: string; name: string }) {
  const download = useDownload(path);
  const { label, icon: Icon } = kindOf(path);
  const shareable = isShareable(path);
  return (
    <div className="not-prose my-3 flex max-w-md items-center gap-3 rounded-2xl border border-border bg-surface p-3">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
        <Icon size={20} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium">{name}</span>
        <span className={`block truncate text-[12px] ${download.state === "error" ? "text-danger" : "text-muted"}`}>
          {download.note ?? (shareable ? label : "Ce fichier ne peut pas être téléchargé.")}
        </span>
      </span>
      {shareable && (
        <button onClick={download.start} disabled={download.state === "busy"} className="send-button flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-[13px] font-medium disabled:opacity-60">
          {download.state === "busy" ? <Loader2 size={14} className="animate-spin" /> : download.state === "done" ? <Check size={14} /> : <Download size={14} />}
          {download.state === "done" ? (isIOS ? "Partager" : "Téléchargé") : "Télécharger"}
        </button>
      )}
    </div>
  );
}

/**
 * Un chemin de fichier écrit dans le texte d'une réponse (`remarkFiles`) : à la place, une pastille à son nom, qui le
 * télécharge. Un chemin qui n'est pas un document reste masqué.
 */
export function FileChip({ path }: { path: string }) {
  const download = useDownload(path);
  const { icon: Icon } = kindOf(path);
  if (!isShareable(path)) return <span className="text-muted">un fichier interne</span>;
  return (
    <button
      onClick={download.start}
      disabled={download.state === "busy"}
      title={download.note ?? "Télécharger"}
      className={`mx-0.5 inline-flex max-w-full items-center gap-1 rounded-lg px-1.5 py-px align-baseline text-[0.92em] font-medium ${download.state === "error" ? "bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] text-danger" : "bg-accent-soft text-accent hover:bg-[color-mix(in_srgb,var(--accent)_16%,transparent)]"}`}
    >
      <Icon size={13} className="shrink-0" />
      <span className="truncate">{fileName(path)}</span>
      {download.state === "busy" ? <Loader2 size={12} className="shrink-0 animate-spin" /> : download.state === "done" ? <Check size={12} className="shrink-0" /> : <Download size={12} className="shrink-0" />}
    </button>
  );
}
