import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useViewsSnapshot, ViewsContext } from "./lib/views";
import { MASTER_ID, type Agent, type ConnectionStatus, type Conversation, type ConversationSummary, type Ongoing, type ReplyTo, type Settings, type TalkRequest, type UserDocument, type VoiceNote } from "@shared/types";
import { AgentsContext, GroupsContext, confirmRemoveAgent, type Group } from "./lib/agents";
import { ConnectionsProvider } from "./lib/connections";
import { VaultProvider } from "./lib/vault";
import { OpenContext } from "./lib/open";
import { DocumentsContext, type DocumentsAccess } from "./lib/documents";
import { placeMessage } from "./lib/messages";
import { flashWhenShown } from "./lib/flash";
import { isIOS, isWeb, usePhoneLayout } from "./lib/platform";
import { ScreenContext, type ScreenAccess } from "./lib/screen";
import { needsLook, RoutinesContext, useRoutineList, type RoutinesAccess } from "./lib/routines";
import { remember, remembered, useBriefState } from "./lib/brief";
import { RoutineDialog } from "./components/RoutineDialog";
import { RoutinesPage, TravelPrompt } from "./components/RoutinesPage";
import { SendsPrompt, useHeldSends } from "./components/Sends";
import { AccessPrompt, useOrphanRequests } from "./components/AccessCards";
import { AgentDialog, type AgentTab } from "./components/AgentDialog";
import { AppsDialog } from "./components/AppsDialog";
import { ipcError } from "./components/Modal";
import { ChatView } from "./components/ChatView";
import { DocumentsPage } from "./components/DocumentsPage";
import { SkillsPage } from "./components/SkillsPage";
import { BrainPage } from "./components/BrainPage";
import { onOpenBrainPage, useBrainAvailable } from "./lib/brain";
import { ProjectsPage } from "./components/ProjectsPage";
import { AgentMailPage } from "./components/AgentMailPage";
import { onOpenAgentMail } from "./lib/agentMail";
import { onOpenProjectsPage, useProjectsAvailable } from "./lib/projects";
import { DocumentViewer } from "./components/DocumentViewer";
import { GroupDialog, type GroupTab } from "./components/GroupDialog";
import { TeamsDialog } from "./components/TeamsDialog";
import { activeCount, OngoingPage } from "./components/OngoingPage";
import { PhoneStack } from "./components/PhoneStack";
import { ScreenPanel } from "./components/ScreenPanel";
import { SettingsPage } from "./components/SettingsPage";
import { TodayPage } from "./components/TodayPage";
import { SignInPage } from "./components/SignInPage";
import { Sidebar } from "./components/Sidebar";
import { UsageDialog } from "./components/UsageDialog";
import { MacApproval } from "./components/MacApproval";
import { MemoryImportHost } from "./components/MemoryImport";
import { WhatsNewHost } from "./components/WhatsNew";
import { onOpenAgentMemory } from "./lib/agentMemory";

const orion = window.orion;

type Page = "chat" | "settings" | "ongoing" | "documents" | "skills" | "routines" | "today" | "brain" | "projects" | "agentMail";

type Dialog = { kind: "apps"; query?: string } | { kind: "usage" } | { kind: "agent"; agent?: Agent; tab?: AgentTab } | { kind: "group"; group?: Conversation; tab?: GroupTab } | { kind: "teams" } | null;

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>({ state: "checking" });
  const [agents, setAgents] = useState<Agent[]>([]);
  const [list, setList] = useState<ConversationSummary[]>([]);
  const [active, setActive] = useState<Conversation | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  /** La zone principale : la conversation, la page Réglages, ce qui travaille en ce moment, ou les documents. */
  const [page, setPage] = useState<Page>("chat");
  const [ongoing, setOngoing] = useState<Ongoing[]>([]);
  const [documents, setDocuments] = useState<UserDocument[]>([]);
  /** Le document ouvert en grand, par-dessus tout. */
  const [viewing, setViewing] = useState<string | null>(null);
  /** Les routines des agents, et la fiche ouverte (une routine, ou une nouvelle, dans une conversation). */
  const routineList = useRoutineList();
  const views = useViewsSnapshot();
  // Les envois en ton nom qui attendent ta décision : la fenêtre s'ouvre d'elle-même pour un nouveau.
  const heldSends = useHeldSends();
  const [sendsOpen, setSendsOpen] = useState(false);
  const [sendsSeen, setSendsSeen] = useState<string[]>([]);
  useEffect(() => {
    if (heldSends.some((s) => s.state === "pending" && !sendsSeen.includes(s.id))) setSendsOpen(true);
  }, [heldSends, sendsSeen]);
  const closeSends = useCallback(() => {
    setSendsOpen(false);
    setSendsSeen((seen) => [...new Set([...seen, ...heldSends.map((s) => s.id)])]);
  }, [heldSends]);
  // Une lecture ou une modification qu'aucune réponse n'accueille (ticket 7 : une routine) : la fenêtre s'ouvre d'elle-même.
  const orphans = useOrphanRequests();
  const [accessSeen, setAccessSeen] = useState<string[]>([]);
  const accessOpen = orphans.some((r) => !accessSeen.includes(r.id));
  const closeAccess = useCallback(() => setAccessSeen((seen) => [...new Set([...seen, ...orphans.map((r) => r.id)])]), [orphans]);
  const [routineDialog, setRoutineDialog] = useState<{ key?: string; conversationId?: string } | null>(null);
  /** Le brief du matin : la page Aujourd'hui, et quand elle a été vue pour la dernière fois sur cet appareil. */
  const brief = useBriefState();
  /** Le cerveau d'Orion (ticket #25) : sa page, quand le serveur l'annonce. */
  const brainAvailable = useBrainAvailable();
  /** Les projets du serveur et l'agent Dev : leur page, quand le serveur les annonce. */
  const projectsAvailable = useProjectsAvailable();
  const [todaySeen, setTodaySeen] = useState(() => Number(remembered("orion.today.seen") ?? 0));
  // La barre latérale réduite à une colonne d'avatars (⌘B), retenue sur ce Mac. Pas sur iOS.
  const [compact, setCompact] = useState(() => !isIOS && remembered("orion.sidebar.compact") === "1");
  const toggleSidebar = useCallback(
    () =>
      setCompact((c) => {
        remember("orion.sidebar.compact", c ? "0" : "1");
        return !c;
      }),
    [],
  );
  /** Sur iPhone, un seul panneau à la fois : la liste (au lancement), ou la zone principale. */
  const phone = usePhoneLayout();
  const [view, setView] = useState<"list" | "main">("list");
  const [notice, setNotice] = useState<string | null>(null);
  /** L'écran des agents, en grand (Mac) : proposé si le service du serveur le montre. */
  const [screenAvailable, setScreenAvailable] = useState(false);
  const [screenOpen, setScreenOpen] = useState(false);
  /** La demande d'un agent (carte « À toi de jouer ») : sa conversation et sa demande. Elle dure jusqu'à ce que tu rendes la main. */
  const [handoff, setHandoff] = useState<{ conversationId: string; request: ReplyTo } | null>(null);
  const activeRef = useRef<Conversation | null>(null);
  activeRef.current = active;
  const pageRef = useRef(page);
  pageRef.current = page;
  const listRef = useRef<ConversationSummary[]>([]);
  listRef.current = list;
  /** « Parler à Orion » : la demande d'écoute passée au champ, et si un geste a déjà choisi la conversation à ouvrir. */
  const [listen, setListen] = useState<{ id: string; autoSend: boolean } | null>(null);
  const talked = useRef(false);
  // La liste change à chaque mot d'une réponse, les groupes rarement : ils ne sont renouvelés que s'ils changent.
  const groupsKey = JSON.stringify(list.filter((c) => c.kind === "group").map(({ id, title, agentIds }) => ({ id, title, agentIds })));
  const groups = useMemo(() => JSON.parse(groupsKey) as Group[], [groupsKey]);

  /** Affiche une page de la zone principale (sur iPhone, elle passe devant la liste). */
  const go = useCallback((next: Page) => {
    setPage(next);
    setView("main");
  }, []);
  /** iPhone : retour à la liste. La page reste en place pendant qu'elle glisse vers la droite ; la suivante la remplace. */
  const back = () => setView("list");

  // La page Aujourd'hui, vue : ce qu'elle montre n'est plus « du neuf ».
  useEffect(() => {
    if (page !== "today" || !brief.brief) return;
    const now = Date.now();
    setTodaySeen(now);
    remember("orion.today.seen", String(now));
    remember("orion.today.opened", brief.brief.day);
  }, [page, brief.brief]);

  const open = useCallback(async (id: string) => {
    const conversation = await orion.conversations.get(id);
    // Tout de suite, sans attendre le rendu : la liste des conversations qui arrive juste après (« Fermer le fil » ouvre
    // sa conversation de départ et supprime le fil d'un même geste) doit déjà voir celle-ci, sinon elle la referme.
    activeRef.current = conversation;
    setActive(conversation);
  }, []);

  /** Charge une conversation, puis l'affiche : sur iPhone, elle arrive de la droite déjà prête, sans l'ancienne. */
  const show = useCallback((load: Promise<void>) => void load.finally(() => go("chat")), [go]);
  /** Une carte ouvre une conversation (le fil d'une mission). */
  const openConversation = useCallback((id: string) => show(open(id).finally(() => setView("main"))), [show, open]);
  /** La bibliothèque d'un agent : « Ouvrir la conversation à cet endroit », sur le message, qui s'éclaire un instant. */
  const openAt = useCallback(
    (id: string, messageId: string) => {
      openConversation(id);
      flashWhenShown(messageId);
    },
    [openConversation],
  );

  /**
   * Nouvelle conversation : avec un agent, ou libre (`null`, sans agent).
   * On réutilise la conversation vide déjà ouverte.
   */
  const newConversation = useCallback(async (agentId: string | null) => {
    const current = activeRef.current;
    if (current && current.kind === "direct" && current.messages.length === 0 && (current.agentIds[0] ?? null) === agentId) return;
    setActive(await orion.conversations.create(agentId));
  }, []);

  /** Ouvrir un agent : sa dernière conversation, ou une nouvelle. */
  const openAgent = useCallback(
    async (agent: Agent) => {
      // Sa dernière conversation, pas un fil (ticket #24) : un fil s'ouvre depuis sa conversation.
      const latest = listRef.current.find((c) => c.kind === "direct" && c.agentIds[0] === agent.id && !c.threadOf);
      if (latest) await open(latest.id);
      else await newConversation(agent.id);
    },
    [open, newConversation],
  );

  useEffect(() => {
    void orion.settings.get().then(setSettings);
    void orion.status().then(setStatus);
    void orion.agents.list().then(setAgents);
    void orion.conversations.list().then(async (summaries) => {
      setList(summaries);
      // Un geste (« Parler à Orion ») qui a lancé l'app choisit lui-même la conversation.
      if (summaries[0] && !talked.current) await open(summaries[0].id);
    });
    void orion.ongoing.list().then(setOngoing);
    void orion.documents.list().then(setDocuments);
    const offs = [
      orion.onOngoing(setOngoing),
      orion.onDocuments(setDocuments),
      orion.onStatus(setStatus),
      // Connecté, ou déconnecté (Se déconnecter, appareil déconnecté d'ailleurs) : sans clé, la page de connexion revient.
      orion.onSettings(setSettings),
      orion.onAgents(setAgents),
      orion.onConversations((summaries) => {
        setList(summaries);
        const current = activeRef.current;
        const fresh = current && summaries.find((s) => s.id === current.id);
        // Le fil d'une mission n'est jamais dans la liste : il reste ouvert tant que sa conversation de départ y est.
        const thread = current?.mission && summaries.some((s) => s.id === current.mission!.parentConversationId);
        // Supprimée (avec son agent, ou sur un autre appareil) : on la referme.
        if (current && !fresh && !thread) {
          setActive(null);
          if (pageRef.current === "chat") setView("list");
        }
        // Titre, membres ou règles d'un groupe modifiés : on recharge la conversation ouverte. Son niveau de confiance aussi (ticket 7).
        if (current && fresh && (fresh.title !== current.title || fresh.agentIds.join() !== current.agentIds.join() || fresh.trust !== current.trust)) void open(current.id);
      }),
      // Clic sur une notification « réponse prête » : on rouvre la conversation.
      orion.onOpenConversation((id) => show(open(id))),
      orion.onMessage(({ conversationId, message, after, removed }) => {
        setActive((current) => {
          if (!current || current.id !== conversationId) return current;
          // Retiré : la réponse d'un message qui attend le réseau, un envoi annulé (main/outbox.ts).
          if (removed) return { ...current, messages: current.messages.filter((m) => m.id !== message.id) };
          return { ...current, messages: placeMessage(current.messages, message, after) };
        });
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [open, show]);

  /**
   * « Parler à Orion » (bouton Action, Siri, raccourci ou lien du Mac) : la dernière conversation avec l'agent, sinon une
   * nouvelle, puis le micro ouvert (iOS) ou le curseur dans le champ (Mac). Les listes sont relues : le geste a pu lancer
   * l'app, avant qu'elles arrivent.
   */
  useEffect(
    () =>
      orion.onTalk((request: TalkRequest) => {
        talked.current = true;
        void Promise.all([orion.agents.list(), orion.conversations.list()]).then(async ([all, summaries]) => {
          const agent = all.find((a) => a.id === request.agentId) ?? all.find((a) => a.master);
          if (!agent) return;
          listRef.current = summaries;
          setList(summaries);
          await openAgent(agent);
          go("chat");
          if (request.note) setNotice(request.note);
          setListen({ id: crypto.randomUUID(), autoSend: request.autoSend });
        });
      }),
    [openAgent, go],
  );

  // Le service du serveur annonce l'écran une fois joint : on revérifie à chaque nouvelle de la synchro.
  useEffect(() => {
    const check = () => void orion.screen.available().then(setScreenAvailable, () => {});
    check();
    return orion.onSync(check);
  }, []);

  const screenAccess = useMemo<ScreenAccess | null>(
    () =>
      screenAvailable
        ? {
            take: (request) => {
              const conversation = activeRef.current;
              if (conversation) setHandoff({ conversationId: conversation.id, request });
            },
          }
        : null,
    [screenAvailable],
  );

  /** Les cartes « Connecter » des réponses (lib/connections.tsx) : la conversation affichée, et la fenêtre Applications. */
  const activeId = useCallback(() => activeRef.current?.id ?? null, []);
  const openApps = useCallback((query: string) => setDialog({ kind: "apps", query }), []);
  /** Le dernier message de la conversation affichée, sans les « PASS » masqués ni les rappels : les cartes y proposent « Continuer ». */
  const lastMessageId = active?.messages.findLast((m) => m.status !== "passed" && !m.reminder)?.id;

  // « Voir », sous une ligne « Cerveau · … » d'une réponse (ticket #25) : la page Cerveau, ouverte sur cette page. Depuis
  // le brief, les pages que la nuit a mises à jour : la liste, avec elles en tête (une seule : elle, tout de suite).
  const [brainFocus, setBrainFocus] = useState<{ id?: string; night?: string[]; at: number } | null>(null);
  useEffect(
    () =>
      onOpenBrainPage((target) => {
        const ids = Array.isArray(target) ? target : [target];
        setBrainFocus(ids.length === 1 ? { id: ids[0], at: Date.now() } : { night: ids, at: Date.now() });
        if (phone) go("brain");
        else setPage("brain");
      }),
    [go, phone],
  );
  // Rouverte depuis le menu, la page Cerveau repart de sa liste.
  useEffect(() => {
    if (page !== "brain") setBrainFocus(null);
  }, [page]);

  // « Tout voir dans Projets », sous les changements de l'agent Dev : la page Projets, sur ce projet.
  const [projectsFocus, setProjectsFocus] = useState<{ id: string | null; at: number } | null>(null);
  useEffect(
    () =>
      onOpenProjectsPage((id) => {
        setProjectsFocus({ id, at: Date.now() });
        if (phone) go("projects");
        else setPage("projects");
      }),
    [go, phone],
  );
  useEffect(() => {
    if (page !== "projects") setProjectsFocus(null);
  }, [page]);

  // « Ouvrir sa boîte » (la fiche d'un agent, le menu de sa conversation, Réglages) : la page « Courrier de Léa » (ticket #50).
  const [mailAgent, setMailAgent] = useState<string | null>(null);
  useEffect(
    () =>
      onOpenAgentMail((agentId) => {
        setMailAgent(agentId);
        setDialog(null);
        if (phone) go("agentMail");
        else setPage("agentMail");
      }),
    [go, phone],
  );

  // « Voir sa mémoire », sous une réponse (ticket #19) : la fiche de l'agent, onglet Mémoire.
  useEffect(
    () =>
      onOpenAgentMemory((agentId) => {
        const agent = agents.find((a) => a.id === agentId);
        if (agent) setDialog({ kind: "agent", agent, tab: "memory" });
      }),
    [agents],
  );

  /** Tu as rendu la main (l'écran en grand se referme) : on répond à la demande de l'agent, qui reprend la suite. */
  const handBack = () => {
    if (!handoff) return;
    setHandoff(null);
    void orion.chat.send(handoff.conversationId, "C'est fait, tu peux continuer.", [], { replyTo: handoff.request }).catch((e) => setNotice(ipcError(e)));
  };

  // ⌘N : nouvelle conversation libre · ⌘, : réglages · Échap : quitter les réglages
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Une fenêtre ouverte par la page elle-même (un savoir-faire) se ferme seule : la page reste. Échap dans un champ
      // (le brouillon d'un mail d'Aujourd'hui, le résumé d'une page Cerveau), ou qui annule une saisie japonaise, ne
      // quitte pas la page : ce qu'on y écrivait serait perdu.
      const typing = e.defaultPrevented || e.isComposing || (e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)));
      if (e.key === "Escape" && !typing && page !== "chat" && !dialog && !viewing && !routineDialog && !document.querySelector('[aria-modal="true"]')) setPage("chat");
      if (!e.metaKey) return;
      if (e.key === "n") {
        e.preventDefault();
        go("chat");
        void newConversation(null);
      } else if (e.key === ",") {
        e.preventDefault();
        go("settings");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newConversation, page, dialog, viewing, routineDialog, go]);

  // ⌘B : la barre latérale réduite ou entière (Mac). Écouté avant l'éditeur, qui en ferait sinon du gras.
  useEffect(() => {
    if (isIOS) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.shiftKey || e.altKey || e.ctrlKey || e.key.toLowerCase() !== "b") return;
      e.preventDefault();
      e.stopPropagation();
      toggleSidebar();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [toggleSidebar]);

  // Le brief du matin s'ouvre tout seul, une fois par jour, quand il a quelque chose : au lancement, ou au retour
  // dans Orion. Jamais par-dessus une fenêtre, ni sur iPhone par-dessus une conversation ouverte.
  const todayDay = brief.available && brief.prefs.enabled && brief.brief?.worth ? brief.brief.day : null;
  const overlay = Boolean(dialog || viewing || routineDialog || sendsOpen);
  useEffect(() => {
    if (!todayDay) return;
    const maybe = () => {
      if (!document.hasFocus() || remembered("orion.today.opened") === todayDay) return;
      if (overlay || pageRef.current !== "chat" || (phone && view !== "list")) return;
      remember("orion.today.opened", todayDay);
      go("today");
    };
    maybe();
    window.addEventListener("focus", maybe);
    return () => window.removeEventListener("focus", maybe);
  }, [todayDay, overlay, phone, view, go]);
  // Toucher la notification du brief (iPhone).
  useEffect(() => window.orion.onOpenToday(() => go("today")), [go]);

  const configured = Boolean(settings?.hasToken && settings.url);

  const documentsAccess = useMemo<DocumentsAccess>(() => ({ list: documents, open: setViewing }), [documents]);
  const routinesAccess = useMemo<RoutinesAccess>(
    () => ({
      ...routineList,
      openPage: (key?: string) => {
        if (phone) go("routines");
        else setPage("routines");
        if (key) setRoutineDialog({ key });
      },
      edit: (key: string) => setRoutineDialog({ key }),
      create: (conversationId?: string) => setRoutineDialog({ conversationId }),
    }),
    [routineList, phone, go],
  );
  const viewed = viewing ? documents.find((d) => d.id === viewing) : undefined;
  const viewedSource = viewed?.source && list.find((c) => c.id === viewed.source?.conversationId);

  /** Faux si l'envoi n'a pas abouti : le champ remet alors le message (Composer.tsx), au lieu de le perdre. */
  const send = async (text: string, files: File[], target: Conversation | null = active, queue = false, replyTo?: ReplyTo, voice?: VoiceNote): Promise<boolean> => {
    try {
      const conversation = target ?? (await orion.conversations.create(MASTER_ID));
      if (conversation.id !== activeRef.current?.id) setActive(conversation);
      await orion.chat.send(conversation.id, text, files, { queue, replyTo, voice });
      return true;
    } catch (e) {
      setNotice(ipcError(e));
      return false;
    }
  };

  /** « Continuer dans un fil », « Nouveau fil » (ticket #24) : le fil s'ouvre ; « Trois fils au plus » s'affiche en bas. */
  const thread = async (conversationId: string, messageId?: string) => {
    try {
      setActive(await orion.conversations.thread(conversationId, messageId));
      go("chat");
    } catch (e) {
      setNotice(ipcError(e));
    }
  };

  const remove = async (id: string) => {
    await orion.conversations.remove(id);
    if (activeRef.current?.id !== id) return;
    setActive(null);
    if (page === "chat") setView("list");
  };

  const editGroup = async (id: string) => {
    const group = await orion.conversations.get(id);
    if (group) setDialog({ kind: "group", group });
  };

  if (!settings) return null;
  // Pas encore connecté, ou plus : la page de connexion, à la place de tout le reste.
  if (!settings.hasToken)
    return (
      <div className="flex h-full">
        <SignInPage settings={settings} onSignedIn={setSettings} />
      </div>
    );

  const sidebar = (
    <Sidebar
      conversations={list}
      activeId={phone ? null : (active?.id ?? null)}
      status={status}
      fullWidth={phone}
      behind={phone && view === "main"}
      compact={!phone && compact}
      onToggleCompact={isIOS ? undefined : toggleSidebar}
      onSelect={(id) => show(open(id))}
      onOpenAgent={(agent) => show(openAgent(agent))}
      onNewConversation={() => show(newConversation(null))}
      onNewAgentConversation={(agent) => show(newConversation(agent.id))}
      onNewAgent={() => setDialog({ kind: "agent" })}
      onNewGroup={() => setDialog({ kind: "group" })}
      onOpenTeams={() => setDialog({ kind: "teams" })}
      onEditAgent={(agent) => setDialog({ kind: "agent", agent })}
      onEditGroup={(id) => void editGroup(id)}
      onRemove={(id) => void remove(id)}
      onRemoveAgent={(agent) => confirmRemoveAgent(agent) && void orion.agents.remove(agent.id).catch((e) => setNotice(ipcError(e)))}
      onPinAgent={(agent, pinned) => void orion.agents.pin(agent.id, pinned).catch((e) => setNotice(ipcError(e)))}
      onPinConversation={(id, pinned) => void orion.conversations.pin(id, pinned).catch((e) => setNotice(ipcError(e)))}
      onOpenSettings={() => (phone ? go("settings") : setPage((p) => (p === "settings" ? "chat" : "settings")))}
      onConnectApps={() => setDialog({ kind: "apps" })}
      ongoing={activeCount(ongoing)}
      ongoingOpen={!phone && page === "ongoing"}
      sends={{ count: heldSends.length, onOpen: () => setSendsOpen(true) }}
      onOpenOngoing={() => (phone ? go("ongoing") : setPage((p) => (p === "ongoing" ? "chat" : "ongoing")))}
      documentsOpen={!phone && page === "documents"}
      onOpenDocuments={() => (phone ? go("documents") : setPage((p) => (p === "documents" ? "chat" : "documents")))}
      skillsOpen={!phone && page === "skills"}
      onOpenSkills={() => (phone ? go("skills") : setPage((p) => (p === "skills" ? "chat" : "skills")))}
      brain={{ available: brainAvailable, open: !phone && page === "brain", onOpen: () => (phone ? go("brain") : setPage((p) => (p === "brain" ? "chat" : "brain"))) }}
      projects={{ available: projectsAvailable === true, open: !phone && page === "projects", onOpen: () => (phone ? go("projects") : setPage((p) => (p === "projects" ? "chat" : "projects"))) }}
      today={{
        available: brief.available,
        count: brief.prefs.enabled && brief.brief ? brief.brief.needsYou.length + brief.brief.mail.length : 0,
        fresh: Boolean(brief.prefs.enabled && brief.brief?.worth && brief.brief.updatedAt > todaySeen),
        open: !phone && page === "today",
        onOpen: () => (phone ? go("today") : setPage((p) => (p === "today" ? "chat" : "today"))),
      }}
      routines={{
        available: routineList.available,
        alert: routineList.list.filter(needsLook).length,
        ideas: routineList.ideas.length,
        open: !phone && page === "routines",
        onOpen: () => (phone ? go("routines") : setPage((p) => (p === "routines" ? "chat" : "routines"))),
      }}
    />
  );

  /** Arrêter des sous-tâches : l'agent s'en charge. Une erreur s'affiche en bas. */
  const stopTasks = (conversationId: string, messageId: string, delegationId: string) =>
    orion.ongoing.stopTasks(conversationId, messageId, delegationId).catch((e) => setNotice(ipcError(e)));

  const main =
    page === "today" ? (
      <TodayPage
        brief={brief.brief}
        prefs={brief.prefs}
        onPrefs={brief.setPrefs}
        onOpenConversation={(id) => show(open(id))}
        onOpenApps={(query) => setDialog({ kind: "apps", query })}
        onOpenSettings={() => go("settings")}
        onClose={() => setPage("chat")}
        onBack={phone ? back : undefined}
      />
    ) : page === "routines" ? (
      <RoutinesPage onClose={() => setPage("chat")} onBack={phone ? back : undefined} />
    ) : page === "documents" ? (
      <DocumentsPage onClose={() => setPage("chat")} onBack={phone ? back : undefined} />
    ) : page === "skills" ? (
      <SkillsPage onClose={() => setPage("chat")} onBack={phone ? back : undefined} />
    ) : page === "brain" ? (
      <BrainPage focus={brainFocus} onClose={() => setPage("chat")} onBack={phone ? back : undefined} />
    ) : page === "projects" ? (
      <ProjectsPage focus={projectsFocus} onClose={() => setPage("chat")} onBack={phone ? back : undefined} onOpenAgent={(agent) => show(openAgent(agent))} />
    ) : page === "agentMail" && mailAgent ? (
      <AgentMailPage
        key={mailAgent}
        agentId={mailAgent}
        onClose={() => setPage("chat")}
        onBack={phone ? back : undefined}
        onManage={(agent) => setDialog({ kind: "agent", agent, tab: "mail" })}
      />
    ) : page === "ongoing" ? (
      <OngoingPage
        items={ongoing}
        onOpen={(id) => show(open(id))}
        onStop={(id) => orion.chat.stop(id).catch((e) => setNotice(ipcError(e)))}
        onStopTasks={(item) => stopTasks(item.conversationId, item.messageId, item.delegation?.id ?? "")}
        onStopMission={(item) => orion.missions.stop(item.messageId, item.mission?.id ?? "").catch((e) => setNotice(ipcError(e)))}
        onClose={() => setPage("chat")}
        onBack={phone ? back : undefined}
      />
    ) : page === "settings" ? (
      <SettingsPage
        status={status}
        settings={settings}
        onClose={() => setPage("chat")}
        onBack={phone ? back : undefined}
        onOpenApps={() => setDialog({ kind: "apps" })}
        onOpenUsage={() => setDialog({ kind: "usage" })}
        onCleared={() => setActive(null)}
      />
    ) : (
      <ChatView
        conversation={active}
        conversations={list}
        configured={configured}
        onBack={phone ? back : undefined}
        onSend={(text, files, queue, replyTo, voice) => send(text, files, active, queue, replyTo, voice)}
        onStop={() => active && void orion.chat.stop(active.id)}
        onRetry={(messageId) => (active ? orion.chat.retry(active.id, messageId).catch((e) => setNotice(ipcError(e))) : Promise.resolve())}
        onHold={(agentId, held) => (active ? orion.groups.hold(active.id, agentId, held).catch((e) => setNotice(ipcError(e))) : Promise.resolve())}
        onStopTasks={(messageId, delegationId) => (active ? stopTasks(active.id, messageId, delegationId) : Promise.resolve())}
        onAnswer={(messageId, approvalId, choice) => active && void orion.chat.answer(active.id, messageId, approvalId, choice)}
        onRespond={(messageId, questionId, answer) =>
          active && void orion.chat.respond(active.id, messageId, questionId, answer).catch((e) => setNotice(ipcError(e)))
        }
        onOpen={(id) => void open(id)}
        onNewAgentConversation={(agent) => void newConversation(agent.id)}
        onOpenTeams={() => setDialog({ kind: "teams" })}
        onEditAgent={(agent) => setDialog({ kind: "agent", agent })}
        onEditGroup={(group) => setDialog({ kind: "group", group })}
        onOpenLibrary={(target) => setDialog("agent" in target ? { kind: "agent", agent: target.agent, tab: "library" } : { kind: "group", group: target.group, tab: "library" })}
        onRemove={(id) => void remove(id)}
        onThread={(conversationId, messageId) => void thread(conversationId, messageId)}
        screen={screenAvailable ? { open: screenOpen, onToggle: () => setScreenOpen((open) => !open) } : undefined}
        listen={listen ?? undefined}
      />
    );

  return (
    <AgentsContext.Provider value={agents}>
      <RoutinesContext.Provider value={routinesAccess}>
      <ViewsContext.Provider value={views}>
      <DocumentsContext.Provider value={documentsAccess}>
        <GroupsContext.Provider value={groups}>
          <ScreenContext.Provider value={screenAccess}>
          <OpenContext.Provider value={openConversation}>
            <ConnectionsProvider conversationId={activeId} lastMessageId={lastMessageId} onOpenApps={openApps} onError={setNotice}>
            <VaultProvider conversationId={activeId} lastMessageId={lastMessageId} onError={setNotice}>
              <div className="flex h-full">
                {/* iPhone : la liste et la zone principale l'une sur l'autre, avec le glissement d'iOS pour revenir. */}
                {phone ? (
                  <PhoneStack view={view} stackKey={page} list={sidebar} main={main} onBack={back} />
                ) : (
                  <>
                    {sidebar}
                    {main}
                  </>
                )}
                {/* L'écran des agents, en grand par-dessus tout : depuis « Écran », ou à la demande d'un agent. */}
                {screenAvailable && (screenOpen || handoff) && (
                  <ScreenPanel
                    request={handoff?.request}
                    onClose={() => {
                      setHandoff(null);
                      setScreenOpen(false);
                    }}
                    onReleased={handBack}
                  />
                )}

                {dialog?.kind === "apps" && <AppsDialog initialQuery={dialog.query} onClose={() => setDialog(null)} />}
                {routineDialog && (routineDialog.key === undefined || routineList.list.some((r) => r.key === routineDialog.key)) && (
                  <RoutineDialog
                    key={routineDialog.key ?? "new"}
                    routine={routineList.list.find((r) => r.key === routineDialog.key)}
                    conversationId={routineDialog.conversationId}
                    conversations={list}
                    onClose={() => setRoutineDialog(null)}
                    onOpenConversation={(id) => show(open(id))}
                  />
                )}
                {routineList.available && <TravelPrompt routines={routineList.list} />}
                {sendsOpen && <SendsPrompt sends={heldSends} onClose={closeSends} />}
                {accessOpen && <AccessPrompt requests={orphans} onClose={closeAccess} />}
                {dialog?.kind === "usage" && (
                  <UsageDialog onClose={() => setDialog(null)} />
                )}
                {viewed && (
                  <DocumentViewer
                    key={viewed.id}
                    doc={viewed}
                    onClose={() => setViewing(null)}
                    source={viewedSource ? { title: viewedSource.title, open: () => (setViewing(null), show(open(viewedSource.id))) } : undefined}
                  />
                )}
                {notice && <Notice text={notice} onDone={() => setNotice(null)} />}
                {/* Une commande d'agent qui attend ton feu vert sur ce Mac (le terminal n'existe pas sur iOS). */}
                {!isIOS && !isWeb && <MacApproval onOpenConversation={(id) => show(open(id))} />}
                {dialog?.kind === "agent" && (
                  <AgentDialog
                    agent={dialog.agent}
                    initialTab={dialog.tab}
                    onOpenAt={openAt}
                    onClose={() => setDialog(null)}
                    onSaved={(agent) => {
                      setDialog(null);
                      if (dialog.agent) return;
                      // `show` : la conversation, pas la dernière page vue (sur iPhone, Aujourd'hui ou Réglages restent derrière la liste).
                      show(newConversation(agent.id));
                    }}
                    onRemoved={() => setDialog(null)}
                  />
                )}
                {dialog?.kind === "teams" && (
                  <TeamsDialog
                    onClose={() => setDialog(null)}
                    onOpenGroup={(groupId) => {
                      setDialog(null);
                      show(open(groupId));
                    }}
                    onOpenApps={(query) => setDialog({ kind: "apps", query })}
                  />
                )}
                {dialog?.kind === "group" && (
                  <GroupDialog
                    group={dialog.group}
                    initialTab={dialog.tab}
                    onOpenAt={openAt}
                    onClose={() => setDialog(null)}
                    onSaved={(group) => {
                      setDialog(null);
                      show(open(group.id));
                    }}
                    onRemoved={(group) => {
                      setDialog(null);
                      if (active?.id !== group.id) return;
                      setActive(null);
                      if (page === "chat") setView("list");
                    }}
                  />
                )}
                {/* Importer sa mémoire de ChatGPT, Claude ou Grok (ticket #43) : par-dessus tout, même la fiche d'Orion. */}
                <MemoryImportHost
                  onShowMemory={() => {
                    const master = agents.find((a) => a.master);
                    if (master) setDialog({ kind: "agent", agent: master, tab: "memory" });
                  }}
                />
                {/* « Quoi de neuf » (CHANGELOG.md) : une fois après une mise à jour, et depuis Réglages. */}
                <WhatsNewHost />
              </div>
            </VaultProvider>
            </ConnectionsProvider>
          </OpenContext.Provider>
          </ScreenContext.Provider>
        </GroupsContext.Provider>
      </DocumentsContext.Provider>
      </ViewsContext.Provider>
      </RoutinesContext.Provider>
    </AgentsContext.Provider>
  );
}

/** Petit message d'erreur en bas de la fenêtre, qui s'efface tout seul. */
function Notice({ text, onDone }: { text: string; onDone: () => void }) {
  // `onDone` change à chaque rendu de l'app (à chaque bout de réponse qui arrive) : le délai ne dépend que du texte.
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const timer = setTimeout(() => done.current(), 6000);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <div role="alert" className="fade-in fixed bottom-24 left-1/2 z-30 max-w-md -translate-x-1/2 rounded-2xl bg-button px-4 py-2.5 text-[13px] text-button-text shadow-pop phone:w-max phone:max-w-[calc(100vw-2rem)]">
      {text}
    </div>
  );
}
