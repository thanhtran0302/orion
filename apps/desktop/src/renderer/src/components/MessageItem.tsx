import { AlarmClock, AlertCircle, ArrowUpRight, Check, ChevronDown, CirclePause, CloudOff, FileText, Hourglass, Loader2, Mic, RotateCcw, Square, Users } from "lucide-react";
import { useMemo, useState, type ComponentProps, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Agent, Approval, ApprovalChoice, Attachment, ChatMessage, Contribution, Question, QuestionAnswer } from "@shared/types";
import { answeredFrom } from "@shared/answers";
import { clock, duration } from "../lib/format";
import { choiceLabel, isRecommended, stripSpeakerName } from "@shared/text";
import { useAgent, useAgents, useGroups } from "../lib/agents";
import { useDocuments } from "../lib/documents";
import { percent, useUploads } from "../lib/uploads";
import { remarkBreaks, remarkFiles } from "../lib/markdown";
import { useMentionApps } from "../lib/connections";
import { remarkMentions } from "../lib/mentions";
import { usePhoneLayout } from "../lib/platform";
import { MessageContext } from "../lib/screen";
import { Activity } from "./Activity";
import { AgentAvatar } from "./AgentAvatar";
import { Delegations } from "./Delegations";
import { RoutineCards } from "./RoutineCard";
import { FiredLine, RoutineLine } from "./RoutineLines";
import { SendLines } from "./SendRules";
import { AccessCards } from "./AccessCards";
import { approvalLine } from "@shared/trust";
import { MASTER_ID } from "@shared/types";
import { useTrust } from "../lib/trust";
import { useRoutines } from "../lib/routines";
import { AgentHoverCard } from "./AgentHoverCard";
import { MentionChip, useMention } from "./Mention";
import { CopyButton, MessageActions, ReplyQuote } from "./Reply";
import { AgentReaction, UserReaction } from "./Reactions";
import { CodeBlock } from "./Proposals";
import { MemoryNotes } from "./MemoryNotes";
import { BrainNotes } from "./BrainNotes";
import { LiveSources } from "./views/Research";
import { ReminderActions } from "./views/Reminders";
import { FileChip } from "./Files";
import { MarkdownTable } from "./TableTools";
import { hidePaths, isShareable } from "@shared/paths";
import { engineBusy, friendlyError } from "@shared/errors";
import { busyLine, waitingBusy } from "@shared/busy";
import { holdNote } from "@shared/holds";

type Props = {
  message: ChatMessage;
  /** Plusieurs agents parlent dans la conversation : chaque réponse porte le nom de son agent. */
  showName?: boolean;
  /** Premier message d'une suite du même agent : on affiche sa mascotte. */
  showAvatar?: boolean;
  onAnswer: (approvalId: string, choice: ApprovalChoice) => void;
  onRespond: (questionId: string, answer: QuestionAnswer) => void;
  /** Arrêter les sous-tâches que l'agent a lancées en arrière-plan. */
  onStopTasks?: (delegationId: string) => Promise<void>;
  /** La dernière réponse n'a pas abouti (erreur, ou interrompue) : « Réessayer » la relance. */
  onRetry?: () => Promise<void>;
  /** Moteurs saturés (`busy`, ticket 21) : « Annuler », le message ne repartira plus tout seul. */
  onCancelBusy?: () => Promise<void>;
  /** Un moteur de secours a fait cette réponse, et c'est la première fois depuis une heure dans la conversation. */
  relayNote?: boolean;
  /** Un autre agent est mieux placé pour ce message (`hint`) : « Lui demander » le lui pose. */
  onForward?: () => Promise<void>;
  /** Un message qui attend le réseau (`outbox`) : l'annuler, le reprendre dans le champ, ou le renvoyer après « Pas envoyé ». */
  outbox?: OutboxActions;
  /** L'agent a réagi à ce message au lieu d'y répondre (`Reaction.auto`) : « Lui faire répondre ». */
  onAnswerAnyway?: () => Promise<void>;
  /**
   * iPhone : le texte de la réponse se sélectionne (« Sélectionner le texte »). Sinon un appui long ouvre ses actions
   * (`MessageSheet`). Les boutons Répondre et Copier ne tiennent pas à côté de la bulle : Copier passe dessous.
   */
  selecting?: boolean;
  /**
   * Une réponse de groupe en cours (ticket 16) : « Arrêter Léa » met en pause le membre qui travaille, comme « stop
   * @Léa ». Au survol sur Mac ; sur iPhone, sur la ligne de concertation, et dans les actions de la bulle (`MessageSheet`).
   */
  onPause?: (agentId: string) => Promise<void>;
};

/** L'heure d'un message, « 09:42 », à côté du nom de l'agent. */
function hourOf(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Début de « PASS » : on ne l'affiche pas pendant qu'il s'écrit. */
const PASS_PREFIX = /^\W*(p|pa|pas|pass)\W*$/i;

export type OutboxActions = { cancel: () => Promise<void>; edit?: () => Promise<void>; resend: () => Promise<void> };

export function MessageItem({ message, showName, showAvatar, onAnswer, onRespond, onStopTasks, onRetry, onCancelBusy, onForward, outbox, onAnswerAnyway, selecting, relayNote, onPause }: Props) {
  const agent = useAgent(message.agentId);
  const agents = useAgents();
  const groups = useGroups();
  const apps = useMentionApps();
  const plugins = useMemo(() => [remarkGfm, remarkMentions(agents, groups, apps), remarkFiles], [agents, groups, apps]);
  const phone = usePhoneLayout();
  const routines = useRoutines();
  // Les niveaux de confiance (ticket 7) : « Toujours autoriser exactement cette commande pour {Agent} ».
  const trusting = useTrust().available;
  if (message.status === "passed") return null;
  if (message.role === "user") return <UserMessage message={message} onForward={onForward} outbox={outbox} onAnswerAnyway={onAnswerAnyway} />;
  // Une routine rétablie, des passages manqués, « rien à signaler » : une ligne discrète, pas une bulle.
  const quiet = message.reminder?.outcome;
  // Une routine sur événement qui attend l'heure suivante, ou mise en pause toute seule (RoutineLines.tsx).
  if (quiet === "limited" || quiet === "paused") return <RoutineLine message={message} />;
  if (quiet === "recovered" || quiet === "missed" || quiet === "quiet") {
    return (
      <p className="fade-in flex items-center justify-center gap-1.5 px-6 text-center text-[12px] text-muted">
        <AlarmClock size={12} className="shrink-0" />
        {message.text}
      </p>
    );
  }

  const running = message.status === "running";
  const text = showName ? stripSpeakerName(message.text, agent?.name) : message.text;
  const empty = !text || (showName === true && running && PASS_PREFIX.test(text));
  // Réglée ailleurs (`settled`) : plus de boutons, une ligne comme un feu vert donné.
  const pending = message.approvals?.filter((a) => a.state !== "answered" && a.state !== "settled") ?? [];
  const answered = message.approvals?.filter((a) => a.state === "answered" || a.state === "settled") ?? [];
  // Une question réglée (répondue, ou qui n'attend plus) reste en une ligne, comme un feu vert donné.
  const asking = message.questions?.filter((q) => q.state !== "answered" && q.state !== "closed") ?? [];
  const settled = message.questions?.filter((q) => q.state === "answered" || q.state === "closed") ?? [];
  // Ce qui suit la réponse s'aligne sur son texte, au bout du trait (`trail`, styles.css).
  const indent = "pl-[32px]";
  // Réponse mise en page (fiches, tableau, image, titres) : plus large, comme un document.
  const rich = !empty && RICH.test(text);
  // Tous les moteurs saturés (ticket 21) : le message repart tout seul, tant que la réponse est la dernière à relancer.
  const waiting = Boolean(onRetry) && waitingBusy(message.busy);
  const busyText = message.status === "error" && (waiting || message.busy?.end === "gaveUp") ? busyLine(message.busy, Date.now()) : null;

  return (
    <div className="fade-in space-y-2">
      {message.fired && <FiredLine fired={message.fired} />}
      <Activity tools={message.tools ?? []} running={running} />
      <LiveSources tools={message.tools} running={running} />
      {message.deliberation && <Deliberation items={message.deliberation} lead={agent?.name} running={running} onPause={onPause} />}
      {answered.map((a) => (
        <p key={a.id} className="text-center text-[12px] text-muted">
          {approvalLine(a) ?? (a.state === "settled" ? "N'attend plus de réponse" : a.answer === "deny" ? "Tu as refusé" : "Feu vert donné")}
          {approvalLine(a) ? "" : answeredFrom(a)} · <span className="text-faint">{a.detail.split("\n")[0].slice(0, 80)}</span>
        </p>
      ))}
      {message.reminder && (
        <p className={`flex items-center gap-1.5 ${indent} text-[12px] ${message.reminder.outcome === "failed" ? "text-danger" : "text-muted"}`}>
          {message.reminder.outcome === "failed" ? <AlertCircle size={13} className="shrink-0" /> : <AlarmClock size={13} className="shrink-0" />}
          Routine ·{" "}
          {message.reminder.key && routines.available ? (
            <button onClick={() => routines.openPage(message.reminder!.key)} className="truncate text-faint hover:text-text hover:underline">
              {message.reminder.name}
            </button>
          ) : (
            <span className="truncate text-faint">{message.reminder.name}</span>
          )}
          {message.reminder.outcome === "failed" && <span> · n'a pas abouti</span>}
        </p>
      )}
      {settled.map((q) => (
        <p key={q.id} className="text-center text-[12px] text-muted">
          <span className="text-faint">{q.question.split("\n")[0].slice(0, 80)}</span> ·{" "}
          {q.state === "answered" ? (
            <>
              Ta réponse{answeredFrom(q)} : <span className="font-medium text-text">{q.answer}</span>
            </>
          ) : (
            "n'attend plus de réponse"
          )}
        </p>
      ))}

      {(!empty || running) && (
        <div className="group/message">
          {/* Premier message d'une suite : la mascotte de l'agent, son nom et l'heure. Le trait part de là. */}
          {showAvatar && (
            <p className="mb-1.5 flex items-center gap-2.5">
              <WithCard agent={agent} className="inline-flex shrink-0">
                <AgentAvatar agent={agent} size={22} />
              </WithCard>
              <span className="display truncate text-[17px] leading-none">
                <WithCard agent={agent}>{agent?.name ?? "Agent supprimé"}</WithCard>
              </span>
              <span className="section-label shrink-0 text-faint">{hourOf(message.createdAt)}</span>
            </p>
          )}
          <div className="flex items-end gap-2.5">
          <div className={`trail ${showAvatar ? "" : "trail-joined"} min-w-0 ${rich ? "w-full max-w-[752px]" : "max-w-[85%] phone:max-w-full"}`}>
            <div data-bubble className="py-0.5 text-[15px]">
              {empty ? (
                <span className="flex items-center gap-2.5 text-muted">
                  <span className="typing" aria-label="En train d'écrire">
                    <i />
                    <i />
                    <i />
                  </span>
                  {message.interim && <span className="text-[14px]">{hidePaths(message.interim)}</span>}
                </span>
              ) : (
                <div className={`md ${!phone || selecting ? "selectable" : "no-callout"} ${running ? "caret" : ""}`}>
                  <MessageContext.Provider value={message}>
                    <Markdown remarkPlugins={plugins} components={{ pre: CodeBlock, a: Link, img: Picture, table: Table, span: Span }}>
                      {text}
                    </Markdown>
                  </MessageContext.Provider>
                </div>
              )}
            </div>
            {!empty && running && message.interim && <p className="mt-1 text-[12px] text-muted">{hidePaths(message.interim)}</p>}
          </div>
          {!empty && !running && !phone && <MessageActions message={message} text={text} />}
          {/* Au survol sur Mac, toujours là sur iPad ; sur iPhone, dans les actions de la bulle (appui long). */}
          {running && onPause && message.agentId && !phone && (
            <PauseButton name={agent?.name ?? "ce membre"} onPause={() => onPause(message.agentId!)} className="opacity-0 group-hover/message:opacity-100 focus-visible:opacity-100 ios:opacity-100" />
          )}
          </div>
        </div>
      )}
      {/* Sous la réponse, hors de sa ligne. */}
      {!empty && !running && phone && (
        <div className="trail -mt-2">
          <CopyButton text={text} rich className="touch-target -mb-2 ml-0.5 rounded-full text-faint active:text-text" />
        </div>
      )}
      {/* Ta réaction (Reactions.tsx) : la toucher la retire. */}
      {!empty && !running && <UserReaction message={message} className={`${indent} -mt-1`} />}
      {/* Un rappel qui arrive : « Fait » et « Plus tard », puis ce qu'on en a fait (tickets 31 et 8). */}
      {message.reminder && !message.reminder.outcome && <ReminderActions message={message} className={indent} />}
      {/* Ce que la réponse a changé dans sa mémoire (ticket #19). */}
      {!running && <MemoryNotes message={message} agent={agent} className={indent} />}
      {/* Ce que la réponse a noté dans le cerveau (ticket #25). */}
      {!running && <BrainNotes message={message} className={indent} />}

      {pending.map((a) => (
        <div key={a.id} className={indent}>
          <ApprovalCard
            approval={a}
            who={agent?.name}
            onAnswer={(choice) => onAnswer(a.id, choice)}
            // Une autorisation exacte, par agent, que le service applique en répondant « une fois » (jamais « always » à Hermes).
            onAlways={trusting && a.detail ? async () => void (await window.orion.trust.allowCommand(message.agentId ?? MASTER_ID, a.detail)) : undefined}
          />
        </div>
      ))}
      {asking.map((q) => (
        <div key={q.id} className={indent}>
          <QuestionCard question={q} who={agent?.name} onRespond={(answer) => onRespond(q.id, answer)} />
        </div>
      ))}

      {(message.delegations?.length ?? 0) > 0 && (
        <div className={indent}>
          <Delegations delegations={message.delegations!} agentName={agent?.name} onStop={onStopTasks} />
        </div>
      )}

      {(message.routines?.length ?? 0) > 0 && (
        <div className={indent}>
          <RoutineCards changes={message.routines!} messageId={message.id} />
        </div>
      )}

      {/* Les envois partis sans fenêtre (ticket 42) : « Part dans 10 s… Annuler », « Parti sans te redemander… ». */}
      <SendLines messageId={message.id} className={indent} />
      {/* Ce que l'agent veut lire ou modifier dans tes applications (ticket 7). */}
      <AccessCards messageId={message.id} className={indent} />

      {(message.status === "error" || message.status === "stopped") && (
        <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${indent}`}>
          {busyText ? (
            <p className="flex items-start gap-2 text-[13px] text-muted" role="status">
              <Hourglass size={15} className="mt-0.5 shrink-0" />
              {busyText}
            </p>
          ) : message.status === "error" ? (
            // Un moteur saturé n'est pas une panne : une ligne calme, pas une erreur rouge.
            <p className={`flex items-start gap-2 text-[13px] ${engineBusy(message.error) ? "text-muted" : "text-danger"}`}>
              {engineBusy(message.error) ? <Hourglass size={15} className="mt-0.5 shrink-0" /> : <AlertCircle size={15} className="mt-0.5 shrink-0" />}
              {friendlyError(message.error)}
            </p>
          ) : (
            <p className="flex items-center gap-1.5 text-[12px] text-faint">
              <Square size={10} /> Arrêté
            </p>
          )}
          {onRetry && <RetryButton onRetry={onRetry} label={waiting ? "Réessayer maintenant" : undefined} />}
          {waiting && onCancelBusy && <CancelBusyButton onCancel={onCancelBusy} />}
        </div>
      )}
      {message.status === "done" && ((message.tools?.length ?? 0) > 0 || (message.delegations?.length ?? 0) > 0) && (
        <div className={`${indent}`}>
          <Done message={message} />
        </div>
      )}
      {relayNote && message.status === "done" && (
        <p className={`${indent} text-[12px] text-faint`} title="Le moteur habituel était saturé. Un autre a fait le travail ; le style peut varier un peu.">
          Ton agent a pris le relais avec un autre moteur : le sien était saturé.
        </p>
      )}
    </div>
  );
}

function UserMessage({ message, onForward, outbox, onAnswerAnyway }: { message: ChatMessage; onForward?: () => Promise<void>; outbox?: OutboxActions; onAnswerAnyway?: () => Promise<void> }) {
  const agents = useAgents();
  const groups = useGroups();
  const apps = useMentionApps();
  const documents = useDocuments();
  const uploads = useUploads();
  // Une pièce jointe gardée dans les documents s'ouvre en grand ; une autre (envoyée avant, ou supprimée depuis), non.
  const openable = (a: Attachment) => (a.documentId && documents.list.some((d) => d.id === a.documentId) ? () => documents.open(a.documentId!) : undefined);
  const plugins = useMemo(() => [remarkGfm, remarkBreaks, remarkMentions(agents, groups, apps)], [agents, groups, apps]);
  const attachments = message.attachments ?? [];
  return (
    <div className="fade-in flex flex-col items-end gap-1.5">
      {attachments.length > 0 && (
        <div className="flex max-w-[75%] flex-wrap justify-end gap-1.5">
          {attachments.map((a) => {
            const onOpen = openable(a);
            // En train de partir vers les documents : un gros fichier met du temps.
            const upload = uploads.find((u) => u.id === a.id);
            const item = a.preview ? (
              <span className="relative block">
                <img src={a.preview} alt={a.name} className="max-h-56 max-w-64 rounded-2xl border border-border object-cover" />
                {upload && <span className="absolute right-2 bottom-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-medium text-white tabular-nums">{percent(upload)}</span>}
              </span>
            ) : (
              <span className="flex items-center gap-2 rounded-2xl border border-border bg-surface px-3 py-2 text-[13px]">
                {upload ? <Loader2 size={16} className="shrink-0 animate-spin text-muted" /> : <FileText size={16} className="shrink-0 text-muted" />}
                <span className="max-w-48 truncate">{a.name}</span>
                {upload && <span className="shrink-0 text-[12px] text-muted tabular-nums">{percent(upload)}</span>}
              </span>
            );
            return onOpen ? (
              <button key={a.id} onClick={onOpen} className="rounded-2xl text-left transition-opacity hover:opacity-85" aria-label={`Ouvrir ${a.name}`} title="Ouvrir dans tes documents">
                {item}
              </button>
            ) : (
              <span key={a.id}>{item}</span>
            );
          })}
        </div>
      )}
      {message.replyTo && <ReplyQuote reply={message.replyTo} />}
      {message.text && (
        <div className="group/message flex w-full items-center justify-end gap-1">
          {/* Sur Mac, Copier au survol, comme à côté d'une réponse. Sur iPhone et iPad, un appui long sélectionne ton texte. */}
          <div className="opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 ios:hidden">
            <CopyButton text={message.text} rich />
          </div>
          <div className="md md-user selectable max-w-[75%] rounded-bubble rounded-br-md bg-user px-4 py-2.5 text-[15px] text-user-text">
            {/* Message vocal : le texte est sa transcription. */}
            {message.voice && (
              <p className="flex items-center gap-1.5 text-[12px] font-medium text-user-text/80">
                <Mic size={12} aria-hidden="true" /> Message vocal · {clock(message.voice.durationMs)}
              </p>
            )}
            <Markdown remarkPlugins={plugins} components={{ a: Link, span: UserSpan }}>
              {message.text}
            </Markdown>
          </div>
        </div>
      )}
      {/* La réaction d'un agent : au lieu de répondre à un « merci », sans travailler (Reactions.tsx). */}
      <AgentReaction message={message} onAnswer={onAnswerAnyway} />
      {message.delivery && (
        <p className="mr-2 text-[11px] text-faint">
          {message.delivery === "steered" ? "Transmis pendant qu'il travaillait" : "Sera pris en compte dès qu'il aura fini"}
        </p>
      )}
      {message.outbox && <OutboxNote state={message.outbox} actions={outbox} />}
      {message.triage && <TriageNote triage={message.triage} />}
      {message.hold && <HoldNote hold={message.hold} />}
      {message.hint && <HintNote hint={message.hint} onForward={onForward} />}
    </div>
  );
}

/**
 * Un message écrit sans réseau (main/outbox.ts) : « Envoi dès que tu as du réseau », il part seul à son retour ; ou
 * « Pas envoyé », il ne partira plus sans toi. Annuler le retire, Modifier le remet dans le champ.
 */
function OutboxNote({ state, actions }: { state: NonNullable<ChatMessage["outbox"]>; actions?: OutboxActions }) {
  const [busy, setBusy] = useState(false);
  const act = (action: () => Promise<void>) => () => {
    setBusy(true);
    void action().finally(() => setBusy(false));
  };
  const button = (label: string, action: () => Promise<void>) => (
    <>
      <span aria-hidden="true">·</span>
      <button onClick={act(action)} disabled={busy} className="font-medium text-muted hover:text-text disabled:opacity-40">
        {label}
      </button>
    </>
  );
  return (
    <p className={`mr-2 flex flex-wrap items-center justify-end gap-1 text-[11px] ${state === "failed" ? "text-danger" : "text-faint"}`} role="status">
      {state === "failed" ? <AlertCircle size={11} aria-hidden="true" /> : <CloudOff size={11} aria-hidden="true" />}
      <span>{state === "failed" ? "Pas envoyé" : "Envoi dès que tu as du réseau"}</span>
      {actions && state === "failed" && button("Réessayer", actions.resend)}
      {actions?.edit && button("Modifier", actions.edit)}
      {actions && button("Annuler", actions.cancel)}
    </p>
  );
}

/** « C'est plutôt pour Gabrielle · Lui demander » : un autre agent est mieux placé (Jev). L'agent d'ici répond quand même. */
function HintNote({ hint, onForward }: { hint: NonNullable<ChatMessage["hint"]>; onForward?: () => Promise<void> }) {
  const agent = useAgent(hint.agentId);
  const [busy, setBusy] = useState(false);
  if (!agent) return null;
  if (hint.used) return <p className="mr-2 text-[11px] text-faint">Demandé aussi à {agent.name}</p>;
  return (
    <p className="mr-2 flex items-center gap-1 text-[11px] text-faint">
      <span>C'est plutôt pour {agent.name}</span>
      {onForward && (
        <>
          <span aria-hidden="true">·</span>
          <button
            onClick={() => {
              setBusy(true);
              void onForward().finally(() => setBusy(false));
            }}
            disabled={busy}
            className="flex items-center gap-0.5 font-medium text-muted hover:text-text disabled:opacity-40"
          >
            Lui demander <ArrowUpRight size={11} />
          </button>
        </>
      )}
    </p>
  );
}

/** Les liens s'ouvrent dans le navigateur (le processus principal intercepte les nouvelles fenêtres). */
/** Une réponse qui contient des fiches, un tableau, une image, des titres ou les changements de l'agent Dev (un diff). */
const RICH = /```orion-(cards|list|form|ui|mail|draft|agenda|reminders|research|places|trip|order|person|files|images|show|changes)\b|^\s*\|.*\|\s*$|!\[[^\]]*\]\(https:|^#{1,3} /m;

/** Lien vers l'extérieur. Une adresse brute s'affiche comme le nom du site (« leboncoin.fr »). */
export function Link({ href, children }: { href?: string; children?: ReactNode }) {
  // Un lien vers un fichier de l'ordinateur de l'agent : la pastille pour le télécharger, jamais son chemin.
  if (href && /^(\/|~\/)/.test(href)) return isShareable(href) ? <FileChip path={href} /> : <span>{children}</span>;
  const bare = typeof children === "string" && href && (children === href || children === href.replace(/^https?:\/\//, ""));
  let label: ReactNode = children;
  if (bare) {
    try {
      label = new URL(href).hostname.replace(/^www\./, "");
    } catch {
      /* adresse illisible : on garde le texte */
    }
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" title={href}>
      {label}
      {href && /^https?:/i.test(href) && <ArrowUpRight size={13} className="md-link-arrow" aria-hidden />}
    </a>
  );
}

/** Image d'une réponse : arrondie, limitée en hauteur ; un clic l'ouvre en grand dans le navigateur. */
function Picture({ src, alt }: { src?: string; alt?: string }) {
  if (!src || !/^https:\/\//i.test(src)) return null;
  return (
    <img
      src={src}
      alt={alt ?? ""}
      loading="lazy"
      referrerPolicy="no-referrer"
      onClick={() => window.open(src, "_blank", "noopener")}
      onError={(e) => (e.currentTarget.style.display = "none")}
      className="md-img"
    />
  );
}

/** Tableau : dans un cadre arrondi qui défile en largeur si besoin, avec « Ouvrir en grand » et « Copier le tableau » (ticket 47). */
export function Table({ children }: { children?: ReactNode }) {
  return <MarkdownTable>{children}</MarkdownTable>;
}

/** @mention dans une réponse (posée par `remarkMentions`) : la pastille de l'agent ou du groupe. */
function Span({ node: _node, ...props }: ComponentProps<"span"> & { node?: unknown }) {
  const data = props as Record<string, unknown>;
  const target = useMention(data["data-mention"] as string | undefined);
  // Un chemin de fichier de l'ordinateur de l'agent (posé par `remarkFiles`) : une pastille pour le télécharger.
  if (typeof data["data-file"] === "string") return <FileChip path={data["data-file"]} />;
  return target ? <MentionChip target={target} /> : <span {...props} />;
}

/**
 * Ce qu'a fait une consigne « stop @Léa » : qui est en pause, et comment le faire revenir. Sous une réponse à un membre
 * en pause : le message lui est gardé pour son retour (shared/holds.ts).
 */
function HoldNote({ hold }: { hold: NonNullable<ChatMessage["hold"]> }) {
  const agents = useAgents();
  const names = hold.agentIds.map((id) => agents.find((a) => a.id === id)?.name).filter((n): n is string => Boolean(n));
  const note = holdNote(hold, names);
  if (!note) return null;
  return <p className="mr-2 max-w-[75%] text-right text-[11px] text-faint">{note}</p>;
}

/** « Arrêter Léa » : seul ce membre s'arrête et reste en pause, les autres continuent (ticket 16). */
function PauseButton({ name, onPause, className = "" }: { name: string; onPause: () => Promise<void>; className?: string }) {
  const [sending, setSending] = useState(false);
  return (
    <button
      disabled={sending}
      onClick={() => {
        setSending(true);
        void onPause().finally(() => setSending(false));
      }}
      title={`Mettre ${name} en pause : les autres continuent`}
      className={`touch-target flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50 ${className}`}
    >
      <CirclePause size={12} /> Arrêter {name}
    </button>
  );
}

/**
 * Sous ton message dans un groupe : qui le groupe a choisi pour te répondre (et pourquoi, au survol). Personne quand
 * ton message n'appelle pas de réponse. À plusieurs, avec un rédacteur (`lead`) : ils se concertent, puis il répond.
 */
function TriageNote({ triage }: { triage: NonNullable<ChatMessage["triage"]> }) {
  const agents = useAgents();
  if (triage.state === "choosing") return <p className="mr-2 animate-pulse text-[11px] text-faint">Le groupe choisit qui te répond…</p>;
  const name = (id: string) => agents.find((a) => a.id === id)?.name;
  const names = triage.agentIds.map(name).filter((n): n is string => Boolean(n));
  let note: string;
  if (triage.agentIds.length === 0) note = "Personne n'a besoin de répondre";
  else if (names.length === 0) return null;
  else if (names.length === 1) note = `${names[0]} répond`;
  else {
    const list = `${names.slice(0, -1).join(", ")} et ${names.at(-1)}`;
    const lead = triage.lead && name(triage.lead);
    note = lead ? `${list} se concertent, ${lead} te répond` : `${list} répondent`;
  }
  return (
    <p className="mr-2 max-w-[75%] truncate text-[11px] text-faint" title={triage.why}>
      {note}
    </p>
  );
}

/**
 * La concertation du groupe avant cette réponse, repliée sur une ligne centrée (comme les étapes) : pendant le
 * travail, qui parle ; ensuite, qui a contribué. Le clic déplie l'apport de chacun.
 */
function Deliberation({ items, lead, running, onPause }: { items: Contribution[]; lead?: string; running: boolean; onPause?: (agentId: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const agents = useAgents();
  const groups = useGroups();
  const apps = useMentionApps();
  const plugins = useMemo(() => [remarkGfm, remarkMentions(agents, groups, apps), remarkFiles], [agents, groups, apps]);
  const agentOf = (id: string) => agents.find((a) => a.id === id);
  const said = items.filter((c) => c.status === "done" && c.text);
  const current = running ? items.find((c) => c.status === "running") : undefined;
  if (!current && said.length === 0) return null;
  const names = said.map((c) => agentOf(c.agentId)?.name ?? "Un agent");
  const list = names.length <= 1 ? names[0] : `${names.slice(0, -1).join(", ")} et ${names.at(-1)}`;

  return (
    <div className="flex flex-col items-center text-[12px]">
      <div className="group/deliberation flex max-w-[90%] items-center gap-0.5">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex min-w-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-muted hover:bg-hover hover:text-text"
      >
        {current ? (
          <>
            <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />
            <span className="min-w-0 truncate">
              Concertation · {agentOf(current.agentId)?.name ?? "Un agent"} donne son avis{lead ? ` à ${lead}` : ""}
            </span>
          </>
        ) : (
          <>
            <Users size={12} className="shrink-0 text-faint" />
            <span className="shrink-0">Concertation</span>
            <span className="min-w-0 truncate text-faint">· avec {list}</span>
          </>
        )}
        <ChevronDown size={13} className={`shrink-0 text-faint transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {/* Au survol sur Mac ; toujours là sur iPhone et iPad. */}
      {current && onPause && (
        <PauseButton
          key={current.agentId}
          name={agentOf(current.agentId)?.name ?? "ce membre"}
          onPause={() => onPause(current.agentId)}
          className="opacity-0 group-hover/deliberation:opacity-100 focus-visible:opacity-100 ios:opacity-100"
        />
      )}
      </div>

      {open && (
        <ol className="fade-in mt-1.5 w-full max-w-xl space-y-3 rounded-2xl border border-border bg-surface px-4 py-3" aria-label="Concertation du groupe">
          {items.map((c, i) => {
            const agent = agentOf(c.agentId);
            return (
              <li key={`${c.agentId}-${i}`} className="flex gap-2.5">
                <AgentAvatar agent={agent} size={22} />
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] font-medium text-muted">{agent?.name ?? "Agent supprimé"}</p>
                  {c.status === "passed" ? (
                    <p className="text-[13px] text-faint">Rien à ajouter</p>
                  ) : c.status === "error" ? (
                    <p className="text-[13px] text-faint">N'a pas pu donner son avis</p>
                  ) : c.text ? (
                    <div className={`md selectable text-[13px] ${c.status === "running" ? "caret" : ""}`}>
                      <Markdown remarkPlugins={plugins} components={{ pre: CodeBlock, a: Link, img: Picture, table: Table, span: Span }}>
                        {c.text}
                      </Markdown>
                    </div>
                  ) : (
                    <p className="animate-pulse text-[13px] text-faint">Réfléchit…</p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** La même chose dans ta bulle orange : la pastille en noir translucide. */
function UserSpan({ node: _node, ...props }: ComponentProps<"span"> & { node?: unknown }) {
  const target = useMention((props as Record<string, unknown>)["data-mention"] as string | undefined);
  return target ? <MentionChip target={target} onUser /> : <span {...props} />;
}

/** Nom ou mascotte de l'agent qui parle : sa fiche au survol (un agent supprimé n'en a plus). */
function WithCard({ agent, className, children }: { agent: Agent | undefined; className?: string; children: ReactNode }) {
  return agent ? (
    <AgentHoverCard agent={agent} className={className}>
      {children}
    </AgentHoverCard>
  ) : (
    <>{children}</>
  );
}

/** Demande de feu vert, en carte à choix (A, B, C). */
function ApprovalCard({ approval, who, onAnswer, onAlways }: { approval: Approval; who?: string; onAnswer: (choice: ApprovalChoice) => void; onAlways?: () => Promise<void> }) {
  // Les niveaux de confiance (ticket 7) : « Toujours autoriser exactement cette commande », avant « Non ».
  const [always, setAlways] = useState<"idle" | "busy" | string>("idle");
  const sending = approval.state === "sending" || always === "busy";
  const exact = onAlways && (!approval.choices || approval.choices.includes("once"));
  // Seulement les réponses que Hermes accepte pour cette demande (« pour toute la conversation » n'y est pas toujours).
  const options = (
    [
      { choice: "once", label: "Vas-y" },
      { choice: "session", label: "Vas-y pour toute la conversation" },
      ...(exact ? [{ choice: "exact" as const, label: `Toujours autoriser exactement cette commande pour ${who ?? "cet agent"}` }] : []),
      { choice: "deny", label: "Non" },
    ] satisfies { choice: ApprovalChoice | "exact"; label: string }[]
  )
    .filter((o) => o.choice === "exact" || !approval.choices || approval.choices.includes(o.choice))
    .map((o, i) => ({ ...o, key: LETTERS[i] }));
  const pick = async (choice: ApprovalChoice | "exact") => {
    if (choice !== "exact") return onAnswer(choice);
    setAlways("busy");
    try {
      await onAlways!();
      setAlways("idle");
      onAnswer("once");
    } catch (e) {
      setAlways(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <div className="max-w-[85%] rounded-[22px] border border-border bg-surface p-4 shadow-soft phone:max-w-full">
      <p className="text-[15px] font-semibold">J'ai besoin de ton feu vert</p>
      <p className="mt-0.5 text-[13px] text-muted">{who ?? "L'agent"} veut faire une action sur son ordinateur qui demande ton accord.</p>
      {/* Le détail est technique (une commande) : replié, il ne s'ouvre que si tu le demandes. */}
      <details className="mt-2 text-[12px] text-muted">
        <summary className="cursor-pointer select-none hover:text-text">Voir le détail</summary>
        <pre className="selectable mt-1.5 max-h-40 overflow-auto rounded-xl bg-field p-2.5 font-mono text-xs whitespace-pre-wrap text-text">{approval.detail}</pre>
      </details>
      {approval.state === "failed" && <p className="mt-2 text-[13px] text-danger">{friendlyError(approval.error, "Ta réponse n'est pas passée. Réessaie.")}</p>}
      <div className="mt-2 space-y-0.5">
        {options.map((o) => (
          <button
            key={o.key}
            disabled={sending}
            onClick={() => void pick(o.choice)}
            className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left text-[14px] hover:bg-hover disabled:opacity-50 ${o.choice === "deny" ? "text-danger" : ""}`}
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border text-[11px] font-medium text-muted">{o.key}</span>
            {o.label}
          </button>
        ))}
      </div>
      {always !== "idle" && always !== "busy" && <p className="mt-2 text-[13px] text-danger">{friendlyError(always, "Cette autorisation n'a pas pu être gardée. Réessaie.")}</p>}
    </div>
  );
}

const LETTERS = ["A", "B", "C", "D", "E"];

/**
 * Question de l'agent pendant sa tâche (outil clarify) : un clic sur un choix répond tout de suite. Plusieurs choix
 * possibles : on coche, puis Envoyer. Une autre réponse s'écrit dans le champ, comme une question sans choix.
 */
function QuestionCard({ question, who, onRespond }: { question: Question; who?: string; onRespond: (answer: QuestionAnswer) => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [other, setOther] = useState("");
  const sending = question.state === "sending";
  const open = question.choices.length === 0;
  const toggle = (choice: string) => setPicked((p) => (p.includes(choice) ? p.filter((c) => c !== choice) : [...p, choice]));
  const sendOther = () => other.trim() && onRespond(other.trim());

  return (
    <div className="max-w-[85%] rounded-[22px] border border-border bg-surface p-4 shadow-soft phone:max-w-full">
      <p className="text-[13px] text-muted">{who ?? "L'agent"} te pose une question</p>
      <p className="selectable mt-0.5 text-[15px] font-semibold whitespace-pre-wrap">{question.question}</p>
      {question.state === "failed" && <p className="mt-2 text-[13px] text-danger">{friendlyError(question.error, "Ta réponse n'est pas passée. Réessaie.")}</p>}

      {!open && (
        <div className="mt-2 space-y-0.5">
          {question.choices.map((choice, i) => {
            const checked = picked.includes(choice);
            return (
              <button
                key={choice}
                disabled={sending}
                role={question.multiple ? "checkbox" : undefined}
                aria-checked={question.multiple ? checked : undefined}
                onClick={() => (question.multiple ? toggle(choice) : onRespond(choice))}
                className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left text-[14px] hover:bg-hover disabled:opacity-50"
              >
                <span
                  className={`flex size-6 shrink-0 items-center justify-center rounded-md border text-[11px] font-medium ${checked ? "border-accent bg-accent text-white" : "border-border text-muted"}`}
                >
                  {checked ? <Check size={13} strokeWidth={3} /> : LETTERS[i]}
                </span>
                <span className="min-w-0 flex-1">{choiceLabel(choice)}</span>
                {isRecommended(choice) && <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">Conseillé</span>}
              </button>
            );
          })}
        </div>
      )}
      {question.multiple && (
        <button
          disabled={sending || picked.length === 0}
          onClick={() => onRespond(question.choices.filter((c) => picked.includes(c)))}
          className="send-button mt-2 rounded-xl px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-40"
        >
          Envoyer{picked.length > 1 ? ` (${picked.length})` : ""}
        </button>
      )}

      {/* Une réponse libre : la seule possible sans choix, sinon « autre chose ». */}
      <form
        className="mt-2 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          sendOther();
        }}
      >
        <input
          value={other}
          disabled={sending}
          onChange={(e) => setOther(e.target.value)}
          placeholder={open ? "Ta réponse" : "Autre réponse…"}
          className="selectable min-w-0 flex-1 rounded-xl border border-transparent bg-field px-3 py-2 text-[14px] outline-none placeholder:text-faint focus:border-accent focus:bg-surface"
        />
        {(open || other.trim()) && (
          <button type="submit" disabled={sending || !other.trim()} className="send-button shrink-0 rounded-xl px-3.5 py-2 text-[13px] font-medium disabled:opacity-40">
            {sending ? <Loader2 size={14} className="animate-spin" /> : "Répondre"}
          </button>
        )}
      </form>
    </div>
  );
}

/** « Réessayer », à côté de l'erreur ou de « Arrêté » : la même demande repart, dans la même bulle. */
function RetryButton({ onRetry, label = "Réessayer" }: { onRetry: () => Promise<void>; label?: string }) {
  const [sending, setSending] = useState(false);
  return (
    <button
      disabled={sending}
      onClick={() => {
        setSending(true);
        void onRetry().finally(() => setSending(false));
      }}
      className="touch-target flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50 ios:-my-2"
    >
      {sending ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />} {label}
    </button>
  );
}

/** Moteurs saturés (ticket 21) : « Annuler », le message ne repartira plus tout seul (« Réessayer » reste). */
function CancelBusyButton({ onCancel }: { onCancel: () => Promise<void> }) {
  const [sending, setSending] = useState(false);
  return (
    <button
      disabled={sending}
      onClick={() => {
        setSending(true);
        void onCancel().finally(() => setSending(false));
      }}
      className="touch-target rounded-full px-2 py-0.5 text-[12px] font-medium text-muted hover:bg-hover hover:text-text disabled:opacity-50 ios:-my-2"
    >
      Annuler
    </button>
  );
}

/**
 * « C'est fait ». Tant que des sous-tâches tournent encore, le travail n'est pas fini : la réponse est envoyée, la
 * suite viendra.
 */
function Done({ message }: { message: ChatMessage }) {
  const waiting = message.delegations?.some((d) => d.state === "running" || d.state === "stopping");
  return (
    <p className="flex items-center gap-1.5 text-[12px] text-faint">
      {waiting ? (
        <>
          <span className="flex size-4 items-center justify-center">
            <span className="size-1.5 animate-pulse rounded-full bg-accent" />
          </span>
          <span className="font-medium text-muted">Réponse envoyée, sous-tâches en cours</span>
        </>
      ) : (
        <>
          <span className="flex size-4 items-center justify-center rounded-full bg-warm-soft text-warm">
            <Check size={10} strokeWidth={3} />
          </span>
          <span className="font-medium text-muted">C'est fait</span>
        </>
      )}
      {message.durationMs && !waiting ? <span>· {duration(message.durationMs)}</span> : null}
    </p>
  );
}
