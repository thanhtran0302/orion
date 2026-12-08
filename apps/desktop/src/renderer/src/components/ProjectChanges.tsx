import { useEffect, useState, type ReactNode } from "react";
import { Check, FileDiff, FolderGit2, Loader2 } from "lucide-react";
import type { Project } from "@shared/types";
import { changesBlock, copyWords, lineCounts } from "@shared/projects";
import { openProjectsPage, projectById, refreshProjects, useProjects, useProjectsAvailable } from "../lib/projects";
import { DiffViewer, FileRow } from "./DiffViewer";
import { ipcError } from "./Modal";

const orion = window.orion;

/** Au plus autant de fichiers sous le titre ; « Voir le diff » les montre tous. */
const LISTED = 6;

/**
 * Bloc ```orion-changes``` (shared/projects.ts) : l'agent Dev a changé un projet. Une carte sous sa réponse, d'après
 * l'état du projet lu en l'affichant (lib/projects.ts) : « Changements · Buy House · 3 fichiers · +42 −7 », ses
 * fichiers, « Voir le diff », Committer (avec un message), Pousser, « Tout voir dans Projets ». Après le commit et
 * l'envoi : « Plus rien en attente dans Buy House ». Un projet inconnu, ou un serveur sans projets : une ligne discrète.
 */
export function ProjectChanges({ json }: { json: string }) {
  const block = changesBlock(json);
  const available = useProjectsAvailable();
  const view = useProjects();
  // Le service vient de se faire connaître (au lancement) : la première lecture a pu partir trop tôt. Une seule relecture.
  useEffect(() => {
    if (available && !view.state && !view.loading) void refreshProjects();
  }, [available]);
  if (block === null) return null;
  if (block === "pending" || available === null) return <Quiet icon={<Loader2 size={13} className="animate-spin" />}>L'agent prépare ses changements…</Quiet>;
  if (!available) return <Quiet>Ton serveur ne montre pas encore les projets : il faut mettre à jour son service Orion.</Quiet>;
  const project = projectById(view, block.project);
  if (!project) {
    if (!view.state && !view.error) return <Quiet icon={<Loader2 size={13} className="animate-spin" />}>Lecture des changements…</Quiet>;
    if (!view.state)
      return (
        <Quiet>
          {view.error} ·{" "}
          <button onClick={() => void refreshProjects()} className="font-medium hover:text-text">
            Réessayer
          </button>
        </Quiet>
      );
    return <Quiet>Le projet « {block.project} » n'est plus sur ton serveur.</Quiet>;
  }
  if (!project.dev && view.state?.devError)
    return (
      <Quiet>
        Les changements de {project.name} n'ont pas pu être lus pour l'instant ·{" "}
        <button onClick={() => void refreshProjects()} className="font-medium hover:text-text">
          Réessayer
        </button>
      </Quiet>
    );
  if (!project.dev) return <Quiet>{project.name} n'a pas de copie de travail sur ton serveur.</Quiet>;
  return <ChangesCard project={project} />;
}

/** Une ligne discrète sous la réponse, comme celles des attentes et de la mémoire. */
function Quiet({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-[12px] text-muted">
      <span className="mt-0.5 shrink-0 text-accent">{icon ?? <FolderGit2 size={13} />}</span>
      <span>{children}</span>
    </p>
  );
}

function ChangesCard({ project }: { project: Project }) {
  const dev = project.dev!;
  const [message, setMessage] = useState("");
  const [diffOpen, setDiffOpen] = useState(false);
  const [busy, setBusy] = useState<"commit" | "push" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (what: "commit" | "push") => {
    setBusy(what);
    setError(null);
    setNotice(null);
    try {
      if (what === "commit") {
        const { subject } = await orion.projects.commit(project.id, message);
        setMessage("");
        setDiffOpen(false);
        setNotice(`Committé : ${subject}`);
      } else {
        const { branch } = await orion.projects.push(project.id);
        setNotice(`Poussé sur ${branch || dev.branch}`);
      }
      await refreshProjects();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  const pushButton = dev.ahead > 0 && (
    <button onClick={() => void act("push")} disabled={busy !== null} className="rounded-xl border border-border px-3 py-1.5 text-[13px] font-medium hover:bg-hover disabled:opacity-50">
      {busy === "push" ? "Envoi…" : "Pousser"}
    </button>
  );
  const seeAll = (
    <button onClick={() => openProjectsPage(project.id)} className="text-[13px] font-medium text-accent hover:underline">
      Tout voir dans Projets
    </button>
  );

  // Tout est committé : une ligne, avec « Pousser » s'il reste des commits à envoyer.
  if (dev.files.length === 0)
    return (
      <div className="flex flex-col gap-1">
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-muted">
          <Check size={13} className="shrink-0 text-ok" />
          {dev.ahead > 0 ? `Tout est committé dans ${project.name} · ${copyWords(dev)}` : `Plus rien en attente dans ${project.name}`}
          {notice && <span className="text-faint">· {notice}</span>}
          {dev.ahead > 0 && (
            <>
              {" · "}
              <button onClick={() => void act("push")} disabled={busy !== null} className="font-medium hover:text-text disabled:opacity-40">
                {busy === "push" ? "Envoi…" : "Pousser"}
              </button>
            </>
          )}
        </p>
        {error && <p className="pl-[19px] text-[12px] text-danger">{error}</p>}
      </div>
    );

  const files = dev.files;
  return (
    <div className="not-prose my-3 rounded-2xl border border-border bg-surface p-4" aria-label={`Changements dans ${project.name}`}>
      <p className="flex items-center gap-2 text-xs font-semibold tracking-wide text-warm uppercase">
        <FileDiff size={13} />
        Changements
      </p>
      <p className="mt-2 flex flex-wrap items-baseline gap-x-1.5">
        <span className="display text-[15px] font-semibold">{project.name}</span>
        <span className="text-[13px] text-muted">
          · {files.length} fichier{files.length > 1 ? "s" : ""} · <span className="font-mono tabular-nums">{lineCounts(files)}</span>
        </span>
      </p>
      <p className="text-[12px] text-faint">
        <span className="font-mono">{dev.branch}</span> · {copyWords(dev)}
      </p>

      <div className="mt-3">
        {diffOpen ? (
          <DiffViewer projectId={project.id} version={files.map((f) => `${f.path}:${f.added}:${f.removed}`).join("|")} />
        ) : (
          <div className="space-y-1">
            {files.slice(0, LISTED).map((f) => (
              <div key={f.path} className="flex min-w-0">
                <FileRow file={f} />
              </div>
            ))}
            {files.length > LISTED && <p className="text-[12px] text-muted">et {files.length - LISTED} autre{files.length - LISTED > 1 ? "s" : ""}</p>}
          </div>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && message.trim() && busy === null && void act("commit")}
          placeholder="Message du commit : ce que ça change"
          maxLength={500}
          aria-label="Message du commit"
          className="selectable min-w-[180px] flex-1 rounded-xl border border-transparent bg-field px-3 py-1.5 text-[13px] outline-none placeholder:text-faint focus:border-accent focus:bg-surface"
        />
        <button onClick={() => void act("commit")} disabled={!message.trim() || busy !== null} className="send-button rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50">
          {busy === "commit" ? "Un instant…" : "Committer"}
        </button>
        {pushButton}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <button onClick={() => setDiffOpen((o) => !o)} className="text-[13px] font-medium text-accent hover:underline">
          {diffOpen ? "Masquer le diff" : "Voir le diff"}
        </button>
        {seeAll}
      </div>
      {notice && <p className="mt-2 text-[12px] text-ok">{notice}</p>}
      {error && <p className="mt-2 text-[12px] text-danger">{error}</p>}
    </div>
  );
}
