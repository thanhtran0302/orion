import { useEffect, useState, type ReactNode } from "react";
import { AlertCircle, ArrowUpRight, Check, ChevronRight, FolderGit2, Loader2, Play, RefreshCw, Rocket, RotateCw, ScrollText, Square, X } from "lucide-react";
import type { Agent, Project, ProjectProcess } from "@shared/types";
import { copyWords, deployed, deployWords, devAgentInput, filesWords, processAllowed, processWords, stepReason } from "@shared/projects";
import { friendlyError } from "@shared/errors";
import { relativeTime } from "../lib/format";
import { useAgents } from "../lib/agents";
import { refreshProjects, useProjects } from "../lib/projects";
import { AgentAvatar } from "./AgentAvatar";
import { BackButton } from "./BackButton";
import { DiffViewer } from "./DiffViewer";
import { ipcError, Modal } from "./Modal";

const orion = window.orion;

type Props = {
  /** « Tout voir dans Projets », sous une réponse : le projet à montrer (`at` : un nouveau clic le remontre). */
  focus?: { id: string | null; at: number } | null;
  onClose: () => void;
  /** Sur iPhone : revenir à la liste, à la place de la croix. */
  onBack?: () => void;
  /** Ouvrir la conversation d'un agent (l'agent Dev). */
  onOpenAgent: (agent: Agent) => void;
};

/**
 * Page « Projets » (fonction « projects » du serveur, main/projects.ts) : les projets de code de ton serveur. Pour
 * chacun, le site en ligne (ses processus, Démarrer · Arrêter · Redémarrer, le journal, « Mettre en ligne ») et la
 * copie de travail où code l'agent Dev (sa branche, ce qui n'est pas poussé, les fichiers changés et leur diff,
 * Committer, Pousser). Relue en l'ouvrant puis toutes les 10 s tant qu'elle est visible. En haut, tant qu'aucun agent
 * n'a le profil des projets : « Crée ton agent Dev ».
 */
export function ProjectsPage({ focus, onClose, onBack, onOpenAgent }: Props) {
  const view = useProjects({ maxAge: 0, poll: true });
  const { state, error, loading } = view;
  const agents = useAgents();
  const dev = state ? agents.find((a) => a.engine?.profile === state.profile) : undefined;

  // « Tout voir dans Projets » : ce projet, à l'écran.
  useEffect(() => {
    if (!focus?.id || !state) return;
    document.getElementById(`project-${focus.id}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
    // Seulement à chaque nouveau clic (et quand la liste arrive), pas à chaque relecture.
  }, [focus?.at, Boolean(state)]);

  const loose = state?.devProcesses.filter((p) => !p.project || !state.projects.some((x) => x.id === p.project)) ?? [];

  return (
    <main className="relative flex min-w-0 flex-1 flex-col bg-bg">
      <header className="drag safe-top flex h-[64px] shrink-0 items-center gap-2 px-6 phone:h-[52px] phone:gap-1 phone:px-2">
        {onBack && <BackButton onClick={onBack} />}
        <h1 className="display text-[17px] font-semibold">Projets</h1>
        {loading && <Loader2 size={14} className="animate-spin text-faint" aria-label="Lecture en cours" />}
        <button
          onClick={() => void refreshProjects()}
          disabled={loading}
          className={`no-drag ml-auto rounded-full p-2 text-muted hover:bg-hover hover:text-text disabled:opacity-40 ${onBack ? "touch-target" : ""}`}
          aria-label="Relire"
          title="Relire l'état des projets"
        >
          <RefreshCw size={16} />
        </button>
        {!onBack && (
          <button onClick={onClose} className="touch-target no-drag rounded-full p-2 text-muted hover:bg-hover hover:text-text" aria-label="Fermer" title="Fermer (Échap)">
            <X size={18} />
          </button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[760px] px-6 pb-12 phone:px-4">
          <p className="mt-1 px-1 text-[13px] leading-relaxed text-muted">
            Tes projets de code, sur ton serveur : le site en ligne, et la copie de travail où code ton agent Dev. Tu relis ses changements, tu les committes et tu les mets en ligne d'ici.
          </p>
          {!state ? (
            error ? (
              <div className="mt-6 rounded-2xl border border-border bg-surface px-4 py-6 text-center text-[13px] text-muted">
                <p>{error}</p>
                <button onClick={() => void refreshProjects()} className="mt-3 rounded-full border border-border px-4 py-1.5 text-[13px] font-medium text-text hover:bg-hover">
                  Réessayer
                </button>
              </div>
            ) : (
              <p className="mt-6 flex items-center justify-center gap-2 text-[13px] text-muted">
                <Loader2 size={14} className="animate-spin" /> Lecture de tes projets…
              </p>
            )
          ) : (
            <>
              {error && <p className="mt-3 px-1 text-[12px] text-danger">{error} Ce qui suit date de la dernière lecture.</p>}
              {state.prodError && <ReadError what="Tes sites en ligne n'ont pas pu être lus : leur état est inconnu pour l'instant." raw={state.prodError} />}
              {state.devError && <ReadError what="Les copies de travail n'ont pas pu être lues." raw={state.devError} />}
              {dev ? <DevLine agent={dev} onOpen={() => onOpenAgent(dev)} /> : <DevAgentCard profile={state.profile} onOpenAgent={onOpenAgent} />}
              {state.projects.length === 0 ? (
                <div className="mt-10 flex flex-col items-center px-6 text-center">
                  <FolderGit2 size={28} className="text-faint" />
                  <p className="mt-3 text-[14px] font-medium">Aucun projet sur ton serveur pour l'instant</p>
                  <p className="mt-1 max-w-[420px] text-[13px] text-muted">Un projet apparaît ici dès que son dépôt est installé sur ton serveur, avec sa copie de travail.</p>
                </div>
              ) : (
                <div className="mt-5 space-y-4">
                  {state.projects.map((p) => (
                    <ProjectCard key={p.id} project={p} copies={state.devProcesses.filter((d) => d.project === p.id)} devUnread={Boolean(state.devError)} focused={focus?.id === p.id} />
                  ))}
                </div>
              )}
              {loose.length > 0 && (
                <section className="mt-6">
                  <h3 className="mb-2 px-1 section-label">Autres copies qui tournent</h3>
                  <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface">
                    {loose.map((p) => (
                      <ProcessRow key={p.name} process={p} />
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}

/** Une partie des projets n'a pas pu être lue : ce que ça veut dire, puis la raison du serveur, en mots simples. */
function ReadError({ what, raw }: { what: string; raw: string }) {
  const why = friendlyError(raw, "");
  return (
    <p className="mt-3 flex items-start gap-1.5 rounded-xl border border-warn-border bg-warn-bg px-3 py-2 text-[13px] text-warn-text">
      <AlertCircle size={14} className="mt-0.5 shrink-0" />
      <span>
        {what}
        {why ? ` ${why}` : ""}
      </span>
    </p>
  );
}

/** L'agent Dev existe : une ligne pour lui parler. */
function DevLine({ agent, onOpen }: { agent: Agent; onOpen: () => void }) {
  return (
    <button onClick={onOpen} className="mt-4 flex w-full items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3 text-left hover:bg-hover">
      <AgentAvatar agent={agent} size={32} />
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium">{agent.name} code sur ces projets</span>
        <span className="block truncate text-[12px] text-muted">Demande-lui une correction ou une fonction : il te montre ses changements avant tout envoi.</span>
      </span>
      <span className="flex shrink-0 items-center gap-0.5 text-[13px] font-medium text-accent">
        Lui parler <ChevronRight size={14} />
      </span>
    </button>
  );
}

/**
 * « Crée ton agent Dev » : un agent sur le profil des projets, que le serveur tient déjà (sa clé y est) ; rien à saisir.
 * Une fois créé, sa conversation s'ouvre.
 */
function DevAgentCard({ profile, onOpenAgent }: { profile: string; onOpenAgent: (agent: Agent) => void }) {
  const agents = useAgents();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = devAgentInput(profile, (name) => agents.some((a) => a.name.toLowerCase() === name.toLowerCase()));
  const preview: Agent = { id: "dev-preview", createdAt: 0, updatedAt: 0, ...input, engine: { profile } };
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      onOpenAgent(await orion.agents.create(input));
    } catch (e) {
      setError(ipcError(e));
      setBusy(false);
    }
  };
  return (
    <div className="mt-4 rounded-2xl border border-border bg-surface p-4">
      <div className="flex items-start gap-3">
        <AgentAvatar agent={preview} size={40} />
        <div className="min-w-0 flex-1">
          <p className="display text-[15px] font-semibold">Crée ton agent {input.name}</p>
          <p className="mt-0.5 text-[13px] text-muted">
            Il code sur ces projets comme un développeur : il lit le code, fait ses changements, lance les tests, puis te les montre ici et dans la conversation. Il ne pousse et ne met en ligne que si tu le lui demandes.
          </p>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button onClick={() => void create()} disabled={busy} className="send-button rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50">
          {busy ? "Un instant…" : `Créer ${input.name}`}
        </button>
        {error && <span className="text-[13px] text-danger">{error}</span>}
      </div>
    </div>
  );
}

/**
 * Un projet : son nom et son site, puis ce qui tourne en ligne, puis la copie de travail. `devUnread` : les copies de
 * travail n'ont pas pu être lues (le service le dit en haut de la page).
 */
function ProjectCard({ project, copies, devUnread, focused }: { project: Project; copies: ProjectProcess[]; devUnread: boolean; focused: boolean }) {
  const [diffOpen, setDiffOpen] = useState(false);
  return (
    <article id={`project-${project.id}`} className={`scroll-mt-4 rounded-2xl border bg-surface p-4 ${focused ? "border-accent" : "border-border"}`}>
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="display min-w-0 flex-1 truncate text-[17px] font-semibold">{project.name}</h2>
        {project.url && (
          <a href={project.url} target="_blank" rel="noreferrer" className="flex shrink-0 items-center gap-0.5 text-[13px] font-medium text-accent hover:underline">
            {hostOf(project.url)} <ArrowUpRight size={13} />
          </a>
        )}
      </div>

      <Section title="En ligne">
        {!project.prod ? (
          <p className="text-[13px] text-muted">Pas de site en ligne pour ce projet.</p>
        ) : (
          <>
            {project.prod.processes.length === 0 ? (
              <p className="text-[13px] text-muted">Rien ne tourne en ligne pour l'instant.</p>
            ) : (
              <div className="-mx-1 divide-y divide-border">
                {project.prod.processes.map((p) => (
                  <ProcessRow key={p.name} process={p} projectId={project.id} siteName={project.name} />
                ))}
              </div>
            )}
            {project.prod.canDeploy && <Deploy project={project} />}
          </>
        )}
      </Section>

      <Section title="Copie de travail">
        {!project.dev ? (
          <p className="text-[13px] text-muted">{devUnread ? "Illisible pour l'instant : elle se relit toute seule." : "Pas de copie de travail pour ce projet."}</p>
        ) : (
          <>
            <p className="text-[13px]">
              <span className="font-mono">{project.dev.branch || "?"}</span>
              <span className={project.dev.ahead > 0 ? "text-warm" : "text-muted"}> · {copyWords(project.dev)}</span>
            </p>
            {project.dev.files.length === 0 ? (
              <p className="mt-1 text-[13px] text-muted">Rien de changé depuis le dernier commit.</p>
            ) : (
              <button onClick={() => setDiffOpen(true)} className="mt-2 flex w-full items-center gap-2 rounded-xl border border-border px-3 py-2 text-left text-[13px] hover:bg-hover">
                <span className="min-w-0 flex-1 font-medium">{filesWords(project.dev.files)}</span>
                <span className="text-accent">Voir</span>
                <ChevronRight size={14} className="text-faint" />
              </button>
            )}
            <CopyActions project={project} />
            {copies.length > 0 && (
              <div className="-mx-1 mt-2 divide-y divide-border">
                {copies.map((p) => (
                  <ProcessRow key={p.name} process={p} projectId={processAllowed(project, p.name) ? project.id : undefined} port={p.name === `${project.id}-dev` ? project.devPort : undefined} />
                ))}
              </div>
            )}
          </>
        )}
      </Section>

      {diffOpen && project.dev && (
        <Modal title={`Changements · ${project.name}`} subtitle={`${project.dev.branch} · ${filesWords(project.dev.files)}`} onClose={() => setDiffOpen(false)} width="max-w-3xl">
          <div className="mt-4">
            <DiffViewer projectId={project.id} version={project.dev.files.map((f) => `${f.path}:${f.added}:${f.removed}`).join("|")} />
          </div>
        </Modal>
      )}
    </article>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4">
      <h3 className="mb-1.5 section-label">{title}</h3>
      {children}
    </section>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Committer (avec un message) et Pousser, pour la copie de travail. */
function CopyActions({ project }: { project: Project }) {
  const dev = project.dev!;
  const [message, setMessage] = useState("");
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
  if (dev.files.length === 0 && dev.ahead === 0 && !notice && !error) return null;
  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-2">
        {dev.files.length > 0 && (
          <>
            <input
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && message.trim() && busy === null && void act("commit")}
              placeholder="Message du commit : ce que ça change"
              maxLength={500}
              aria-label={`Message du commit pour ${project.name}`}
              className="selectable min-w-[180px] flex-1 rounded-xl border border-transparent bg-field px-3 py-1.5 text-[13px] outline-none placeholder:text-faint focus:border-accent focus:bg-surface"
            />
            <button onClick={() => void act("commit")} disabled={!message.trim() || busy !== null} className="send-button rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50">
              {busy === "commit" ? "Un instant…" : "Committer"}
            </button>
          </>
        )}
        {dev.ahead > 0 && (
          <button onClick={() => void act("push")} disabled={busy !== null} className="rounded-xl border border-border px-3 py-1.5 text-[13px] font-medium hover:bg-hover disabled:opacity-50">
            {busy === "push" ? "Envoi…" : "Pousser"}
          </button>
        )}
      </div>
      {notice && <p className="mt-1.5 text-[12px] text-ok">{notice}</p>}
      {error && <p className="mt-1.5 text-[12px] text-danger">{error}</p>}
    </div>
  );
}

const DOT: Record<ProjectProcess["status"], string> = {
  online: "bg-ok",
  stopped: "bg-faint",
  errored: "bg-danger",
  launching: "bg-accent animate-pulse",
  stopping: "bg-accent animate-pulse",
  unknown: "bg-faint",
};

/** « 0,4 % · 82 Mo ». */
function usage(p: ProjectProcess): string {
  if (p.status !== "online") return "";
  const cpu = `${p.cpu.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
  const memory = `${Math.round(p.memory / 1_048_576)} Mo`;
  return `${cpu} · ${memory}`;
}

/**
 * Un processus : un point de couleur et son état en mots, ce qu'il consomme, puis Journal, et selon son état Démarrer,
 * ou Redémarrer et Arrêter (avec confirmation). Sans projet, il se montre seulement. `port` : celui d'une copie de
 * travail ; `siteName` : un site en ligne, que la confirmation nomme.
 */
function ProcessRow({ process: p, projectId, port, siteName }: { process: ProjectProcess; projectId?: string; port?: number; siteName?: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState(false);
  const act = async (action: "start" | "stop" | "restart") => {
    if (!projectId) return;
    if (action === "stop" && !confirm(siteName ? `Arrêter ${p.name} ? ${siteName} ne répondra plus en ligne tant que tu ne le redémarres pas.` : `Arrêter ${p.name} ?`)) return;
    setBusy(action);
    setError(null);
    try {
      await orion.projects.process(projectId, p.name, action);
      await refreshProjects();
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };
  const running = p.status === "online" || p.status === "launching" || p.status === "errored";
  const meta = [port ? `port ${port}` : "", usage(p)].filter(Boolean).join(" · ");
  const button = (action: "start" | "stop" | "restart", label: string, icon: ReactNode) => (
    <button
      onClick={() => void act(action)}
      disabled={busy !== null}
      className="flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-40"
    >
      {busy === action ? <Loader2 size={12} className="animate-spin" /> : icon}
      {label}
    </button>
  );
  return (
    <div className="px-1 py-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`size-2 shrink-0 rounded-full ${DOT[p.status]}`} aria-hidden="true" />
        <span className="min-w-0 truncate font-mono text-[13px]">{p.name}</span>
        <span className={`text-[13px] ${p.status === "errored" ? "text-danger" : "text-muted"}`}>{processWords(p)}</span>
        {meta && <span className="text-[12px] text-faint">· {meta}</span>}
        {projectId && (
          <span className="ml-auto flex shrink-0 items-center">
            <button onClick={() => setLogs(true)} className="flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text">
              <ScrollText size={12} /> Journal
            </button>
            {running ? (
              <>
                {button("restart", "Redémarrer", <RotateCw size={12} />)}
                {button("stop", "Arrêter", <Square size={11} />)}
              </>
            ) : (
              button("start", "Démarrer", <Play size={12} />)
            )}
          </span>
        )}
      </div>
      {error && <p className="mt-1 pl-4 text-[12px] text-danger">{error}</p>}
      {logs && projectId && <LogsDialog projectId={projectId} name={p.name} onClose={() => setLogs(false)} />}
    </div>
  );
}

/** Le journal d'un processus : ses 200 dernières lignes, sa sortie et ses erreurs, avec « Relire ». */
function LogsDialog({ projectId, name, onClose }: { projectId: string; name: string; onClose: () => void }) {
  const [tab, setTab] = useState<"out" | "err">("out");
  const [logs, setLogs] = useState<{ out: string; err: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    setBusy(true);
    setError(null);
    try {
      setLogs(await orion.projects.logs(projectId, name));
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load();
  }, [projectId, name]);
  const text = logs ? (tab === "out" ? logs.out : logs.err) : "";
  return (
    <Modal title={`Journal de ${name}`} subtitle="Ses 200 dernières lignes." onClose={onClose} width="max-w-3xl">
      <div className="mt-4 flex items-center gap-1 border-b border-border" role="tablist">
        {(["out", "err"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-3 py-2 text-[13px] font-medium ${tab === t ? "border-text text-text" : "border-transparent text-muted hover:text-text"}`}
          >
            {t === "out" ? "Sortie" : "Erreurs"}
          </button>
        ))}
        <button onClick={() => void load()} disabled={busy} className="ml-auto flex items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-40">
          {busy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} Relire
        </button>
      </div>
      {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
      {logs && (
        <pre className="selectable mt-3 max-h-[60vh] overflow-auto rounded-xl border border-border bg-code px-3 py-2 font-mono text-[12px] leading-[1.55] whitespace-pre">
          {text.trim() ? text : tab === "out" ? "Rien dans la sortie." : "Aucune erreur."}
        </pre>
      )}
    </Modal>
  );
}

/**
 * « Mettre en ligne » : après une confirmation qui dit ce qui va se passer, le service la lance et répond tout de suite
 * (une seule à la fois). Son avancement et son résultat arrivent avec l'état des projets (`project.deploy`), relu toutes
 * les 3 s tant qu'elle tourne : une mise en ligne lancée ailleurs (par l'agent Dev, un autre appareil) se voit aussi.
 */
function Deploy({ project }: { project: Project }) {
  const deploy = project.deploy;
  const running = deploy?.state === "running";
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const read = setInterval(() => void refreshProjects(), 3000);
    return () => {
      clearInterval(tick);
      clearInterval(read);
    };
  }, [running]);
  const go = async () => {
    const unpushed = project.dev && project.dev.ahead > 0 ? ` Attention : ${copyWords(project.dev)}, ils ne partiront pas.` : "";
    if (!confirm(`Mettre ${project.name} en ligne ? Le serveur récupère ce qui est poussé, installe et construit le site, puis le redémarre : il peut être coupé quelques secondes. Ça peut prendre jusqu'à 10 minutes.${unpushed}`)) return;
    setStarting(true);
    setError(null);
    try {
      await orion.projects.deploy(project.id);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      await refreshProjects();
      setStarting(false);
    }
  };
  const seconds = running && deploy.startedAt ? Math.max(0, Math.round((now - deploy.startedAt) / 1000)) : 0;
  const ok = deploy ? deployed(deploy) : false;
  const tone = running ? "text-muted" : ok ? "text-ok" : "text-danger";
  const failedStep = !running ? deploy?.steps?.find((s) => s.code !== 0) : undefined;
  const reason = failedStep ? stepReason(failedStep) : null;
  return (
    <div className="mt-2">
      <button onClick={() => void go()} disabled={running || starting} className="flex items-center gap-1.5 rounded-xl border border-border px-3 py-1.5 text-[13px] font-medium hover:bg-hover disabled:opacity-50">
        {running || starting ? <Loader2 size={13} className="animate-spin" /> : <Rocket size={13} />}
        {running ? `Mise en ligne… ${seconds >= 60 ? `${Math.floor(seconds / 60)} min ` : ""}${seconds % 60} s` : starting ? "Un instant…" : "Mettre en ligne"}
      </button>
      {error && <p className="mt-1.5 text-[12px] text-danger">{error}</p>}
      {deploy && (
        <div className="mt-2 divide-y divide-border rounded-xl border border-border">
          <p className={`flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium ${tone}`}>
            {running ? <Loader2 size={14} className="shrink-0 animate-spin" /> : ok ? <Check size={14} className="shrink-0" /> : <X size={14} className="shrink-0" />}
            <span className="min-w-0 flex-1">{deployWords(project.name, deploy)}</span>
            {!running && deploy.startedAt > 0 && <span className="shrink-0 text-[12px] font-normal text-faint">{relativeTime(deploy.startedAt)}</span>}
          </p>
          {running && <p className="px-3 py-1.5 text-[12px] text-muted">Le serveur récupère, construit et redémarre le site. Tu peux quitter cette page : il continue.</p>}
          {reason && <p className="px-3 py-1.5 text-[12px] text-muted">{reason}</p>}
          {deploy.steps?.map((s, i) => (
            <details key={i} open={!running && s.code !== 0} className="px-3 py-1.5">
              <summary className="flex cursor-pointer items-center gap-2 text-[12px]">
                {s.code === 0 ? <Check size={13} className="shrink-0 text-ok" /> : <X size={13} className="shrink-0 text-danger" />}
                <span className="min-w-0 flex-1 truncate font-mono">{s.command}</span>
                {s.code !== 0 && <span className="shrink-0 text-danger">code {s.code}</span>}
              </summary>
              <pre className="selectable mt-1.5 max-h-64 overflow-auto rounded-lg bg-code px-2.5 py-1.5 font-mono text-[11px] leading-[1.5] whitespace-pre">{s.output.trim() || "Rien d'écrit."}</pre>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}
