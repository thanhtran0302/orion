import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ConversationIdContext } from "../lib/views";
import { PinnedBand } from "./views/Pinned";
import { AlarmClock, AudioLines, ChevronDown, CirclePause, CloudOff, CornerUpLeft, FileText, GitBranch, ImagePlus, MessageCirclePlus, MessageCircleQuestion, Monitor, Pencil, Smartphone, Trash2, Users, X, type LucideIcon } from "lucide-react";
import { Library, Mail } from "lucide-react";
import { ofName } from "@shared/lessons";
import { openAgentMail, useMailAddress } from "../lib/agentMail";
import type { Agent, ApprovalChoice, AsideInput, ChatMessage, Conversation, ConversationSummary, QuestionAnswer, ReplyTo, SyncStatus, VoiceNote } from "@shared/types";
import { retryable } from "@shared/retry";
import { bringBack, MAX_THREADS } from "@shared/threads";
import { dayTime, relativeTime } from "../lib/format";
import { groupMembers, useAgent, useAgents, useGroups, type Group } from "../lib/agents";
import { follow, stopListening, useReading, type Reading } from "../lib/speech";
import { stripSpeakerName } from "@shared/text";
import type { MentionApp } from "../lib/connect";
import { useConnections, useMentionApps } from "../lib/connections";
import { mentionId, type Mentionable } from "../lib/mentions";
import { useLongPress } from "../lib/gestures";
import { isIOS, usePhoneLayout } from "../lib/platform";
import { AgentAvatar, GroupAvatar, TopicAvatar } from "./AgentAvatar";
import { BackButton } from "./BackButton";
import { Composer } from "./Composer";
import { MentionContext } from "./Mention";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "./Menu";
import { MessageItem, type OutboxActions } from "./MessageItem";
import { AsideContext, MessageMenu, MessageSheet, QuoteContext, ReplyContext, SelectionToolbar, ThreadContext, useSwipeToReply, type Quoted } from "./Reply";
import { AsidePanel, type AsideRequest } from "./AsidePanel";
import { ReactContext } from "./Reactions";
import { autoReaction } from "@shared/reactions";
import { useRoutines } from "../lib/routines";
import { MemoryImportCard } from "./MemoryImport";
import { ShieldCheck } from "lucide-react";
import { TrustDialog, TrustPill } from "./TrustPicker";
import { useTrust } from "../lib/trust";
import { useHolds } from "../lib/holds";
import { offersSetup } from "@shared/setup";
import { SetupOffer } from "./SetupOffer";
import { WaitPill } from "./WaitPill";

type Props = {
  conversation: Conversation | null;
  /** Toutes les conversations (pour l'historique d'un agent). */
  conversations: ConversationSummary[];
  configured: boolean;
  /**
   * `queue` (⌘ + Entrée) : si un agent travaille, le message attend la fin de sa réponse. `replyTo` : le message auquel
   * tu réponds. `voice` : un message vocal (iOS), dont le texte est la transcription. Faux : l'envoi n'a pas abouti.
   */
  onSend: (text: string, files: File[], queue?: boolean, replyTo?: ReplyTo, voice?: VoiceNote) => Promise<boolean>;
  onStop: () => void;
  /** « Réessayer » sur la dernière réponse, en échec ou interrompue. */
  onRetry: (messageId: string) => Promise<void>;
  /** Dans un groupe : « Arrêter Léa » (`held`) ou « Reprendre » (ticket 16). */
  onHold?: (agentId: string, held: boolean) => Promise<void>;
  /** Arrêter les sous-tâches d'une réponse (l'agent s'en charge). */
  onStopTasks: (messageId: string, delegationId: string) => Promise<void>;
  onAnswer: (messageId: string, approvalId: string, choice: ApprovalChoice) => void;
  /** Réponse à une question de l'agent (carte de question). */
  onRespond: (messageId: string, questionId: string, answer: QuestionAnswer) => void;
  onOpen: (id: string) => void;
  onNewAgentConversation: (agent: Agent) => void;
  /** La galerie des équipes prêtes (la suggestion « Monter mon équipe »). */
  onOpenTeams?: () => void;
  onEditAgent: (agent: Agent) => void;
  onEditGroup: (group: Conversation) => void;
  /** « Bibliothèque de Léa », « Bibliothèque du groupe » : la fiche, sur cet onglet (ticket 48). */
  onOpenLibrary?: (target: { agent: Agent } | { group: Conversation }) => void;
  onRemove: (id: string) => void;
  /** « Continuer dans un fil » (ticket #24) : un fil qui part de ce message (par défaut, du dernier), qui s'ouvre. */
  onThread?: (conversationId: string, messageId?: string) => void;
  /** Sur iPhone : revenir à la liste (bouton en haut à gauche). */
  onBack?: () => void;
  /** Le bouton « Écran » en haut à droite, si le serveur montre l'écran des agents (Mac). */
  screen?: { open: boolean; onToggle: () => void };
  /** « Parler à Orion » : le micro s'ouvre de lui-même dans le champ (voir Composer). */
  listen?: { id: string; autoSend: boolean };
};

/** Des corvées du quotidien, et de quoi monter son équipe d'agents. */
/** `teams` : la suggestion ouvre la galerie des équipes prêtes au lieu d'envoyer sa demande (quand l'app la propose). */
const SUGGESTIONS: { icon: LucideIcon; title: string; hint: string; prompt: string; teams?: true }[] = [
  {
    icon: FileText,
    title: "Refaire ma carte d'identité",
    hint: "Les pièces à fournir et la pré-demande en ligne",
    prompt:
      "Je dois refaire ma carte d'identité à Paris. Trouve la liste des pièces à fournir, le lien de la pré-demande en ligne et comment prendre rendez-vous.",
  },
  {
    icon: Smartphone,
    title: "Un forfait mobile moins cher",
    hint: "Les meilleures offres à moins de 15 € par mois",
    prompt: "Compare les forfaits mobiles à moins de 15 € par mois en France (data, engagement, réseau) et recommande-m'en deux.",
  },
  {
    icon: Users,
    title: "Monter mon équipe",
    hint: "Une équipe prête : des agents, un groupe et des routines",
    teams: true,
    prompt:
      "Crée-moi deux agents : un pour mes démarches administratives et un pour mon budget. Puis propose un groupe avec eux deux et toi.",
  },
];

/** Un séparateur de date quand la conversation reprend après une pause. */
const PAUSE_MS = 60 * 60 * 1000;
/** La ligne « pris le relais avec un autre moteur » ne revient pas avant une heure. */
const RELAY_NOTE_MS = 60 * 60 * 1000;

export function ChatView(props: Props) {
  const { conversation, conversations, configured, onSend, onStop, onAnswer, onRespond } = props;
  const agents = useAgents();
  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const [dragging, setDragging] = useState(false);
  const [dropped, setDropped] = useState<File[]>();
  const messages = conversation?.messages ?? [];
  const running = messages.some((m) => m.status === "running");
  const last = messages.at(-1);
  const isGroup = conversation?.kind === "group";
  const members = (conversation?.agentIds ?? []).map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => Boolean(a));
  const isFree = Boolean(conversation && !isGroup && conversation.agentIds.length === 0);
  const agent = isGroup || isFree ? undefined : (members[0] ?? (conversation ? undefined : agents.find((a) => a.master)));
  const deleted = Boolean(conversation && !isGroup && !isFree && members.length === 0);

  // Une conversation s'ouvre tout en bas, même si on avait remonté la précédente (la vue n'est pas recréée : sans ça,
  // elle garderait la position de la précédente). Avant l'effet suivant, et avant de peindre.
  useLayoutEffect(() => {
    stickToBottom.current = true;
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [conversation?.id]);

  // On suit la réponse tant que l'utilisateur n'a pas remonté le fil.
  useEffect(() => {
    const el = scroller.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, last?.text, last?.tools?.length, last?.approvals?.length, last?.questions?.length]);

  const visible = messages.filter((m) => m.status !== "passed");

  // Le fil grandit sans que le texte change : une carte d'accès qui attend ta réponse, « Part dans 10 s… Annuler »,
  // une image qui finit de charger, l'erreur et « Réessayer ». Collé en bas, on reste en bas ; en lisant plus haut, rien
  // ne bouge (`stickToBottom`, mis à jour à chaque défilement). La vue elle-même aussi : sur iOS, le clavier qui
  // s'ouvre la réduit ; sur Mac, le champ qui s'agrandit.
  const content = useRef<HTMLDivElement>(null);
  const hasMessages = visible.length > 0;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [hasMessages]);
  // La dernière réponse, si elle n'a pas abouti : un bouton la relance.
  const retry = configured && !deleted ? retryable(messages) : undefined;
  // Les pauses du groupe (« stop @Léa », ticket 16) : le bandeau, et « Arrêter Léa » sur ce qui est en cours.
  const holds = useHolds(isGroup ? conversation?.id : null);
  const paused = holds.paused.filter((id) => members.some((m) => m.id === id));
  const onHold = isGroup && holds.available && configured ? props.onHold : undefined;
  const pauseMember = onHold && ((agentId: string) => onHold(agentId, true));
  /** « Pris le relais avec un autre moteur » : au plus une fois par heure dans la conversation. */
  const relayNotes = useMemo(() => {
    const ids = new Set<string>();
    let last = -Infinity;
    for (const m of messages) {
      if (!m.relayed || m.status !== "done" || m.createdAt - last < RELAY_NOTE_MS) continue;
      ids.add(m.id);
      last = m.createdAt;
    }
    return ids;
  }, [messages]);
  // Dans un groupe : lui-même (tous ses membres), chaque membre, puis les autres groupes, dont les membres viennent en
  // invités. Ailleurs : les autres agents, puis les groupes. Partout, à la fin : les applications connectées
  // (« @Replicate »), relues à chaque conversation ouverte.
  const groups = useGroups().filter((g) => groupMembers(g, agents).length > 0);
  const connections = useConnections();
  useEffect(() => connections?.load(), [conversation?.id]);
  const apps = useMentionApps();
  const asGroup = (g: Group): Mentionable => ({ kind: "group", group: g });
  const asAgent = (a: Agent): Mentionable => ({ kind: "agent", agent: a });
  const asApp = (app: MentionApp): Mentionable => ({ kind: "app", app });
  const mentionables: Mentionable[] = [
    ...(isGroup && conversation
      ? [asGroup(conversation), ...members.map(asAgent), ...groups.filter((g) => g.id !== conversation.id).map(asGroup)]
      : [...agents.filter((a) => a.id !== agent?.id).map(asAgent), ...groups.map(asGroup)]),
    ...apps.map(asApp),
  ];
  // Clic sur la @mention d'un agent, d'un groupe ou d'une application dans un message : le champ de saisie l'ajoute à ta réponse.
  const [mention, setMention] = useState<{ target: Mentionable; at: number }>();
  const mentionableIds = mentionables.map(mentionId).join();
  const mentions = useMemo(
    () => ({
      can: (t: Mentionable) => configured && !deleted && mentionableIds.split(",").includes(mentionId(t)),
      mention: (t: Mentionable) => setMention({ target: t, at: Date.now() }),
    }),
    [configured, deleted, mentionableIds],
  );
  // « Répondre » sur un message d'agent : le champ de saisie le montre, la réponse l'emporte.
  const [reply, setReply] = useState<ReplyTo | null>(null);
  const canReply = configured && !deleted;
  useEffect(() => setReply(null), [conversation?.id]);
  // Réagir sans rien écrire (Reactions.tsx) : rien ne part à l'agent sur le moment, il l'apprend au message suivant.
  const reactIn = conversation?.id;
  const reactTo = useMemo(
    () => (reactIn && canReply ? (messageId: string, emoji: string | null) => void window.orion.chat.react(reactIn, messageId, emoji).catch(() => {}) : null),
    [reactIn, canReply],
  );
  // Une réponse se lit dans sa conversation : la quitter arrête la lecture.
  useEffect(() => () => stopListening(), [conversation?.id]);
  const reading = useReading();
  const readingHere = reading && messages.some((m) => m.id === reading.messageId) ? reading : null;
  // « Lire ses réponses à voix haute » (ticket 23) : les réponses commencées après l'ouverture de la conversation, des
  // agents qui ont la case cochée, se lisent pendant qu'elles s'écrivent. Après une lecture, la suivante prend son tour.
  const opened = useRef<{ id?: string; ids: Set<string> }>({ ids: new Set() });
  if (opened.current.id !== conversation?.id) opened.current = { id: conversation?.id, ids: new Set(messages.map((m) => m.id)) };
  useEffect(() => {
    for (const m of messages) {
      if (m.role !== "assistant" || opened.current.ids.has(m.id)) continue;
      const speaker = agents.find((a) => a.id === m.agentId);
      if (!speaker?.voice?.speakReplies) continue;
      const text = isGroup ? stripSpeakerName(m.text, speaker.name) : m.text;
      // Dans un groupe, « PASS » (rien à ajouter) : la réponse passe « done » juste avant d'être masquée.
      if (isGroup && /^\W*(p|pa|pas|pass)\W*$/i.test(text)) continue;
      follow(m, text, speaker.voice);
    }
  }, [messages, agents, isGroup, reading]);
  // « Citer » sur un passage sélectionné : il va dans le champ, en citation. Dans un groupe, avec le nom de son auteur.
  const [quote, setQuote] = useState<{ text: string; author?: string; at: number }>();
  const quoteIn = useMemo(
    () =>
      canReply
        ? ({ text, agentId }: Quoted) => setQuote({ text, author: isGroup ? (agents.find((a) => a.id === agentId)?.name ?? "Orion") : undefined, at: Date.now() })
        : null,
    [canReply, isGroup, agents],
  );
  // Écran tactile : glisser une réponse d'agent vers la droite pour y répondre.
  useSwipeToReply(scroller, visible, canReply ? setReply : null);

  // La question à côté : un panneau à droite (une feuille sur iPhone). Un passage sélectionné l'ouvre avec sa demande.
  // Le panneau appartient à la conversation où il s'est ouvert : il ne la suit pas dans une autre.
  const [asideFor, setAsideFor] = useState<string | null>(null);
  const [asideRequest, setAsideRequest] = useState<AsideRequest>();
  // « Mettre dans mon message » : la réponse va dans le champ de saisie.
  const [insert, setInsert] = useState<{ text: string; at: number }>();
  const conversationId = conversation?.id;
  const asideOpen = Boolean(conversationId) && asideFor === conversationId;
  const closeAside = useCallback(() => {
    setAsideFor(null);
    setAsideRequest(undefined);
  }, []);
  useEffect(closeAside, [conversationId, closeAside]);
  const aside = useMemo(
    () =>
      conversationId && canReply
        ? {
            open: () => setAsideFor(conversationId),
            ask: (input: AsideInput) => {
              setAsideFor(conversationId);
              setAsideRequest({ input, at: Date.now() });
            },
          }
        : null,
    [conversationId, canReply],
  );
  // ⌘J : ouvrir ou fermer la question à côté.
  useEffect(() => {
    if (!aside) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.key !== "j") return;
      e.preventDefault();
      if (asideOpen) closeAside();
      else aside.open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aside, asideOpen, closeAside]);

  // Les fils (ticket #24) : celui-ci part-il d'une autre conversation (encore là), et ceux qui partent d'elle.
  const parent = conversation?.parent ? conversations.find((c) => c.id === conversation.parent?.conversationId) : undefined;
  const threads = conversation ? conversations.filter((c) => c.threadOf === conversation.id).sort((a, b) => a.createdAt - b.createdAt) : [];
  const onThread = props.onThread;
  const mission = Boolean(conversation?.mission);
  const fork = useMemo(
    () => (onThread && conversationId && canReply && !isGroup && !parent && !mission ? (messageId?: string) => onThread(conversationId, messageId) : null),
    [onThread, conversationId, canReply, isGroup, parent, mission],
  );
  const canFork = Boolean(fork && visible.some((m) => m.text.trim() && !m.outbox));
  // « Rapporter dans la conversation » : la conversation d'origine s'ouvre, le texte arrive dans son champ.
  const carried = useRef<{ conversationId: string; text: string } | null>(null);
  useEffect(() => {
    const pending = carried.current;
    if (!pending || pending.conversationId !== conversationId) return;
    carried.current = null;
    setInsert({ text: pending.text, at: Date.now() });
  }, [conversationId]);
  const brought = conversation && parent ? bringBack(conversation) : null;
  const threadActions =
    parent && conversation
      ? {
          parentTitle: parent.title,
          back: () => props.onOpen(parent.id),
          bring: brought
            ? () => {
                carried.current = { conversationId: parent.id, text: brought };
                props.onOpen(parent.id);
              }
            : undefined,
          close: () => {
            if (!confirm(`Fermer « ${conversation.title} » ? Le fil est supprimé, sur tes autres appareils aussi.`)) return;
            props.onOpen(parent.id);
            props.onRemove(conversation.id);
          },
        }
      : undefined;
  // Pendant une longue réponse : de quoi lui demander autre chose à côté, sans attendre.
  const working = messages.findLast((m) => m.status === "running" && m.role === "assistant");
  const busyFor = useElapsed(working?.createdAt);
  const offerThread = canFork && Boolean(working) && busyFor > WORKING_HINT_MS && threads.length < MAX_THREADS;

  // iPhone : un appui long sur la bulle d'une réponse d'agent ouvre ses actions. « Sélectionner le texte » la rend
  // sélectionnable (`selecting`), et le doigt y sélectionne alors comme partout dans iOS.
  const phone = usePhoneLayout();
  const [held, setHeld] = useState<ChatMessage | null>(null);
  const [selecting, setSelecting] = useState<string | null>(null);
  // Autre conversation : la feuille d'actions de l'ancienne se ferme (« Répondre » ou une réaction viseraient sinon un
  // message de l'ancienne dans la nouvelle).
  useEffect(() => {
    setSelecting(null);
    setHeld(null);
  }, [conversation?.id]);
  useEffect(() => {
    const text = selecting && document.querySelector(`#message-${CSS.escape(selecting)} [data-bubble] .md`);
    if (text) window.getSelection()?.selectAllChildren(text);
  }, [selecting]);
  const heldAt = (target: Element | null) => {
    const row = target?.closest<HTMLElement>("[data-message-id]");
    const message = row && target?.closest("[data-bubble]") && visible.find((m) => m.id === row.dataset.messageId);
    // Une réponse du groupe en cours, même sans texte encore : « Arrêter Léa ».
    const pausable = message && pauseMember && message.status === "running" && message.onServer;
    return message && message.role === "assistant" && (message.text.trim() || pausable) && message.id !== selecting ? message : undefined;
  };
  useLongPress(
    scroller,
    phone
      ? (target) => {
          const message = heldAt(target);
          if (message) setHeld(message);
        }
      : null,
    (target) => Boolean(heldAt(target)),
  );
  // Mac : le clic droit sur un message ouvre ses actions (ticket 47). Un passage sélectionné garde sa barre de sélection.
  const [menuFor, setMenuFor] = useState<{ message: ChatMessage; x: number; y: number } | null>(null);
  useEffect(() => setMenuFor(null), [conversation?.id]);
  const closeMenu = useCallback(() => setMenuFor(null), []);
  const openMenu = (e: React.MouseEvent) => {
    if (phone || window.getSelection()?.toString().trim()) return;
    const row = (e.target as Element).closest<HTMLElement>("[data-message-id]");
    const message = row && visible.find((m) => m.id === row.dataset.messageId);
    if (!message || !message.text.trim() || message.status === "running" || (e.target as Element).closest("input, textarea, [contenteditable]")) return;
    e.preventDefault();
    setMenuFor({ message, x: e.clientX, y: e.clientY });
  };

  // Un message qui attend le réseau : Annuler le retire ; Modifier le retire et remet son texte dans le champ (sans
  // pièces jointes : le champ ne les reprend pas).
  const outboxActions = (conversationId: string, m: ChatMessage): OutboxActions => ({
    cancel: () => window.orion.chat.cancelSend(conversationId, m.id),
    resend: () => window.orion.chat.resend(conversationId),
    ...(m.attachments?.length
      ? {}
      : {
          edit: async () => {
            await window.orion.chat.cancelSend(conversationId, m.id);
            setInsert({ text: m.text, at: Date.now() });
          },
        }),
  });

  return (
    <ConversationIdContext.Provider value={conversation?.id ?? null}>
    <AsideContext.Provider value={aside}>
    <ThreadContext.Provider value={canFork ? fork : null}>
    <ReactContext.Provider value={reactTo}>
      <main
        className="relative flex min-w-0 flex-1 flex-col bg-bg"
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files") || !configured) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files.length > 0) setDropped([...e.dataTransfer.files]);
        }}
      >
        {props.onBack ? (
          <header className="safe-top flex h-[52px] shrink-0 items-center gap-1 px-2">
            <BackButton onClick={props.onBack} />
            <div className="flex min-w-0 flex-1 justify-center">
              {conversation && <TitlePill {...props} conversation={conversation} agent={agent} members={members} isFree={isFree} onAside={aside?.open} onFork={canFork && fork ? () => fork() : undefined} thread={threadActions} threads={threads.length} />}
            </div>
            {props.screen ? (
              <button onClick={props.screen.onToggle} className="touch-target flex w-10 shrink-0 justify-center rounded-full text-accent" aria-label="L'écran de tes agents">
                <Monitor size={21} />
              </button>
            ) : (
              <span className="w-10 shrink-0" />
            )}
          </header>
        ) : (
          <header className="drag safe-top relative flex h-[64px] shrink-0 items-center justify-center px-6">
            {conversation && <TitlePill {...props} conversation={conversation} agent={agent} members={members} isFree={isFree} onAside={aside?.open} onFork={canFork && fork ? () => fork() : undefined} thread={threadActions} threads={threads.length} />}
            <div className="no-drag absolute right-4 flex items-center gap-1">
              {/* Les niveaux de confiance (ticket 7) : ce que ses agents peuvent faire seuls, ici. */}
              {conversation && !deleted && <TrustPill conversation={conversation} working={running} />}
              {aside && (
                <button
                  onClick={() => (asideOpen ? closeAside() : aside.open())}
                  aria-pressed={asideOpen}
                  aria-label="Question à côté"
                  title="Question à côté (⌘J)"
                  className={`rounded-full p-2 hover:bg-hover hover:text-text ${asideOpen ? "bg-selected text-text" : "text-muted"}`}
                >
                  <MessageCircleQuestion size={16} />
                </button>
              )}
              {props.screen && (
                <button
                  onClick={props.screen.onToggle}
                  aria-pressed={props.screen.open}
                  title="L'écran de tes agents"
                  className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium hover:bg-hover hover:text-text ${props.screen.open ? "bg-selected text-text" : "text-muted"}`}
                >
                  <Monitor size={15} /> Écran
                </button>
              )}
            </div>
          </header>
        )}
        <ConnectionBand />
        {readingHere && <ReadingBand reading={readingHere} />}
        <PinnedBand conversationId={conversation?.id ?? null} />
        {threadActions && <ThreadBand title={threadActions.parentTitle} onBack={threadActions.back} />}
        {threads.length > 0 && <ThreadsBand threads={threads} onOpen={props.onOpen} />}
        {paused.length > 0 && <HoldsBand paused={paused} members={members} onResume={onHold && ((agentId) => onHold(agentId, false))} />}

        <div
          ref={scroller}
          onContextMenu={openMenu}
          onScroll={(e) => {
            const el = e.currentTarget;
            stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
          className="sky min-h-0 flex-1 overflow-y-auto"
        >
          {visible.length === 0 && threadActions && conversation ? (
            <Welcome
              art={agent ? <AgentAvatar agent={agent} size={84} /> : <TopicAvatar size={72} />}
              title={conversation.title}
              text={`Ce fil part de « ${threadActions.parentTitle} ». ${agent?.name ?? "L'assistant"} sait ce qui s'y est dit jusque-là : demande-lui autre chose, il te répond ici sans attendre.`}
            />
          ) : visible.length === 0 ? (
            isGroup && conversation ? (
              <Welcome
                art={<GroupAvatar agents={members} size={84} />}
                title={conversation.title}
                text={
                  conversation.mode === "mentions"
                    ? "Écris au groupe et @mentionne le membre qui doit répondre, ou le groupe pour avoir l'avis de tous. Sans mention, c'est Orion qui répond."
                    : "Écris au groupe : seuls les membres concernés par ta question participent. À plusieurs, ils se concertent, puis l'un d'eux te répond pour tous. @mentionne un membre pour lui parler directement, ou le groupe pour avoir l'avis de tous."
                }
              />
            ) : isFree ? (
              <Welcome art={<TopicAvatar size={72} />} title="Nouvelle conversation" text="Pose ta question. Tape @ pour faire intervenir un de tes agents, ou tout un groupe." />
            ) : agent && !agent.master ? (
              conversation && offersSetup(conversation, agent) ? (
                <SetupOffer key={agent.id} agent={agent} conversationId={conversation.id} />
              ) : (
                <Welcome art={<AgentAvatar agent={agent} size={84} />} title={agent.name} text={agent.role || "Dis-moi ce que tu attends de moi."} />
              )
            ) : (
              <MasterWelcome master={agent} configured={configured} onSend={(text) => onSend(text, [])} onOpenTeams={props.onOpenTeams} />
            )
          ) : (
            <MentionContext.Provider value={mentions}>
              <ReplyContext.Provider value={canReply ? setReply : null}>
                <QuoteContext.Provider value={quoteIn}>
                  <div ref={content} className="mx-auto max-w-[820px] px-6 pt-1 pb-6 phone:px-4">
                    {visible.map((m, i) => {
                      const prev = visible[i - 1];
                      const pause = !prev || m.createdAt - prev.createdAt > PAUSE_MS || new Date(m.createdAt).toDateString() !== new Date(prev.createdAt).toDateString();
                      const sameSpeaker = !pause && prev && prev.role === m.role && prev.agentId === m.agentId;
                      return (
                        <div key={m.id} id={`message-${m.id}`} data-message-id={m.id} data-agent-id={m.agentId} data-role={m.role} className={sameSpeaker ? "mt-1.5" : "mt-5"}>
                          {pause && <p className="section-label mb-4 text-center">{dayTime(m.createdAt)}</p>}
                          <MessageItem
                            message={m}
                            selecting={m.id === selecting}
                            showName={m.role === "assistant" && speaksAsGuest(m, conversation, isGroup)}
                            showAvatar={!sameSpeaker}
                            onAnswer={(approvalId, choice) => onAnswer(m.id, approvalId, choice)}
                            onRespond={(questionId, answer) => onRespond(m.id, questionId, answer)}
                            onStopTasks={(delegationId) => props.onStopTasks(m.id, delegationId)}
                            onRetry={m.id === retry?.id ? () => props.onRetry(m.id) : undefined}
                            onCancelBusy={m.busy && conversation ? () => window.orion.chat.cancelBusy(conversation.id, m.id) : undefined}
                            onForward={m.hint && !m.hint.used && conversation ? () => window.orion.chat.forward(conversation.id, m.id) : undefined}
                            outbox={m.outbox && conversation ? outboxActions(conversation.id, m) : undefined}
                            // L'agent a réagi au lieu de répondre, et rien ne l'a suivi : « Lui faire répondre ».
                            onAnswerAnyway={
                              conversation && !isGroup && canReply && autoReaction(m) && !visible.slice(i + 1).some((n) => n.role === "assistant")
                                ? () => window.orion.chat.answerAnyway(conversation.id, m.id)
                                : undefined
                            }
                            relayNote={relayNotes.has(m.id)}
                            onPause={m.status === "running" && m.onServer ? pauseMember : undefined}
                          />
                        </div>
                      );
                    })}
                    {offerThread && fork && (
                      <p className="fade-in mt-4 text-center text-[13px] text-muted">
                        Il travaille encore. Tu peux{" "}
                        <button onClick={() => fork()} className="font-medium text-accent hover:underline">
                          ouvrir un fil à côté
                        </button>{" "}
                        pour lui demander autre chose.
                      </p>
                    )}
                  </div>
                  <SelectionToolbar container={scroller} />
                </QuoteContext.Provider>
              </ReplyContext.Provider>
            </MentionContext.Provider>
          )}
        </div>

        {/* Ce que ses agents attendent encore ici (ticket 12) : une pastille, qui se déplie. */}
        {conversation && <WaitPill conversationId={conversation.id} messages={messages} isGroup={isGroup} />}
        <Composer
          running={running}
          disabled={!configured || deleted}
          onSend={(text, files, queue, voice) => {
            stopListening();
            const sent = onSend(text, files, queue, reply ?? undefined, voice);
            setReply(null);
            return sent;
          }}
          reply={reply}
          onCancelReply={() => setReply(null)}
          onStop={onStop}
          autoFocusKey={conversation?.id ?? null}
          listen={props.listen}
          mentionables={mentionables}
          dropped={dropped}
          mention={mention}
          insert={insert}
          quote={quote}
          placeholder={
            deleted
              ? "Cet agent a été supprimé"
              : isGroup && conversation
                ? `Envoyer un message à ${conversation.title}`
                : agent
                  ? `Envoyer un message à ${agent.name}`
                  : "Envoyer un message · @ pour mentionner un agent ou un groupe"
          }
        />

        {held && (
          <MessageSheet
            message={held}
            onReply={canReply ? setReply : null}
            onSelectText={() => setSelecting(held.id)}
            onPause={pauseMember && held.status === "running" && held.onServer && held.agentId ? () => void pauseMember(held.agentId!) : undefined}
            onClose={() => setHeld(null)}
          />
        )}
        {menuFor && <MessageMenu message={menuFor.message} x={menuFor.x} y={menuFor.y} onReply={canReply ? setReply : null} onClose={closeMenu} />}

        {dragging && (
          <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center rounded-panel border-2 border-dashed border-accent bg-accent-soft text-accent">
            <ImagePlus size={30} />
            <p className="mt-2 text-[15px] font-medium">Dépose tes fichiers ou tes images ici</p>
          </div>
        )}
      </main>
      {asideOpen && conversation && (
        <AsidePanel
          key={conversation.id}
          conversation={conversation}
          running={running}
          request={asideRequest}
          onInsert={(text) => setInsert({ text, at: Date.now() })}
          onAsk={(text) => {
            onSend(text, []);
            closeAside();
          }}
          onClose={closeAside}
        />
      )}
    </ReactContext.Provider>
    </ThreadContext.Provider>
    </AsideContext.Provider>
    </ConversationIdContext.Provider>
  );
}

/** Dans un groupe, ou quand un autre agent intervient dans une conversation, chaque réponse porte un nom. */
function speaksAsGuest(m: ChatMessage, conversation: Conversation | null, isGroup: boolean): boolean {
  if (isGroup) return true;
  return Boolean(m.agentId) && m.agentId !== conversation?.agentIds[0];
}

/** Pastille centrée en haut : qui est dans la conversation, et son menu. */
function TitlePill(
  props: Props & {
    conversation: Conversation;
    agent?: Agent;
    members: Agent[];
    isFree: boolean;
    onAside?: () => void;
    /** « Nouveau fil » (ticket #24) : un fil qui part du dernier message. */
    onFork?: () => void;
    /** Dans un fil : revenir à la conversation d'origine, y rapporter la dernière réponse, fermer le fil. */
    thread?: { parentTitle: string; back: () => void; bring?: () => void; close: () => void };
    /** Les fils ouverts depuis cette conversation, qui partent avec elle. */
    threads: number;
  },
) {
  const { conversation, conversations, agent, members, isFree, onOpen, onNewAgentConversation, onEditAgent, onEditGroup, onRemove, onAside, onOpenLibrary, onFork, thread, threads } = props;
  const [open, setOpen] = useState(false);
  // Sur iPhone (ticket 7) : « Ce qu'il peut faire seul », dans ce menu ; sur le Mac, la pastille de l'en-tête.
  const trust = useTrust().available && Boolean(props.onBack);
  const [trusting, setTrusting] = useState(false);
  const routines = useRoutines();
  // « Courrier de Léa » (ticket #50) : quand l'agent a son adresse et que le serveur la sert.
  const mailAddress = useMailAddress(agent?.id);
  // Les fils s'ouvrent depuis le haut de leur conversation, pas depuis cette liste.
  const history = agent ? conversations.filter((c) => c.kind === "direct" && c.agentIds[0] === agent.id && !c.threadOf) : [];
  const title = agent ? agent.name : conversation.title;
  const close = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <div className="no-drag relative phone:min-w-0">
      <button onClick={() => setOpen((o) => !o)} className={`flex max-w-[420px] items-center gap-2 rounded-full py-1 pr-2.5 pl-1 hover:bg-hover phone:max-w-full ${open ? "bg-hover" : ""}`} aria-expanded={open}>
        {agent ? <AgentAvatar agent={agent} size={26} /> : conversation.kind === "group" ? <GroupAvatar agents={members} size={26} /> : <TopicAvatar size={26} />}
        <span className="display truncate text-[18px] leading-none">{title}</span>
        <ChevronDown size={14} className="shrink-0 text-faint" />
      </button>
      {open && (
        <Menu onClose={() => setOpen(false)} className="top-12 left-1/2 w-72 -translate-x-1/2" label={title}>
          {onAside && <MenuItem icon={MessageCircleQuestion} label="Question à côté" hint={isIOS ? undefined : "⌘J"} onClick={close(onAside)} />}
          {onFork && <MenuItem icon={GitBranch} label="Nouveau fil" onClick={close(onFork)} />}
          {thread?.bring && <MenuItem icon={CornerUpLeft} label="Rapporter dans la conversation" onClick={close(thread.bring)} />}
          {thread && <MenuItem icon={X} label="Fermer le fil" onClick={close(thread.close)} />}
          {routines.available && !isFree && <MenuItem icon={AlarmClock} label="Programmer une routine" onClick={close(() => routines.create(conversation.id))} />}
          {trust && <MenuItem icon={ShieldCheck} label={conversation.kind === "group" ? "Ce qu'ils peuvent faire seuls" : "Ce qu'il peut faire seul"} onClick={close(() => setTrusting(true))} />}
          {(onAside || onFork || thread || (routines.available && !isFree) || trust) && <MenuSeparator />}
          {agent && (
            <>
              <MenuItem icon={MessageCirclePlus} label="Nouvelle conversation" onClick={close(() => onNewAgentConversation(agent))} />
              <MenuItem icon={Pencil} label={`Gérer ${agent.name}`} onClick={close(() => onEditAgent(agent))} />
              {onOpenLibrary && <MenuItem icon={Library} label={`Bibliothèque ${ofName(agent.name)}`} onClick={close(() => onOpenLibrary({ agent }))} />}
              {mailAddress && <MenuItem icon={Mail} label={`Courrier ${ofName(agent.name)}`} onClick={close(() => openAgentMail(agent.id))} />}
              {history.length > 1 && (
                <>
                  <MenuSeparator />
                  <MenuLabel>Conversations avec {agent.name}</MenuLabel>
                  <div className="max-h-64 overflow-y-auto">
                    {history.map((c) => (
                      <MenuItem key={c.id} label={c.title} hint={relativeTime(c.updatedAt)} active={c.id === conversation.id} onClick={close(() => onOpen(c.id))} />
                    ))}
                  </div>
                </>
              )}
            </>
          )}
          {conversation.kind === "group" && (
            <>
              <MenuItem icon={Pencil} label="Modifier le groupe" onClick={close(() => onEditGroup(conversation))} />
              {onOpenLibrary && <MenuItem icon={Library} label="Bibliothèque du groupe" onClick={close(() => onOpenLibrary({ group: conversation }))} />}
              <MenuSeparator />
              <MenuLabel>Membres</MenuLabel>
              {members.map((m) => (
                <div key={m.id} className="flex items-center gap-2.5 px-2.5 py-1.5 text-[13px]">
                  <AgentAvatar agent={m} size={22} />
                  <span className="truncate">{m.name}</span>
                </div>
              ))}
            </>
          )}
          {!thread && (isFree || conversation.kind === "group" || conversation.messages.length > 0) && (
            <>
              {!isFree && <MenuSeparator />}
              <MenuItem
                icon={Trash2}
                danger
                label="Supprimer la conversation"
                onClick={close(() => {
                  const along = threads > 1 ? ` Ses ${threads} fils aussi.` : threads === 1 ? " Son fil aussi." : "";
                  if (confirm(`Supprimer « ${conversation.title} » ?${along}`)) onRemove(conversation.id);
                })}
              />
            </>
          )}
        </Menu>
      )}
      {trusting && <TrustDialog conversation={conversation} working={conversation.messages.some((m) => m.status === "running")} onClose={() => setTrusting(false)} />}
    </div>
  );
}

function Welcome({ art, title, text }: { art: ReactNode; title: string; text: string }) {
  return (
    <div className="mx-auto flex min-h-full max-w-lg flex-col items-center justify-center-safe px-6 pb-16 text-center">
      {art}
      <h2 className="display mt-5 text-[24px] font-semibold">{title}</h2>
      <p className="mt-1.5 text-[15px] text-muted">{text}</p>
    </div>
  );
}

/** Pendant « Écouter » : qui parle, et de quoi l'arrêter. */
/**
 * Le flux de la synchro se tait depuis plus de 40 s (main/sync.ts, `lost`) : une fine bande, qui part d'elle-même
 * quand le service répond de nouveau.
 */
function ConnectionBand() {
  const [lost, setLost] = useState(false);
  useEffect(() => {
    const read = (status: SyncStatus) => setLost("lost" in status && status.lost === true);
    void window.orion.sync.status().then(read, () => {});
    return window.orion.onSync(read);
  }, []);
  if (!lost) return null;
  return (
    <div className="fade-in flex shrink-0 justify-center px-4 pb-1.5">
      <div role="status" className="flex items-center gap-2 rounded-full bg-field px-3 py-1 text-[12px] text-muted">
        <CloudOff size={13} aria-hidden="true" />
        <span>Connexion à ton serveur perdue. Je réessaie…</span>
      </div>
    </div>
  );
}

/** La ligne « Il travaille encore… » vient après 20 s de réponse : une réponse courte n'en a pas besoin. */
const WORKING_HINT_MS = 20_000;

/** Depuis combien de temps (ms) dure ce qui a commencé à `since`, relu toutes les 5 s ; 0 sans `since`. */
function useElapsed(since: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [since]);
  return since === undefined ? 0 : now - since;
}

/** En haut d'un fil (ticket #24) : d'où il part, et de quoi y revenir. */
function ThreadBand({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="fade-in flex shrink-0 justify-center px-4 pb-1.5">
      <div role="status" className="flex max-w-full items-center gap-2 rounded-full bg-field py-1 pr-1 pl-3 text-[13px]">
        <GitBranch size={14} className="shrink-0 text-muted" />
        <span className="min-w-0 truncate">Fil de « {title} »</span>
        <button onClick={onBack} className="touch-target shrink-0 rounded-full px-2.5 py-0.5 font-medium text-accent hover:bg-hover">
          Revenir
        </button>
      </div>
    </div>
  );
}

/** En haut d'une conversation qui a des fils (ticket #24) : un bouton par fil, qui montre s'il travaille. */
function ThreadsBand({ threads, onOpen }: { threads: ConversationSummary[]; onOpen: (id: string) => void }) {
  return (
    <div className="fade-in flex shrink-0 flex-wrap justify-center gap-1.5 px-4 pb-1.5">
      {threads.map((t) => (
        <button key={t.id} onClick={() => onOpen(t.id)} className="flex max-w-[220px] items-center gap-1.5 rounded-full bg-field px-3 py-1 text-[13px] hover:bg-hover" title={t.running ? `${t.title} · au travail` : t.title}>
          <GitBranch size={13} className="shrink-0 text-muted" />
          <span className="min-w-0 truncate">{t.title}</span>
          {t.running && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" aria-label="Au travail" />}
        </button>
      ))}
    </div>
  );
}

function ReadingBand({ reading }: { reading: Reading }) {
  const agent = useAgent(reading.agentId);
  return (
    <div className="fade-in flex shrink-0 justify-center px-4 pb-1.5">
      <div role="status" className="flex items-center gap-2 rounded-full bg-field py-1 pr-1 pl-3 text-[13px]">
        <AudioLines size={14} className="text-accent" />
        <span>{agent?.name ?? "Orion"} parle</span>
        <button onClick={stopListening} className="touch-target rounded-full px-2.5 py-0.5 font-medium text-accent hover:bg-hover">
          Arrêter
        </button>
      </div>
    </div>
  );
}

/**
 * En haut d'un groupe : « Léa est en pause · Reprendre » (« stop @Léa », ticket 16). Tant qu'il est en pause, le membre
 * n'est jamais choisi ; à son retour, il répond aux messages qui lui étaient adressés. Sans `onResume` (service trop
 * ancien, pas de serveur), le bandeau dit seulement qui est en pause.
 */
function HoldsBand({ paused, members, onResume }: { paused: string[]; members: Agent[]; onResume?: (agentId: string) => Promise<void> }) {
  return (
    <div className="fade-in flex shrink-0 flex-wrap justify-center gap-1.5 px-4 pb-1.5">
      {paused.map((id) => (
        <HoldPill key={id} name={members.find((m) => m.id === id)?.name ?? "Un membre"} onResume={onResume && (() => onResume(id))} />
      ))}
    </div>
  );
}

function HoldPill({ name, onResume }: { name: string; onResume?: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div role="status" className={`flex items-center gap-2 rounded-full bg-field py-1 pl-3 text-[13px] ${onResume ? "pr-1" : "pr-3"}`}>
      <CirclePause size={14} className="shrink-0 text-muted" />
      <span className="min-w-0 truncate">{name} est en pause</span>
      {onResume && (
        <button
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onResume().finally(() => setBusy(false));
          }}
          className="touch-target shrink-0 rounded-full px-2.5 py-0.5 font-medium text-accent hover:bg-hover disabled:opacity-50"
        >
          Reprendre
        </button>
      )}
    </div>
  );
}

function MasterWelcome({ master, configured, onSend, onOpenTeams }: { master?: Agent; configured: boolean; onSend: (text: string) => void; onOpenTeams?: () => void }) {
  return (
    <div className="mx-auto flex min-h-full max-w-2xl flex-col items-center justify-center-safe px-6 pb-16 text-center">
      <AgentAvatar agent={master} size={84} badge />
      <h2 className="display mt-6 text-[28px] leading-tight font-semibold">Dis-moi ce qui t'embête. Je m'en occupe.</h2>
      <p className="mt-2 max-w-md text-[15px] text-muted">
        Démarches, recherches, courriers : Orion fait les tâches pénibles et te prévient quand c'est fait. Il peut aussi te monter une équipe d'agents.
      </p>
      {configured && <MemoryImportCard />}
      {configured && (
        <div className="mt-8 grid w-full gap-3 sm:grid-cols-3">
          {SUGGESTIONS.map(({ icon: Icon, title, hint, prompt, teams }) => (
            <button
              key={title}
              onClick={() => (teams && onOpenTeams ? onOpenTeams() : onSend(prompt))}
              className="flex flex-col items-start rounded-2xl border border-border bg-surface p-4 text-left hover:bg-hover"
            >
              <Icon size={18} className="text-muted" />
              <span className="mt-3 block text-[14px] font-medium">{title}</span>
              <span className="mt-1 block text-[12px] text-muted">{hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
