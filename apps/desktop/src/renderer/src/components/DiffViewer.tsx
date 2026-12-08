import { useEffect, useState } from "react";
import { ChevronRight, Loader2, Undo2 } from "lucide-react";
import type { ProjectDiff, ProjectDiffFile, ProjectFile, ProjectFileStatus } from "@shared/types";
import { FILE_WORDS, patchLines, type PatchLine } from "@shared/projects";
import { refreshProjects } from "../lib/projects";
import { ipcError } from "./Modal";

const orion = window.orion;

/** Au-delà, un fichier ne s'affiche pas en entier : l'écran resterait figé. */
const MAX_LINES = 3000;

/**
 * Ce qui a changé dans la copie de travail d'un projet (shared/projects.ts), pour la page Projets et la carte d'une
 * réponse : les fichiers, avec leur état et leurs lignes ajoutées et retirées ; chacun se déplie en diff unifié,
 * numéroté à gauche (avant) et à droite (après), en chasse fixe, qui défile de côté dans son cadre seulement. « Annuler
 * ce fichier » le ramène à son dernier commit, après confirmation. `version` : relu quand la liste des fichiers change.
 */
export function DiffViewer({ projectId, version }: { projectId: string; version?: string }) {
  const [diff, setDiff] = useState<ProjectDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [reverting, setReverting] = useState<string | null>(null);

  const load = async () => {
    try {
      const next = await orion.projects.diff(projectId);
      setDiff(next);
      setError(null);
      // Un seul fichier : il s'ouvre tout de suite.
      if (next.files.length === 1) setOpen(new Set([next.files[0].path]));
    } catch (e) {
      setError(ipcError(e));
    }
  };
  useEffect(() => {
    void load();
  }, [projectId, version]);

  const revert = async (file: ProjectDiffFile) => {
    const fresh = file.status === "?" || file.status === "A";
    if (!confirm(`Annuler les changements de ${file.path} ? ${fresh ? "Ce fichier est nouveau : il sera supprimé." : "Il revient à son dernier commit."} Ce qui a été changé sera perdu.`)) return;
    setReverting(file.path);
    setError(null);
    try {
      await orion.projects.revert(projectId, file.path);
      await Promise.all([load(), refreshProjects()]);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setReverting(null);
    }
  };

  const toggle = (path: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  if (!diff && !error)
    return (
      <p className="flex items-center gap-2 py-2 text-[13px] text-muted">
        <Loader2 size={14} className="animate-spin" /> Lecture des changements…
      </p>
    );

  return (
    <div className="min-w-0">
      {error && <p className="py-1 text-[13px] text-danger">{error}</p>}
      {diff && diff.files.length === 0 && <p className="py-2 text-[13px] text-muted">Plus rien n'a changé depuis le dernier commit.</p>}
      {diff && diff.files.length > 0 && (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
          {diff.files.map((file) => (
            <div key={file.path} className="min-w-0">
              <div className="flex min-w-0 items-center gap-1 pr-1.5">
                <button
                  onClick={() => toggle(file.path)}
                  aria-expanded={open.has(file.path)}
                  className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left hover:bg-hover"
                  title={open.has(file.path) ? "Replier" : "Voir ce qui a changé"}
                >
                  <ChevronRight size={14} className={`shrink-0 text-faint transition-transform ${open.has(file.path) ? "rotate-90" : ""}`} />
                  <FileRow file={file} />
                </button>
                <button
                  onClick={() => void revert(file)}
                  disabled={reverting !== null}
                  className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-text disabled:opacity-40"
                  title="Annuler ce fichier : il revient à son dernier commit"
                >
                  {reverting === file.path ? <Loader2 size={13} className="animate-spin" /> : <Undo2 size={13} />}
                  <span className="phone:hidden">Annuler ce fichier</span>
                </button>
              </div>
              {open.has(file.path) && <FilePatch file={file} />}
            </div>
          ))}
        </div>
      )}
      {diff?.truncated && <p className="mt-2 text-[12px] text-muted">Le diff est trop long : il ne s'affiche pas en entier.</p>}
    </div>
  );
}

const STATUS_TONE: Record<ProjectFileStatus, string> = {
  M: "bg-accent-soft text-accent",
  A: "bg-[color-mix(in_srgb,var(--ok)_14%,transparent)] text-ok",
  "?": "bg-[color-mix(in_srgb,var(--ok)_14%,transparent)] text-ok",
  D: "bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] text-danger",
  R: "bg-warm-soft text-warm",
};

/** Un fichier en une ligne : sa lettre de git (son état en mots au survol), son chemin, ses lignes ajoutées et retirées. */
export function FileRow({ file }: { file: ProjectFile }) {
  const cut = file.path.lastIndexOf("/") + 1;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <span
        className={`flex size-[18px] shrink-0 items-center justify-center rounded-[5px] font-mono text-[11px] font-semibold ${STATUS_TONE[file.status]}`}
        title={FILE_WORDS[file.status]}
        aria-label={FILE_WORDS[file.status]}
      >
        {file.status === "?" ? "N" : file.status}
      </span>
      <span className="min-w-0 flex-1 truncate font-mono text-[12px]">
        <span className="text-faint">{file.path.slice(0, cut)}</span>
        <span className="text-text">{file.path.slice(cut)}</span>
      </span>
      <span className="shrink-0 font-mono text-[12px] tabular-nums">
        <span className="text-ok">+{file.added}</span> <span className="text-danger">−{file.removed}</span>
      </span>
    </span>
  );
}

const ROW_TONE: Record<PatchLine["kind"], string> = {
  hunk: "bg-field text-muted",
  context: "",
  add: "bg-[color-mix(in_srgb,var(--ok)_13%,transparent)]",
  del: "bg-[color-mix(in_srgb,var(--danger)_12%,transparent)]",
  note: "text-faint italic",
};

const SIGN: Record<PatchLine["kind"], string> = { hunk: "", context: " ", add: "+", del: "−", note: "" };

/** Le diff d'un fichier : un tableau en chasse fixe, numéros d'avant et d'après, qui défile de côté dans son cadre. */
function FilePatch({ file }: { file: ProjectDiffFile }) {
  if (file.binary) return <p className="border-t border-border px-3 py-2 text-[12px] text-muted">Fichier binaire : pas d'aperçu.</p>;
  const lines = patchLines(file.patch);
  if (lines.length === 0) return <p className="border-t border-border px-3 py-2 text-[12px] text-muted">Pas d'aperçu pour ce fichier.</p>;
  const shown = lines.slice(0, MAX_LINES);
  return (
    <div className="border-t border-border">
      <div className="selectable overflow-x-auto bg-surface">
        <table className="min-w-full border-collapse font-mono text-[12px] leading-[1.55]">
          <tbody>
            {shown.map((line, i) => (
              <tr key={i} className={ROW_TONE[line.kind]}>
                {line.kind === "hunk" || line.kind === "note" ? (
                  <td colSpan={4} className="px-3 py-0.5 whitespace-pre">
                    {line.text}
                  </td>
                ) : (
                  <>
                    <td className="w-[1%] min-w-9 px-2 text-right text-faint tabular-nums select-none">{line.old ?? ""}</td>
                    <td className="w-[1%] min-w-9 px-2 text-right text-faint tabular-nums select-none">{line.new ?? ""}</td>
                    <td className={`w-[1%] pl-1 select-none ${line.kind === "add" ? "text-ok" : line.kind === "del" ? "text-danger" : "text-faint"}`}>{SIGN[line.kind]}</td>
                    <td className="pr-4 pl-1 whitespace-pre">{line.text}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lines.length > shown.length && <p className="border-t border-border px-3 py-1.5 text-[12px] text-muted">La suite de ce fichier ne s'affiche pas ici ({lines.length - shown.length} lignes).</p>}
    </div>
  );
}
