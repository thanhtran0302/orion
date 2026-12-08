import { AlertTriangle, Check, FileUp, Loader2, Pause } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MASTER_ID, type Agent, type AgentColor, type CatalogApp, type TeamInstall, type TeamPreview } from "@shared/types";
import { scheduleText } from "@shared/schedule";
import { TEAMS } from "@shared/teams";
import { routineSchedule, teamFileOf, TEAM_FILE_MAX_BYTES, type TeamFile, type TeamFileApp } from "@shared/teamFile";
import { useAgents } from "../lib/agents";
import { BrandLogo } from "../lib/brands";
import { useConnections } from "../lib/connections";
import { isIOS } from "../lib/platform";
import { AgentAvatar } from "./AgentAvatar";
import { Link } from "./MessageItem";
import { Modal, ipcError } from "./Modal";

type Props = {
  onClose: () => void;
  /** L'équipe est installée : son groupe s'ouvre. */
  onOpenGroup: (groupId: string) => void;
  /** Une application à clé : la fenêtre Applications, la recherche remplie. */
  onOpenApps: (query: string) => void;
};

type Step = { kind: "gallery" } | { kind: "review"; preview: TeamPreview } | { kind: "done"; preview: TeamPreview; result: TeamInstall };

/** Les équipes de la galerie, au format des fichiers (shared/teamFile.ts) : le même écran de revue pour les deux. */
const GALLERY: TeamFile[] = TEAMS.map(teamFileOf);

/**
 * Les équipes (ticket 18 ; shared/teams.ts et shared/teamFile.ts) : la galerie et « Importer un fichier… », l'écran de
 * revue, puis ce qu'il reste à faire. Rien ne s'installe sans l'écran de revue, et rien ne s'active tout seul : les
 * routines arrivent en pause, et c'est l'utilisateur qui connecte ses applications.
 */
export function TeamsDialog({ onClose, onOpenGroup, onOpenApps }: Props) {
  const [step, setStep] = useState<Step>({ kind: "gallery" });
  if (step.kind === "gallery") return <Gallery onClose={onClose} onPreview={(preview) => setStep({ kind: "review", preview })} />;
  if (step.kind === "review")
    return <Review preview={step.preview} onClose={onClose} onBack={() => setStep({ kind: "gallery" })} onInstalled={(result) => setStep({ kind: "done", preview: step.preview, result })} />;
  return <Done preview={step.preview} result={step.result} onClose={onClose} onOpenGroup={onOpenGroup} onOpenApps={onOpenApps} />;
}

/** Un agent de l'équipe, pour son avatar, avant qu'il existe. */
export const previewAgent = (id: string, name: string, color: AgentColor): Agent => ({ id, name, role: "", instructions: "", color, createdAt: 0, updatedAt: 0 });

function Gallery({ onClose, onPreview }: { onClose: () => void; onPreview: (preview: TeamPreview) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = async (key: string, read: () => Promise<Parameters<typeof window.orion.teams.preview>[0]>) => {
    setBusy(key);
    setError(null);
    try {
      const preview = await window.orion.teams.preview(await read());
      if ("error" in preview) setError(preview.error);
      else onPreview(preview);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(null);
    }
  };

  const importFile = (file: File) => {
    if (file.size > TEAM_FILE_MAX_BYTES) return setError("Ce fichier est trop gros pour une équipe (128 Ko au plus).");
    void open("file", async () => ({ kind: "file", text: await file.text() }));
  };

  return (
    <Modal title="Équipes prêtes" subtitle="Des agents avec leur mission, un groupe avec Orion et des routines proposées. Tu relis tout avant d'installer." onClose={onClose} width="max-w-xl">
      <ul className="mt-4 space-y-2.5">
        {GALLERY.map((team) => (
          <li key={team.id}>
            <button
              disabled={busy !== null}
              onClick={() => void open(team.id, async () => ({ kind: "gallery", id: team.id }))}
              className="flex w-full items-start gap-3.5 rounded-2xl border border-border bg-surface p-4 text-left hover:bg-hover disabled:opacity-60"
            >
              {/* Une largeur fixe : le texte commence au même endroit avec 2 ou 3 agents. */}
              <span className="flex w-[78px] shrink-0 -space-x-2 pt-0.5">
                {team.agents.map((a) => (
                  <span key={a.key} className="rounded-full ring-2 ring-surface">
                    <AgentAvatar agent={previewAgent(`${team.id}-${a.key}`, a.name, a.color)} size={30} />
                  </span>
                ))}
              </span>
              <span className="min-w-0 flex-1">
                <span className="display flex items-center gap-2 text-[15px] font-semibold">
                  {team.name}
                  {busy === team.id && <Loader2 size={14} className="animate-spin text-muted" />}
                </span>
                <span className="mt-0.5 block text-[13px] text-muted">{team.tagline}</span>
                <span className="mt-1.5 block text-[12px] text-faint">{summary(team)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}
      <div className="mt-4 flex items-center gap-3">
        <button
          disabled={busy !== null}
          onClick={() => picker.current?.click()}
          className="flex items-center gap-1.5 rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover disabled:opacity-50"
        >
          {busy === "file" ? <Loader2 size={14} className="animate-spin" /> : <FileUp size={14} />}
          Importer un fichier…
        </button>
        <span className="text-[12px] text-faint">Une équipe partagée par un proche (.orion.md)</span>
      </div>
      <input
        ref={picker}
        type="file"
        hidden
        // Sur iPhone, le sélecteur de Fichiers grise les .md qu'il ne reconnaît pas : on prend tout, la lecture trie.
        accept={isIOS ? undefined : ".md,text/markdown,text/plain"}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) importFile(file);
        }}
      />
    </Modal>
  );
}

/** « 3 agents · 2 routines · Gmail, Google Agenda » : les applications nécessaires, pas les facultatives. */
function summary(team: TeamFile): string {
  const needed = team.apps.filter((a) => !a.optional).map((a) => a.name ?? a.toolkit);
  return [count(team.agents.length, "agent"), count(team.routines.length, "routine"), needed.join(", ")].filter(Boolean).join(" · ");
}

const count = (n: number, word: string) => (n ? `${n} ${word}${n > 1 ? "s" : ""}` : "");

function Review({ preview, onClose, onBack, onInstalled }: { preview: TeamPreview; onClose: () => void; onBack: () => void; onInstalled: (result: TeamInstall) => void }) {
  const { team, names, imported, warnings } = preview;
  const agents = useAgents();
  const connections = useConnections();
  const [routines, setRoutines] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const master = agents.find((a) => a.id === MASTER_ID);

  useEffect(() => {
    connections?.load();
    void window.orion.routines.available().then(setRoutines, () => setRoutines(false));
  }, [preview.id]);

  const nameOf = (key: string) => (key === "orion" ? (master?.name ?? "Orion") : (names.agents[key] ?? team.agents.find((a) => a.key === key)?.name ?? key));
  const others = (team.group?.members ?? []).filter((m) => m !== "orion").map(nameOf);
  const warningsOf = (part: string) => warnings.filter((w) => w.part === part);

  const install = async () => {
    setBusy(true);
    setError(null);
    try {
      onInstalled(await window.orion.teams.install(preview.id));
    } catch (e) {
      setError(ipcError(e));
      setBusy(false);
    }
  };

  return (
    <Modal title={team.name} subtitle={team.tagline || undefined} onClose={busy ? undefined : onClose} onBack={busy ? undefined : onBack} width="max-w-xl">
      {imported && (
        <p className="mt-3 flex items-start gap-2 rounded-xl border border-warn-border bg-warn-bg px-3.5 py-2.5 text-[13px] text-warn-text">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          Ce fichier ne vient pas d'Orion. Lis les missions avant d'installer : elles deviendront les consignes de tes agents.
        </p>
      )}
      <p className="mt-3 rounded-xl bg-field px-3.5 py-2.5 text-[13px] text-muted">
        Rien ne s'active tout seul : les routines arrivent en pause, et c'est toi qui connectes tes applications.
      </p>
      {team.description && <TeamMarkdown text={team.description} className="mt-3 text-[14px]" />}
      <Warnings list={warningsOf("description")} />

      <Part title="Les agents">
        {team.agents.map((a) => {
          const name = nameOf(a.key);
          return (
            <div key={a.key} className="flex items-start gap-3 px-4 py-3">
              <AgentAvatar agent={previewAgent(`${team.id}-${a.key}`, name, a.color)} size={30} />
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium">{name}</p>
                {a.role && <p className="text-[13px] text-muted">{a.role}</p>}
                {name !== a.name && <p className="mt-0.5 text-[12px] text-warn-text">Tu as déjà un agent « {a.name} » : celui-ci s'appellera {name}.</p>}
                <Warnings list={warningsOf(`agent:${a.key}`)} />
                {a.instructions && (
                  <details className="mt-1 text-[12px]" open={imported && warningsOf(`agent:${a.key}`).length > 0}>
                    <summary className="cursor-pointer text-accent">Voir sa mission</summary>
                    <p className="selectable mt-1 whitespace-pre-line text-muted">{a.instructions}</p>
                  </details>
                )}
              </div>
            </div>
          );
        })}
      </Part>

      {team.group && (
        <Part title="Le groupe">
          <div className="px-4 py-3">
            <p className="text-[14px] font-medium">{names.group ?? team.group.name}</p>
            <p className="text-[13px] text-muted">
              {team.group.members.includes("orion") ? `Avec ${nameOf("orion")}, ${list(others)}` : `Avec ${list(others)}`} ·{" "}
              {team.group.mode === "mentions" ? "le membre que tu mentionnes te répond" : "le groupe choisit qui te répond"}
            </p>
            {team.brief && (
              <>
                <Warnings list={warningsOf("brief")} />
                <details className="mt-1 text-[12px]">
                  <summary className="cursor-pointer text-accent">Voir les consignes partagées</summary>
                  <p className="selectable mt-1 whitespace-pre-line text-muted">{team.brief}</p>
                </details>
              </>
            )}
          </div>
        </Part>
      )}

      {team.routines.length > 0 && (
        <Part title="Routines proposées · en pause">
          {routines === false ? (
            <p className="px-4 py-3 text-[13px] text-muted">Les routines arriveront avec une mise à jour de ton serveur : aucune ne sera créée pour l'instant.</p>
          ) : (
            team.routines.map((r) => (
              <div key={r.key} className="flex items-start gap-3 px-4 py-3">
                <Pause size={15} className="mt-0.5 shrink-0 text-faint" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium">{r.name}</p>
                  <p className="text-[13px] text-muted">
                    {scheduleText(routineSchedule(r.schedule), null)} · {nameOf(r.agent)}
                  </p>
                  <Warnings list={warningsOf(`routine:${r.key}`)} />
                  {imported && (
                    <details className="mt-1 text-[12px]">
                      <summary className="cursor-pointer text-accent">Voir sa consigne</summary>
                      <p className="selectable mt-1 whitespace-pre-line text-muted">{r.prompt}</p>
                    </details>
                  )}
                </div>
              </div>
            ))
          )}
        </Part>
      )}

      {team.apps.length > 0 && (
        <Part title="À connecter ensuite">
          {team.apps.map((app) => {
            const known = catalogApp(connections?.catalog, app.toolkit);
            return (
              <div key={app.toolkit} className="flex items-start gap-3 px-4 py-3">
                <BrandLogo brand={app.toolkit} name={appName(app, known)} src={known?.logo} size={30} />
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium">
                    {appName(app, known)}
                    {app.optional && <span className="font-normal text-faint"> · facultatif</span>}
                  </p>
                  {app.why && <p className="text-[13px] text-muted">{app.why}</p>}
                </div>
                {connected(connections?.accounts, app.toolkit) ? (
                  <span className="flex shrink-0 items-center gap-1 text-[12px] font-medium text-ok">
                    <Check size={13} /> Déjà connecté
                  </span>
                ) : (
                  connections?.catalog && !known && <span className="shrink-0 text-[12px] text-faint">Pas encore dans Orion</span>
                )}
              </div>
            );
          })}
        </Part>
      )}

      {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}
      <div className="mt-5 flex items-center justify-end gap-2">
        <button onClick={onBack} disabled={busy} className="rounded-xl px-3.5 py-2 text-[14px] font-medium text-muted hover:text-text disabled:opacity-40">
          Retour
        </button>
        <button onClick={() => void install()} disabled={busy || routines === null} className="send-button flex items-center gap-1.5 rounded-xl px-4 py-2 text-[14px] font-medium disabled:opacity-50">
          {busy && <Loader2 size={15} className="animate-spin" />}
          {busy ? "Installation…" : "Installer l'équipe"}
        </button>
      </div>
    </Modal>
  );
}

function Done({ preview, result, onClose, onOpenGroup, onOpenApps }: { preview: TeamPreview; result: TeamInstall; onClose: () => void; onOpenGroup: (groupId: string) => void; onOpenApps: (query: string) => void }) {
  const { team, names } = preview;
  const connections = useConnections();
  // Gardées dès l'écran de fin : une application connectée ici reste à l'écran, avec « Connecté ».
  const [toConnect] = useState(() => team.apps.filter((a) => !connected(connections?.accounts, a.toolkit) && (!connections?.catalog || catalogApp(connections.catalog, a.toolkit))));
  const agentNames = team.agents.map((a) => names.agents[a.key] ?? a.name);
  const { groupId } = result;
  return (
    <Modal title="C'est prêt" onClose={onClose} width="max-w-xl">
      <p className="mt-3 text-[14px]">
        {list(agentNames)} {agentNames.length > 1 ? "sont prêts" : "est prêt"}
        {groupId && names.group ? `, dans le groupe « ${names.group} »${team.group?.members.includes("orion") ? " avec Orion" : ""}` : ""}.
      </p>
      {toConnect.length > 0 && (
        <Part title={toConnect.length > 1 ? `Il te reste ${toConnect.length} applications à connecter` : "Il te reste une application à connecter"}>
          {toConnect.map((app) => {
            const known = catalogApp(connections?.catalog, app.toolkit);
            return (
              <div key={app.toolkit} className="flex items-center gap-3 px-4 py-3">
                <BrandLogo brand={app.toolkit} name={appName(app, known)} src={known?.logo} size={30} />
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium">
                    {appName(app, known)}
                    {app.optional && <span className="font-normal text-faint"> · facultatif</span>}
                  </p>
                  {app.why && <p className="text-[13px] text-muted">{app.why}</p>}
                </div>
                <ConnectApp app={known} name={appName(app, known)} toolkit={app.toolkit} onOpenApps={onOpenApps} />
              </div>
            );
          })}
        </Part>
      )}
      {result.routines > 0 && (
        <p className="mt-4 flex items-start gap-2 text-[13px] text-muted">
          <Pause size={15} className="mt-0.5 shrink-0" aria-hidden />
          {result.routines > 1 ? `Les ${result.routines} routines sont en pause : active-les` : "La routine est en pause : active-la"} quand tu veux, depuis la page Routines.
        </p>
      )}
      {result.routinesLater && <p className="mt-4 text-[13px] text-muted">Les routines arriveront avec une mise à jour de ton serveur.</p>}
      <div className="mt-5 flex justify-end">
        {groupId ? (
          <button onClick={() => onOpenGroup(groupId)} className="send-button rounded-xl px-4 py-2 text-[14px] font-medium">
            Ouvrir le groupe
          </button>
        ) : (
          <button onClick={onClose} className="send-button rounded-xl px-4 py-2 text-[14px] font-medium">
            Terminé
          </button>
        )}
      </div>
    </Modal>
  );
}

/** Une autorisation est suivie 10 minutes au plus, comme dans la fenêtre Applications. */
const POLL_MS = 2000;
const MAX_WAIT_MS = 10 * 60_000;

/**
 * « Connecter Gmail » : l'autorisation s'ouvre chez le fournisseur, au nom d'OrionSpace, comme dans la fenêtre
 * Applications, puis « Connecté » dès que le compte arrive. Une application à clé passe par la fenêtre Applications.
 */
function ConnectApp({ app, name, toolkit, onOpenApps }: { app: CatalogApp | undefined; name: string; toolkit: string; onOpenApps: (query: string) => void }) {
  const connections = useConnections();
  const [state, setState] = useState<"idle" | "opening" | "waiting">("idle");
  const [error, setError] = useState<string | null>(null);
  const load = connections?.load;
  const done = connected(connections?.accounts, toolkit);

  useEffect(() => {
    if (state !== "waiting" || done) return;
    const until = Date.now() + MAX_WAIT_MS;
    const timer = setInterval(() => (Date.now() > until ? setState("idle") : load?.()), POLL_MS);
    const onFocus = () => load?.();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [state, done, load]);

  if (done) {
    return (
      <span className="flex shrink-0 items-center gap-1 text-[12px] font-medium text-ok">
        <Check size={13} /> Connecté
      </span>
    );
  }
  const connect = async () => {
    if (!app || app.auth !== "oauth") return onOpenApps(name);
    setState("opening");
    setError(null);
    try {
      await window.orion.apps.connect(app.toolkit);
      setState("waiting");
    } catch (e) {
      setError(ipcError(e));
      setState("idle");
    }
  };
  return (
    <span className="flex shrink-0 flex-col items-end gap-1">
      <button
        disabled={state === "opening"}
        onClick={() => void connect()}
        className="flex items-center gap-1.5 rounded-full border border-border px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover disabled:opacity-50"
      >
        {state !== "idle" && <Loader2 size={13} className="animate-spin" />}
        {state === "waiting" ? "En attente…" : `Connecter ${name}`}
      </button>
      {error && <span className="max-w-48 text-right text-[12px] text-danger">{error}</span>}
    </span>
  );
}

function Warnings({ list: items }: { list: { text: string }[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-1 space-y-0.5">
      {items.map((w, i) => (
        <li key={i} className="flex items-start gap-1.5 text-[12px] text-warn-text">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{w.text}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Le corps d'un fichier : du Markdown sans HTML brut ni images. Seuls les liens web s'ouvrent, dans le navigateur ; un
 * chemin (« /home/… ») reste du texte, jamais la pastille de téléchargement d'une réponse.
 */
export function TeamMarkdown({ text, className = "" }: { text: string; className?: string }) {
  return (
    <div className={`md selectable ${className}`}>
      <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{ a: WebLink, img: () => null }}>
        {text}
      </Markdown>
    </div>
  );
}

function WebLink({ href, children }: { href?: string; children?: ReactNode }) {
  return href && /^https?:\/\//i.test(href) ? <Link href={href}>{children}</Link> : <span>{children}</span>;
}

export function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h3 className="mb-1.5 px-1 section-label">{title}</h3>
      <div className="divide-y divide-border rounded-2xl border border-border bg-surface">{children}</div>
    </section>
  );
}

export const catalogApp = (catalog: CatalogApp[] | null | undefined, toolkit: string) => catalog?.find((c) => c.toolkit === toolkit);
export const appName = (app: Pick<TeamFileApp, "toolkit" | "name">, known?: CatalogApp) => known?.name ?? app.name ?? app.toolkit;
const connected = (accounts: { toolkit: string; status: string }[] | null | undefined, toolkit: string) => accounts?.some((a) => a.toolkit === toolkit && a.status === "active") ?? false;

/** « Nina, Paul et Lou ». */
export function list(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} et ${names.at(-1)}`;
}
