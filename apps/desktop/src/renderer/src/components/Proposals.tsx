import { BookOpen, Brain, Check, FolderOpen, Hourglass, KeyRound, Loader2, MapPin, Monitor, NotebookPen, Plug, RefreshCw, Send, Sparkles, Square, Trash2, UserPen, Users } from "lucide-react";
import { Component, useContext, useEffect, useState, type ReactElement, type ReactNode } from "react";
import { AGENT_COLORS, MASTER_ID, type Agent, type AgentColor, type AgentInput, type GroupMode, type ReplyTo, type SkillDraft } from "@shared/types";
import type { ChatMessage } from "@shared/types";
import { confirmRemoveAgent, useAgent, useAgents } from "../lib/agents";
import { useMemoryNotes as useMemoryNotesOf } from "../lib/agentMemory";
import { BrandLogo } from "../lib/brands";
import { accountLabel, cardState, parseBlock, resolveApp } from "../lib/connect";
import { useConnections } from "../lib/connections";
import { useDocuments } from "../lib/documents";
import { MessageContext, useScreen } from "../lib/screen";
import { useVault } from "../lib/vault";
import { addressSavedText, hostOf, loginSavedText, secretBlock } from "@shared/vault";
import { useOpenConversation } from "../lib/open";
import { useSkills } from "../lib/skills";
import { lessonKey, useLessons } from "../lib/lessons";
import { missionBlock } from "@shared/missions";
import { parseAgentUpdate } from "@shared/setup";
import { AgentAvatar } from "./AgentAvatar";
import { Cards } from "./Cards";
import { ipcError } from "./Modal";
import { FileCard } from "./Files";
import { AddressForm, LoginForm } from "./Vault";
import { AgentPicker } from "./SkillDialogs";
import { KeptBadge } from "./Lessons";
import { isViewBlock, ViewBlock } from "./views/ViewBlock";
import { RuleProposal } from "./SendRules";
import { ProjectChanges } from "./ProjectChanges";

/**
 * Blocs ```orion-agent```, ```orion-agent-remove```, ```orion-group```, ```orion-connect```, ```orion-screen```,
 * ```orion-secret```, ```orion-skill``` et ```orion-lesson``` écrits par les agents : on les affiche en cartes « Créer
 * l'agent » / « Supprimer l'agent » / « Créer le groupe » / « Connecter » / « Prendre la main » / « Ranger dans mon
 * coffre » / « Créer le savoir-faire » / « Retenir la leçon » au lieu de code brut.
 * L'utilisateur confirme d'un clic.
 */
export function CodeBlock({ children }: { children?: ReactNode }) {
  const code = children as ReactElement<{ className?: string; children?: ReactNode }> | undefined;
  const text = String(code?.props?.children ?? "").trim();
  // Un bloc écrit par un agent ne doit jamais casser l'affichage : sans ce filet, une valeur inattendue (un objet à la
  // place d'un texte, une adresse illisible) vide la fenêtre, et la rouvre vide à chaque lancement sur cette conversation.
  return (
    <BlockBoundary text={text} fallback={<pre>{children}</pre>}>
      <Block code={code} text={text}>
        {children}
      </Block>
    </BlockBoundary>
  );
}

class BlockBoundary extends Component<{ text: string; fallback: ReactNode; children: ReactNode }, { failed: boolean; text: string }> {
  state = { failed: false, text: this.props.text };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  // Le bloc change (la réponse s'écrit encore) : on retente.
  static getDerivedStateFromProps(props: { text: string }, state: { failed: boolean; text: string }) {
    return props.text === state.text ? null : { failed: false, text: props.text };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function Block({ code, text, children }: { code: ReactElement<{ className?: string; children?: ReactNode }> | undefined; text: string; children?: ReactNode }) {
  const language = /language-([\w-]+)/.exec(code?.props?.className ?? "")?.[1];
  // Les vues dans la conversation (ticket 27) : une liste, un agenda, une vue composée…
  if (language && isViewBlock(language, text)) return <ViewBlock language={language} json={text} />;
  if (language === "orion-agent") return <AgentProposal json={text} />;
  if (language === "orion-agent-remove") return <AgentRemoval json={text} />;
  if (language === "orion-agent-update") return <AgentUpdateProposal json={text} />;
  if (language === "orion-group") return <GroupProposal json={text} />;
  if (language === "orion-skill") return <SkillProposal json={text} />;
  if (language === "orion-lesson") return <LessonProposal json={text} />;
  if (language === "orion-connect") return <ConnectProposal json={text} />;
  if (language === "orion-screen") return <ScreenRequest json={text} />;
  if (language === "orion-secret") return <SecretRequest json={text} />;
  if (language === "orion-mission") return <MissionCard json={text} />;
  if (language === "orion-cards") return <Cards json={text} />;
  if (language === "orion-memory") return <MemoryNote json={text} />;
  if (language === "orion-file") return <FileCard json={text} />;
  if (language === "orion-document") return <DocumentNote json={text} />;
  if (language === "orion-wait") return <WaitNote json={text} />;
  // Une routine sur événement (ticket 49) : la carte « À l'écoute » sous la réponse, pas le bloc.
  if (language === "orion-trigger") return null;
  if (language === "orion-rule") return <RuleProposal json={text} />;
  // Les changements de l'agent Dev dans un projet (ProjectChanges.tsx).
  if (language === "orion-changes") return <ProjectChanges json={text} />;
  return <pre>{children}</pre>;
}

function parse<T>(json: string): T | null {
  try {
    return JSON.parse(json) as T;
  } catch {
    return null; // encore en cours d'écriture
  }
}

function Card({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="not-prose my-3 rounded-2xl border border-border bg-surface p-4">
      <p className="flex items-center gap-2 text-xs font-semibold tracking-wide text-warm uppercase">
        {icon}
        {title}
      </p>
      {children}
    </div>
  );
}

function Pending({ label }: { label: string }) {
  return (
    <Card icon={<Sparkles size={13} />} title="Proposition d'Orion">
      <p className="mt-2 flex items-center gap-2 text-[13px] text-muted">
        <Loader2 size={14} className="animate-spin" /> {label}
      </p>
    </Card>
  );
}

function AgentProposal({ json }: { json: string }) {
  const agents = useAgents();
  const [state, setState] = useState<"idle" | "saving" | "error">("idle");
  const [error, setError] = useState("");
  const raw = parse<Partial<AgentInput>>(json);
  if (!raw?.name) return <Pending label="Orion prépare un agent…" />;

  const color: AgentColor = AGENT_COLORS.includes(raw.color as AgentColor) ? (raw.color as AgentColor) : "blue";
  const input: AgentInput = { name: raw.name, role: raw.role ?? "", instructions: raw.instructions ?? "", color };
  const existing = agents.find((a) => a.name.toLowerCase() === input.name.trim().toLowerCase());
  const preview: Agent = existing ?? { id: "preview", createdAt: 0, updatedAt: 0, ...input };

  return (
    <Card icon={<Sparkles size={13} />} title="Nouvel agent proposé">
      <div className="mt-3 flex items-start gap-3">
        <AgentAvatar agent={preview} size={40} />
        <div className="min-w-0 flex-1">
          <p className="display text-[15px] font-semibold">{input.name}</p>
          {input.role && <p className="text-[13px] text-muted">{input.role}</p>}
          {input.instructions && <p className="mt-2 line-clamp-3 text-[13px] text-muted">{input.instructions}</p>}
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2">
        {existing ? (
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-ok">
            <Check size={14} /> {input.name} fait partie de tes agents
          </span>
        ) : (
          <button
            disabled={state === "saving"}
            onClick={async () => {
              setState("saving");
              try {
                await window.orion.agents.create(input);
                setState("idle");
              } catch (e) {
                setError(ipcError(e));
                setState("error");
              }
            }}
            className="send-button rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50"
          >
            Créer {input.name}
          </button>
        )}
        {state === "error" && <span className="text-[13px] text-danger">{error}</span>}
      </div>
    </Card>
  );
}

/**
 * Bloc ```orion-skill``` : un agent propose d'écrire un savoir-faire (une méthode pour la prochaine fois). Tu choisis qui
 * le reçoit (ceux qu'il nomme, sinon lui-même), puis tu le crées d'un clic.
 */
function SkillProposal({ json }: { json: string }) {
  const agents = useAgents();
  const library = useSkills();
  const message = useContext(MessageContext);
  const raw = parse<Partial<SkillDraft> & { agents?: unknown }>(json);
  const named = Array.isArray(raw?.agents) ? raw.agents.filter((n): n is string => typeof n === "string").map((n) => n.trim().toLowerCase()) : [];
  const chosen = agents.filter((a) => named.includes(a.name.toLowerCase())).map((a) => a.id);
  const author = message?.agentId && agents.some((a) => a.id === message.agentId) ? message.agentId : MASTER_ID;
  const [holders, setHolders] = useState<string[] | null>(null);
  const [showMethod, setShowMethod] = useState(false);
  const [state, setState] = useState<"idle" | "saving" | "done" | "error">("idle");
  const [error, setError] = useState("");
  if (!raw?.title || !raw.summary || !raw.method) return <Pending label="L'agent écrit un savoir-faire…" />;

  const draft: SkillDraft = { title: raw.title, summary: raw.summary, method: raw.method };
  const ids = holders ?? (chosen.length ? chosen : [author]);
  const existing = library.list.find((s) => s.title.toLowerCase() === draft.title.trim().replace(/\.$/, "").toLowerCase());

  return (
    <Card icon={<BookOpen size={13} />} title="Nouveau savoir-faire proposé">
      <p className="display mt-3 text-[15px] font-semibold">{draft.title}</p>
      <p className="text-[13px] text-muted">{draft.summary}</p>
      <button onClick={() => setShowMethod((v) => !v)} className="mt-2 text-[13px] font-medium text-accent hover:underline">
        {showMethod ? "Masquer la méthode" : "Voir la méthode"}
      </button>
      {showMethod && <p className="selectable mt-2 max-h-60 overflow-y-auto rounded-xl bg-bg px-3 py-2 text-[13px] whitespace-pre-wrap">{draft.method}</p>}
      {existing || state === "done" ? (
        <p className="mt-3 flex items-center gap-1.5 text-[13px] font-medium text-ok">
          <Check size={14} /> Dans ta bibliothèque de savoir-faire
        </p>
      ) : !library.available ? (
        <p className="mt-3 text-[13px] text-muted">Ton serveur n'a pas encore de bibliothèque de savoir-faire : il faut mettre à jour son service Orion.</p>
      ) : (
        <>
          <p className="mt-3 text-[12px] font-medium text-muted">Qui s'en servira</p>
          <AgentPicker value={ids} onChange={setHolders} disabled={state === "saving"} />
          <div className="mt-3 flex items-center gap-2">
            <button
              disabled={state === "saving"}
              onClick={async () => {
                setState("saving");
                try {
                  await window.orion.skills.create(draft, ids);
                  setState("done");
                } catch (e) {
                  setError(ipcError(e));
                  setState("error");
                }
              }}
              className="send-button rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50"
            >
              {state === "saving" ? "Création…" : "Créer le savoir-faire"}
            </button>
            {state === "error" && <span className="text-[13px] text-danger">{error}</span>}
          </div>
        </>
      )}
    </Card>
  );
}

/**
 * Bloc ```orion-lesson``` : l'utilisateur a corrigé l'agent, qui propose une leçon pour son carnet d'erreurs
 * (main/lessons.ts). « Retenir » l'y range ; sans clic, rien n'est gardé, et la nuit ne la repropose pas.
 */
function LessonProposal({ json }: { json: string }) {
  const agents = useAgents();
  const lessons = useLessons();
  const message = useContext(MessageContext);
  const [state, setState] = useState<"idle" | "saving" | "done" | "error">("idle");
  const [error, setError] = useState("");
  const raw = parse<Record<string, unknown>>(json);
  const field = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const mistake = field(raw?.erreur);
  const why = field(raw?.pourquoi);
  const rule = field(raw?.lecon);
  if (!raw) return <Pending label="L'agent écrit une leçon…" />;
  if (!mistake || !rule) return null;

  const agent = agents.find((a) => a.id === message?.agentId) ?? agents.find((a) => a.master);
  const kept = agent && lessons.list.some((l) => l.agentId === agent.id && l.state === "kept" && lessonKey(l.rule) === lessonKey(rule));
  const skill = field(raw.savoir_faire).replace(/^\[|\]$/g, "");

  return (
    <Card icon={<NotebookPen size={13} />} title="Leçon à retenir">
      <p className="display mt-3 text-[15px] font-semibold">{rule}</p>
      <p className="mt-1 text-[13px] text-muted">
        Après : {mistake}
        {why ? ` ${why}` : ""}
      </p>
      {!agent ? null : kept || state === "done" ? (
        <KeptBadge name={agent.name} />
      ) : !lessons.available ? (
        <p className="mt-3 text-[13px] text-muted">Ton serveur n'a pas encore de carnet d'erreurs : il faut mettre à jour son service Orion.</p>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            disabled={state === "saving"}
            onClick={async () => {
              setState("saving");
              try {
                await window.orion.lessons.create({ agentId: agent.id, mistake, why, rule, ...(skill ? { skill } : {}) });
                setState("done");
              } catch (e) {
                setError(ipcError(e));
                setState("error");
              }
            }}
            className="send-button rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50"
          >
            {state === "saving" ? "Un instant…" : "Retenir"}
          </button>
          <span className="text-[12px] text-faint">{agent.name} l'appliquera dans ses prochaines tâches.</span>
          {state === "error" && <span className="w-full text-[13px] text-danger">{error}</span>}
        </div>
      )}
    </Card>
  );
}

/**
 * Bloc ```orion-agent-update``` (ticket 18, « Configure-moi ») : la fiche qu'un agent propose pour lui-même, ou qu'Orion
 * propose pour un agent qu'il nomme. « Appliquer », puis « Fiche mise à jour · Annuler », qui remet l'ancienne fiche
 * tant que la carte est à l'écran. Rien ne change sans l'appui.
 */
function AgentUpdateProposal({ json }: { json: string }) {
  const agents = useAgents();
  const message = useContext(MessageContext);
  const [before, setBefore] = useState<Pick<Agent, "role" | "instructions"> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const block = parseAgentUpdate(json);
  const author = agents.find((a) => a.id === message?.agentId);
  const card = (title: string, body: ReactNode) => (
    <Card icon={<UserPen size={13} />} title={title}>
      {body}
    </Card>
  );
  if (!block) return card("Fiche proposée", <p className="mt-2 flex items-center gap-2 text-[13px] text-muted"><Loader2 size={14} className="animate-spin" /> Préparation de la fiche…</p>);
  const wanted = block.name?.trim().toLowerCase();
  const target = author && !author.master ? author : wanted ? agents.find((a) => a.name.toLowerCase() === wanted) : undefined;
  if (!target || target.master) return card("Fiche proposée", <p className="mt-2 text-[13px] text-muted">{block.name ?? "Cet agent"} ne fait pas partie de tes agents.</p>);

  const next = { role: block.role || target.role, instructions: block.instructions || target.instructions };
  const same = next.role === target.role.trim() && next.instructions === target.instructions.trim();
  const apply = async (fields: Pick<Agent, "role" | "instructions">, previous: Pick<Agent, "role" | "instructions"> | null) => {
    setBusy(true);
    setError("");
    try {
      // Le profil dédié est gardé tel quel ; le navigateur, les savoir-faire et la voix aussi (absents : inchangés).
      await window.orion.agents.update(target.id, { name: target.name, color: target.color, ...fields, ...(target.engine ? { engine: { profile: target.engine.profile } } : {}) });
      setBefore(previous);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const had = Boolean(target.role.trim() || target.instructions.trim());

  return card(
    target.id === author?.id ? "Ma fiche" : `Fiche de ${target.name}`,
    <>
      <div className="mt-3 flex items-start gap-3">
        <AgentAvatar agent={target} size={40} />
        <div className="min-w-0 flex-1">
          <p className="display text-[15px] font-semibold">{target.name}</p>
          {next.role && <p className="text-[13px] text-muted">{next.role}</p>}
          {next.instructions && (
            <details className="mt-1 text-[13px]">
              <summary className="cursor-pointer text-accent">Voir sa mission</summary>
              <p className="selectable mt-1 whitespace-pre-line text-muted">{next.instructions}</p>
            </details>
          )}
          {had && !same && !before && (
            <details className="mt-1 text-[12px] text-muted">
              <summary className="cursor-pointer">Avant</summary>
              <p className="mt-1">{target.role}</p>
              <p className="selectable mt-1 whitespace-pre-line">{target.instructions}</p>
            </details>
          )}
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2">
        {before ? (
          <>
            <span className="flex items-center gap-1.5 text-[13px] font-medium text-ok">
              <Check size={14} /> Fiche mise à jour
            </span>
            <button disabled={busy} onClick={() => void apply(before, null)} className="rounded-xl px-2.5 py-1.5 text-[13px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50">
              Annuler
            </button>
          </>
        ) : same ? (
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-ok">
            <Check size={14} /> Fiche à jour
          </span>
        ) : (
          <button
            disabled={busy}
            onClick={() => void apply(next, { role: target.role, instructions: target.instructions })}
            className="send-button flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50"
          >
            {busy && <Loader2 size={14} className="animate-spin" />}
            Appliquer
          </button>
        )}
        {error && <span className="text-[13px] text-danger">{error}</span>}
      </div>
    </>,
  );
}

/** Bloc ```orion-agent-remove``` : Orion propose de supprimer un agent. Le bouton demande confirmation, comme la liste. */
function AgentRemoval({ json }: { json: string }) {
  const agents = useAgents();
  const [state, setState] = useState<"idle" | "removing" | "done" | "error">("idle");
  const [error, setError] = useState("");
  const raw = parse<{ name?: string }>(json);
  if (!raw?.name) return <Pending label="Orion prépare une suppression…" />;

  const name = raw.name.trim();
  const agent = agents.find((a) => a.name.toLowerCase() === name.toLowerCase());
  return (
    <Card icon={<Trash2 size={13} />} title="Suppression proposée">
      <div className="mt-3 flex items-start gap-3">
        <AgentAvatar agent={agent} size={40} />
        <div className="min-w-0 flex-1">
          <p className="display text-[15px] font-semibold">{agent?.name ?? name}</p>
          {agent?.role && <p className="text-[13px] text-muted">{agent.role}</p>}
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2">
        {state === "done" ? (
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-ok">
            <Check size={14} /> Agent supprimé : {name}
          </span>
        ) : agent?.master ? (
          <span className="text-[13px] text-muted">Orion, l'agent maître, ne se supprime pas.</span>
        ) : !agent ? (
          <span className="text-[13px] text-muted">{name} ne fait pas partie de tes agents.</span>
        ) : (
          <button
            disabled={state === "removing"}
            onClick={async () => {
              if (!confirmRemoveAgent(agent)) return;
              setState("removing");
              try {
                await window.orion.agents.remove(agent.id);
                setState("done");
              } catch (e) {
                setError(ipcError(e));
                setState("error");
              }
            }}
            className="rounded-xl bg-danger px-3.5 py-1.5 text-[13px] font-medium text-white disabled:opacity-50"
          >
            Supprimer {agent.name}
          </button>
        )}
        {state === "error" && <span className="text-[13px] text-danger">{error}</span>}
      </div>
    </Card>
  );
}

function GroupProposal({ json }: { json: string }) {
  const agents = useAgents();
  const [state, setState] = useState<"idle" | "saving" | "done" | "error">("idle");
  const [error, setError] = useState("");
  const raw = parse<{ name?: string; members?: string[]; mode?: GroupMode }>(json);
  if (!raw?.name) return <Pending label="Orion prépare un groupe…" />;

  const names = raw.members ?? [];
  const members = names.map((n) => agents.find((a) => a.name.toLowerCase() === n.trim().toLowerCase()));
  const missing = names.filter((_, i) => !members[i]);
  const ready = missing.length === 0 && members.length >= 2;

  return (
    <Card icon={<Users size={13} />} title="Nouveau groupe proposé">
      <p className="display mt-3 text-[15px] font-semibold">{raw.name}</p>
      <ul className="mt-2 flex flex-wrap gap-2">
        {names.map((name, i) => (
          <li key={name} className={`flex items-center gap-1.5 rounded-full border border-border py-0.5 pr-2.5 pl-0.5 text-[13px] ${members[i] ? "" : "opacity-50"}`}>
            <AgentAvatar agent={members[i]} size={20} />
            {name}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-muted">{raw.mode === "mentions" ? "Les membres répondent quand tu les @mentionnes." : "Le groupe décide qui répond, selon la question."}</p>
      <div className="mt-3 flex items-center gap-2">
        {state === "done" ? (
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-ok">
            <Check size={14} /> Groupe créé : retrouve-le dans la barre latérale
          </span>
        ) : (
          <button
            disabled={!ready || state === "saving"}
            onClick={async () => {
              setState("saving");
              try {
                await window.orion.groups.create({
                  name: raw.name!,
                  agentIds: members.map((m) => m!.id),
                  mode: raw.mode === "mentions" ? "mentions" : "round",
                  maxTurns: 6,
                });
                setState("done");
              } catch (e) {
                setError(ipcError(e));
                setState("error");
              }
            }}
            className="send-button rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-40"
          >
            Créer le groupe
          </button>
        )}
        {!ready && state !== "done" && missing.length > 0 && (
          <span className="text-xs text-muted">Crée d'abord : {missing.join(", ")}</span>
        )}
        {state === "error" && <span className="text-[13px] text-danger">{error}</span>}
      </div>
    </Card>
  );
}

/**
 * Bloc ```orion-connect``` : l'agent a besoin d'une application qui n'est pas connectée, ou dont le compte a expiré
 * (lib/connect.ts). Un clic ouvre l'autorisation, au nom d'OrionSpace ; une fois connecté, l'app dit à l'agent de
 * continuer (lib/connections.tsx). Les anciens blocs, d'avant les connecteurs, n'ont que le nom : on le cherche dans le
 * catalogue.
 */
function ConnectProposal({ json }: { json: string }) {
  const connections = useConnections();
  const message = useContext(MessageContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = connections?.load;
  useEffect(() => load?.(), [load]);

  const block = parseBlock(json);
  if (!block) {
    return (
      <Card icon={<Plug size={13} />} title="Application à connecter">
        <p className="mt-2 flex items-center gap-2 text-[13px] text-muted">
          <Loader2 size={14} className="animate-spin" /> L'agent prépare une connexion…
        </p>
      </Card>
    );
  }
  const asked = block.app ?? block.toolkit ?? "Cette application";
  const shell = (body: ReactNode, title = "Application à connecter") => (
    <Card icon={<Plug size={13} />} title={title}>
      {body}
    </Card>
  );
  if (!connections || !message) return shell(<p className="mt-2 text-[13px] text-muted">{asked} se connecte depuis « Connecter des applications », en bas de la liste.</p>);
  if (connections.error && (!connections.catalog || !connections.accounts)) return shell(<p className="mt-2 text-[13px] text-muted">{connections.error}</p>);
  if (!connections.catalog || !connections.accounts) {
    return shell(
      <p className="mt-2 flex items-center gap-2 text-[13px] text-muted">
        <Loader2 size={14} className="animate-spin" /> {asked}
      </p>,
    );
  }

  const app = resolveApp(block, connections.catalog);
  if (!app) {
    return shell(
      <>
        <p className="mt-2 text-[14px]">{asked} n'est pas proposée pour le moment.</p>
        <div className="mt-3">
          <button onClick={() => connections.openApps(asked)} className="rounded-xl bg-field px-3.5 py-1.5 text-[13px] font-medium hover:bg-hover">
            Voir les applications
          </button>
        </div>
      </>,
    );
  }

  const request: ReplyTo = { messageId: message.id, ...(message.agentId ? { agentId: message.agentId } : {}), excerpt: `Connecter ${app.name}` };
  const state = cardState(app.toolkit, connections.accounts, block.account);
  const outcome = connections.outcomeOf(message.id);
  const waiting = connections.waitingFor(message.id);
  const run = async (options?: { alias?: string; replace?: string }) => {
    setBusy(true);
    setError("");
    try {
      await connections.connect(app, request, options);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const primary = "send-button flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50";
  const done = (text: string) => (
    <span className="flex items-center gap-1.5 text-[13px] font-medium text-ok">
      <Check size={14} /> {text}
    </span>
  );

  let actions: ReactNode;
  if (waiting) {
    actions = (
      <>
        <span className="flex items-center gap-2 text-[13px] text-muted">
          <Loader2 size={14} className="animate-spin" /> En attente de ta connexion…
        </span>
        <button onClick={() => connections.cancel(message.id)} className="text-[13px] font-medium text-muted hover:text-text">
          Annuler
        </button>
      </>
    );
  } else if (outcome?.kind === "connected") {
    const label = accountLabel(outcome.account);
    actions = done(`${app.name} est connecté${label ? ` (${label})` : ""}. La tâche reprend.`);
  } else if (outcome?.kind === "resumed") {
    actions = done("La tâche reprend.");
  } else if (outcome?.kind === "failed") {
    actions = (
      <>
        <span className="text-[13px] text-danger">La connexion n'a pas abouti.</span>
        <button disabled={busy} onClick={() => void run(block.account ? { alias: block.account } : undefined)} className={primary}>
          Réessayer
        </button>
      </>
    );
  } else if (state.kind === "connected") {
    const label = accountLabel(state.account);
    actions = (
      <>
        {done(`${app.name} est connecté${label ? ` (${label})` : ""}`)}
        {connections.lastMessageId === message.id && (
          <button onClick={() => connections.resume(app, request, state.account)} className={primary}>
            Continuer
          </button>
        )}
      </>
    );
  } else if (state.kind === "reconnect") {
    const { account } = state;
    actions = (
      <button disabled={busy} onClick={() => void run({ replace: account.id, ...(account.alias ? { alias: account.alias } : {}) })} className={primary}>
        <RefreshCw size={14} /> Reconnecter {app.name}
        {account.alias ? ` (${account.alias})` : ""}
      </button>
    );
  } else {
    actions = (
      <button disabled={busy} onClick={() => void run(state.alias ? { alias: state.alias } : undefined)} className={primary}>
        Connecter {app.name}
        {state.alias ? ` (${state.alias})` : ""}
      </button>
    );
  }

  return shell(
    <>
      <div className="mt-3 flex items-start gap-3">
        <BrandLogo brand={app.toolkit} name={app.name} src={app.logo} size={40} />
        <div className="min-w-0 flex-1">
          <p className="display text-[15px] font-semibold">{app.name}</p>
          <p className="text-[13px] text-muted">{block.why ?? (state.kind === "reconnect" ? "Ce compte doit être reconnecté." : app.hint || "Avec ton compte")}</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        {actions}
        {error && <span className="text-[13px] text-danger">{error}</span>}
      </div>
    </>,
    !waiting && (outcome?.kind === "connected" || outcome?.kind === "resumed" || (!outcome && state.kind === "connected")) ? "Application connectée" : undefined,
  );
}

/**
 * Bloc ```orion-screen``` : l'agent a besoin de toi sur son écran (connexion, code reçu par SMS, CAPTCHA). Le bouton
 * ouvre l'écran en grand et te donne la main ; quand tu la rends, Orion lui dit de continuer.
 */
function ScreenRequest({ json }: { json: string }) {
  const screen = useScreen();
  const message = useContext(MessageContext);
  const raw = parse<{ task?: string }>(json);
  if (!raw) return <Pending label="L'agent a besoin de toi…" />;

  const task = raw.task?.trim() || "Une étape t'attend sur l'écran de l'agent.";
  return (
    <Card icon={<Monitor size={13} />} title="À toi de jouer">
      <p className="mt-2 text-[14px]">{task}</p>
      {screen && message ? (
        <div className="mt-3">
          <button
            onClick={() => screen.take({ messageId: message.id, ...(message.agentId ? { agentId: message.agentId } : {}), excerpt: task })}
            className="send-button flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[13px] font-medium"
          >
            <Monitor size={14} /> Prendre la main
          </button>
        </div>
      ) : (
        <p className="mt-2 text-[13px] text-muted">L'écran de l'agent n'est pas disponible sur ce serveur.</p>
      )}
    </Card>
  );
}

/**
 * Bloc ```orion-mission``` : l'agent confie une partie de son travail à un autre agent (missions.ts). L'état vient du
 * service, sur la réponse (`missions`) : en cours (« Voir le fil », « Arrêter »), en attente de ta réponse à sa question
 * (le champ « Ta réponse » la lui envoie, et il reprend), terminée (le compte rendu revient au demandeur, qui reprend),
 * arrêtée, pas aboutie, ou refusée (la raison).
 */
function MissionCard({ json }: { json: string }) {
  const message = useContext(MessageContext);
  const agents = useAgents();
  const openConversation = useOpenConversation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const block = missionBlock(json);
  if (!block) return <Pending label="L'agent prépare une mission…" />;

  const to = agents.find((a) => a.name.toLowerCase() === block.to.replace(/^@/, "").trim().toLowerCase());
  const from = agents.find((a) => a.id === message?.agentId);
  const mission = message?.missions?.find((m) => m.brief === block.mission || (to && m.to === to.id && message.missions?.length === 1));
  const name = to?.name ?? block.to;
  const fromName = from?.name ?? "Orion";
  const link = "text-[13px] font-medium text-accent hover:underline";
  const thread = mission?.threadId && openConversation && (
    <button onClick={() => openConversation(mission.threadId!)} className={link}>
      Voir le fil
    </button>
  );
  const stop = async () => {
    if (!message || !mission) return;
    setBusy(true);
    setError(null);
    try {
      await window.orion.missions.stop(message.id, mission.id);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const reply = async () => {
    if (!message || !mission || !answer.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await window.orion.missions.answer(message.id, mission.id, answer.trim());
      setAnswer("");
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  const stopButton = (
    <button onClick={() => void stop()} disabled={busy} className="flex items-center gap-1 text-[13px] font-medium text-muted hover:text-text disabled:opacity-40">
      <Square size={11} /> Arrêter
    </button>
  );

  let status: ReactNode;
  if (!to) status = <span className="text-[13px] text-muted">{block.to} ne fait pas partie de tes agents.</span>;
  else if (!mission) status = <span className="flex items-center gap-1.5 text-[13px] text-muted"><Loader2 size={14} className="animate-spin" /> {name} va s'en occuper…</span>;
  else if (mission.state === "running")
    status = (
      <>
        <span className="flex items-center gap-1.5 text-[13px] text-muted">
          <Loader2 size={14} className="animate-spin" /> {name} s'en occupe
        </span>
        {thread}
        {stopButton}
      </>
    );
  else if (mission.state === "needs_input")
    status = (
      <>
        <span className="text-[13px] font-medium text-warn-text">{name} attend ta réponse</span>
        {thread}
        {stopButton}
      </>
    );
  else if (mission.state === "done")
    status = (
      <>
        <span className="flex items-center gap-1.5 text-[13px] font-medium text-ok">
          <Check size={14} /> Terminée
        </span>
        <span className="text-[13px] text-muted">{mission.followUp ? `${fromName} a repris avec le compte rendu.` : `${fromName} reprend avec le compte rendu…`}</span>
        {thread}
      </>
    );
  else if (mission.state === "stopped")
    status = (
      <>
        <span className="text-[13px] text-muted">Arrêtée</span>
        {thread}
      </>
    );
  else
    status = (
      <>
        <span className="text-[13px] text-muted">{mission.refusal ?? `${name} n'a pas pu terminer.`}</span>
        {mission.state === "failed" && thread}
      </>
    );

  return (
    <Card icon={<Send size={13} />} title={`Mission confiée à ${name}`}>
      <div className="mt-3 flex items-start gap-3">
        {to && <AgentAvatar agent={to} size={30} />}
        <div className="min-w-0 flex-1">
          <p className="line-clamp-3 text-[14px]">{block.mission}</p>
          {block.doneWhen && <p className="mt-1 text-[12px] text-muted">Fini quand : {block.doneWhen}</p>}
        </div>
      </div>
      {mission?.state === "needs_input" && mission.question && (
        <div className="mt-3 rounded-xl bg-field px-3 py-2.5">
          <p className="text-[12px] text-muted">{name} te demande</p>
          <p className="selectable mt-0.5 text-[14px] font-medium whitespace-pre-wrap">{mission.question}</p>
          <form
            className="mt-2 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void reply();
            }}
          >
            <input
              value={answer}
              disabled={busy}
              maxLength={8000}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder="Ta réponse"
              aria-label={`Ta réponse à ${name}`}
              className="selectable min-w-0 flex-1 rounded-xl border border-border bg-surface px-3 py-2 text-[14px] outline-none placeholder:text-faint focus:border-accent"
            />
            <button type="submit" disabled={busy || !answer.trim()} className="send-button shrink-0 rounded-xl px-3.5 py-2 text-[13px] font-medium disabled:opacity-40">
              {busy ? <Loader2 size={14} className="animate-spin" /> : "Répondre"}
            </button>
          </form>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">{status}</div>
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
    </Card>
  );
}

/**
 * Bloc ```orion-secret``` : l'agent a besoin de ce que garde le coffre de ton serveur (shared/vault.ts), et le coffre
 * n'a rien pour ce site.
 * - Une connexion (`login`, `origin` : l'adresse exacte de la page de connexion) : tu ranges ton identifiant et ton mot
 *   de passe, et Orion lui dit de continuer ; il s'en sert sans jamais voir le mot de passe.
 * - Une adresse (`address`, `origin` : le site où la remplir) : tu la ranges, et il la remplit sur ce site.
 * - Une clé d'accès ou une carte bancaire : le coffre ne les garde pas ; la carte le dit, sans champ.
 * Le bloc ne contient jamais de secret. Le domaine s'affiche en entier, en gras : un agent piégé qui demanderait le mot
 * de passe d'un faux site se voit.
 */
function SecretRequest({ json }: { json: string }) {
  const vault = useVault();
  const screen = useScreen();
  const message = useContext(MessageContext);
  const agents = useAgents();
  const block = secretBlock(json);
  useEffect(() => vault?.load(), [vault?.load]);
  if (!block) return <Pending label="L'agent a besoin de ton coffre…" />;

  const card = (title: string, children: ReactNode) => (
    <Card icon={block.kind === "address" ? <MapPin size={13} /> : <KeyRound size={13} />} title={title}>
      {children}
    </Card>
  );

  // Une clé d'accès : rien ne permet à l'agent de s'en servir sans pouvoir la lire. Pas de champ, pas de « Prendre la main ».
  if (block.kind === "key") {
    return card(
      block.service ? `Clé d'accès ${block.service}` : "Clé d'accès",
      <p className="mt-2 text-[14px]">Ton coffre ne sait pas encore garder les clés d'accès. N'écris pas ta clé dans la conversation : elle y resterait.</p>,
    );
  }

  const label = block.label;
  const title = block.kind === "address" ? (label ? `Adresse pour ${label}` : "Ton adresse") : block.kind === "payment" ? (label ? `Paiement sur ${label}` : "Paiement") : label ? `Connexion à ${label}` : "Connexion";
  const request: ReplyTo | null = message ? { messageId: message.id, ...(message.agentId ? { agentId: message.agentId } : {}), excerpt: title } : null;
  const takeLabel = block.kind === "login" ? "Je préfère me connecter moi-même" : block.kind === "address" ? "Je préfère la remplir moi-même" : "Prendre la main";
  const takeScreen = screen && request && (
    <button type="button" onClick={() => screen.take(request)} className="flex items-center gap-1.5 text-[13px] font-medium text-muted hover:text-text">
      <Monitor size={14} /> {takeLabel}
    </button>
  );
  const unavailable = (why: string) =>
    card(
      title,
      <>
        <p className="mt-2 text-[14px]">{why}</p>
        {takeScreen && <div className="mt-3">{takeScreen}</div>}
      </>,
    );

  if (block.kind === "payment") return unavailable("Ton coffre ne garde pas encore tes cartes bancaires. Pour payer, prends la main sur l'écran de l'agent.");
  if (block.kind === "other") return unavailable("Ton coffre ne sait pas encore garder ce genre de secret.");

  const origin = block.origin;
  const host = origin ? hostOf(origin) : "";
  const name = agents.find((a) => a.id === message?.agentId)?.name ?? "Orion";
  const savedLine = (text: string, resumeWith: string) =>
    card(
      title,
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex items-center gap-1.5 text-[13px] font-medium text-ok">
          <Check size={14} /> {text} · {host}
        </span>
        {vault && request && vault.lastMessageId === message?.id && !vault.resumed(request.messageId) && (
          <button onClick={() => vault.resume(resumeWith, request)} className="send-button rounded-xl px-3.5 py-1.5 text-[13px] font-medium">
            Continuer
          </button>
        )}
      </div>,
    );
  const site = (
    <p className="mt-3 text-[13px] text-muted">
      Site <span className="font-semibold break-all text-text">{host}</span>
    </p>
  );

  if (block.kind === "address") {
    if (!origin) return unavailable("Ce site n'est pas sécurisé (pas de cadenas dans ton navigateur) : Orion n'y remplit pas ton adresse.");
    if (!vault || vault.available === false || vault.addressesAvailable === false || !request) return unavailable("Ton serveur ne sait pas encore garder tes adresses.");
    const saved = vault.addresses?.find((a) => a.origin === origin);
    if (saved) return savedLine("Rangée dans ton coffre", addressSavedText(saved));
    return card(
      title,
      <>
        <p className="mt-2 text-[14px]">
          {name} a besoin de ton adresse pour remplir la page. Elle va dans ton coffre : {name} la remplira sur ce site, sans que tu aies à la redonner.
        </p>
        {site}
        <AddressForm origin={origin} submit="Ranger dans mon coffre et continuer" onSubmit={(input) => vault.saveAddress(input, request)}>
          {takeScreen}
        </AddressForm>
        <p className="mt-2 text-[12px] text-muted">Vérifie que c'est bien le site où tu veux la donner.</p>
      </>,
    );
  }

  if (!origin) return unavailable("Cette adresse n'est pas sûre (elle ne commence pas par https://) : Orion n'y range pas de mot de passe.");
  if (!vault || vault.available === false || !request) return unavailable("Ton serveur ne sait pas encore garder tes mots de passe.");
  const saved = vault.logins?.find((l) => l.origin === origin);
  if (saved) return savedLine("Rangé dans ton coffre", loginSavedText(saved));
  return card(
    title,
    <>
      <p className="mt-2 text-[14px]">
        {name} a besoin de se connecter à ton compte. Ton mot de passe va dans ton coffre : {name} s'en sert sans jamais le voir.
      </p>
      {site}
      <LoginForm origin={origin} username={block.username} submit="Ranger dans mon coffre et continuer" onSubmit={(input) => vault.save({ ...input, label }, request)}>
        {takeScreen}
      </LoginForm>
      <p className="mt-2 text-[12px] text-muted">Vérifie que c'est bien le site où tu veux te connecter.</p>
    </>,
  );
}

/** Bloc ```orion-document``` : l'agent a décrit un document de l'utilisateur. Une ligne, qui l'ouvre. */
function DocumentNote({ json }: { json: string }) {
  const { list, open } = useDocuments();
  const raw = parse<unknown>(json);
  const items = (Array.isArray(raw) ? raw : raw ? [raw] : []) as { id?: unknown; category?: unknown }[];
  const docs = items.flatMap((i) => list.filter((d) => d.id === i.id).map((d) => ({ doc: d, category: typeof i.category === "string" ? i.category.trim() : "" })));
  if (docs.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      {docs.map(({ doc, category }) => (
        <button key={doc.id} onClick={() => open(doc.id)} className="flex items-start gap-1.5 text-left text-[12px] text-muted hover:text-text">
          <FolderOpen size={13} className="mt-0.5 shrink-0 text-accent" />
          <span>
            Rangé dans tes documents : {doc.name}
            {category ? ` (${category})` : ""}
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * Bloc ```orion-wait``` : ce que l'agent attend (apps/sync/src/waits.ts). « J'attends : la réponse d'Hexa · un mail de
 * hexa.com · jusqu'au 26 nov. · Annuler », puis ce qu'il en est (arrivé, date passée, annulé), d'après le service.
 */
function WaitNote({ json }: { json: string }) {
  const message = useContext(MessageContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const raw = parse<{ what?: unknown; from?: unknown; until?: unknown }>(json);
  const what = typeof raw?.what === "string" ? raw.what.trim() : "";
  if (!what) return null;
  const state = message?.waits?.find((w) => w.what === what);
  const from = state?.from ?? (typeof raw?.from === "string" ? raw.from.replace(/^@/, "") : undefined);
  const date = (at: number) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(at);
  const until = state?.until ?? (typeof raw?.until === "string" ? Date.parse(raw.until) : NaN);
  let line: string;
  if (state?.state === "arrived") line = `Arrivé ${state.mail ? `le ${date(state.mail.at)} : « ${state.mail.subject} »` : ""} · ${what}`;
  else if (state?.state === "expired") line = from ? `Pas de réponse à la date limite · ${what}` : `C'était prévu le ${date(state.until)} · ${what}`;
  else if (state?.state === "cancelled") line = `Plus attendu · ${what}`;
  else if (state?.state === "replaced") line = `Remplacé par une attente plus récente · ${what}`;
  else line = `J'attends : ${what}${from ? ` · un mail de ${from}` : ""}${Number.isFinite(until) ? ` · ${from ? "jusqu'au" : "le"} ${date(until)}` : ""}`;
  const cancel = async () => {
    if (!state) return;
    setBusy(true);
    setError(null);
    try {
      await window.orion.chat.cancelWait(state.id);
    } catch (e) {
      setError(ipcError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <p className={`flex items-start gap-1.5 text-[12px] ${state?.state === "open" || !state ? "text-muted" : "text-faint"}`}>
        <Hourglass size={13} className={`mt-0.5 shrink-0 ${state?.state === "open" ? "text-accent" : ""}`} />
        <span>
          {line}
          {state?.state === "open" && (
            <>
              {" · "}
              <button onClick={() => void cancel()} disabled={busy} className="font-medium hover:text-text disabled:opacity-40">
                Annuler
              </button>
            </>
          )}
        </span>
      </p>
      {error && <p className="pl-[19px] text-[12px] text-danger">{error}</p>}
    </div>
  );
}

const NO_MESSAGE: ChatMessage = { id: "", role: "user", text: "", createdAt: 0 };

/**
 * Bloc ```orion-memory``` : ce que l'agent vient de retenir (ou d'oublier) dans sa mémoire propre, en une ligne. Depuis
 * le ticket #19, les lignes viennent du résultat réel (MemoryNotes.tsx, sous la réponse) : ce bloc ne s'affiche plus que
 * pour une ancienne réponse allée au bout, sans elles.
 */
function MemoryNote({ json }: { json: string }) {
  const message = useContext(MessageContext);
  const agent = useAgent(message?.agentId);
  const resolved = useMemoryNotesOf(message ?? NO_MESSAGE, agent);
  if (message && (resolved.source || message.status !== "done")) return null;
  const raw = parse<unknown>(json);
  const items = (Array.isArray(raw) ? raw : raw ? [raw] : []) as { remember?: unknown; forget?: unknown }[];
  const lines = items.flatMap((i) => [
    ...(typeof i.remember === "string" && i.remember.trim() ? [`Retenu : ${i.remember.trim()}`] : []),
    ...(typeof i.forget === "string" && i.forget.trim() ? [`Oublié : ${i.forget.trim()}`] : []),
  ]);
  if (lines.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      {lines.map((line, i) => (
        <p key={i} className="flex items-start gap-1.5 text-[12px] text-muted">
          <Brain size={13} className="mt-0.5 shrink-0 text-accent" /> {line}
        </p>
      ))}
    </div>
  );
}
