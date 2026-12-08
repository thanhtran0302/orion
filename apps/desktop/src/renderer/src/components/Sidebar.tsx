import {
  AlarmClock,
  ArrowDownToLine,
  BookOpen,
  Bot,
  Brain,
  ChevronUp,
  FolderGit2,
  FolderOpen,
  GitBranch,
  LayoutGrid,
  MessageCirclePlus,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  PinOff,
  Plug,
  Plus,
  Settings2,
  SquarePen,
  Sun,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { friendlyError } from "@shared/errors";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MASTER_ID, type Agent, type ConnectionStatus, type ConversationSummary, type UpdateStatus } from "@shared/types";
import { shortTime } from "../lib/format";
import { useAgents } from "../lib/agents";
import { DURATION, EASE, animated, rubber, useLongPress, useSwipe } from "../lib/gestures";
import { nativeBar, useNativeBar, type BarItem } from "../lib/nativeBar";
import { isIOS, usePhoneLayout } from "../lib/platform";
import { AgentAvatar, GroupAvatar, TopicAvatar } from "./AgentAvatar";
import { Menu, MenuItem, MenuSeparator } from "./Menu";

type Props = {
  conversations: ConversationSummary[];
  activeId: string | null;
  status: ConnectionStatus;
  onSelect: (id: string) => void;
  onOpenAgent: (agent: Agent) => void;
  onNewConversation: () => void;
  onNewAgentConversation: (agent: Agent) => void;
  onNewAgent: () => void;
  onNewGroup: () => void;
  /** La galerie des équipes prêtes à l'emploi. */
  onOpenTeams: () => void;
  onEditAgent: (agent: Agent) => void;
  onEditGroup: (id: string) => void;
  onRemove: (id: string) => void;
  /** Supprimer un agent (lui, pas seulement sa dernière conversation). */
  onRemoveAgent: (agent: Agent) => void;
  /** Épingler (ou détacher) un agent, ou un groupe ou une conversation libre, dans le bandeau du haut. */
  onPinAgent: (agent: Agent, pinned: boolean) => void;
  onPinConversation: (id: string, pinned: boolean) => void;
  onOpenSettings: () => void;
  onConnectApps: () => void;
  /** Le bouton « En cours » : combien de choses travaillent, et sa page est-elle ouverte. */
  ongoing: number;
  ongoingOpen: boolean;
  /** Les envois en ton nom qui attendent ta décision (Sends.tsx). */
  sends: { count: number; onOpen: () => void };
  onOpenOngoing: () => void;
  /** Le bouton « Documents » : sa page est-elle ouverte. */
  documentsOpen: boolean;
  onOpenDocuments: () => void;
  /** Le bouton « Savoir-faire » : sa page est-elle ouverte. */
  skillsOpen: boolean;
  onOpenSkills: () => void;
  /** Le cerveau d'Orion (ticket #25), à côté des documents : le serveur le tient-il, et sa page. */
  brain?: { available: boolean; open: boolean; onOpen: () => void };
  /** Les projets du serveur et l'agent Dev : le serveur les annonce-t-il, et leur page. */
  projects?: { available: boolean; open: boolean; onOpen: () => void };
  /** La page Aujourd'hui (le brief du matin) : le serveur le prépare-t-il, combien de choses à voir, du neuf depuis la dernière visite. */
  today: { available: boolean; count: number; fresh: boolean; open: boolean; onOpen: () => void };
  /** Les routines, dans le menu : le serveur les gère-t-il, combien sont à regarder, leur page. */
  routines: { available: boolean; alert: number; ideas: number; open: boolean; onOpen: () => void };
  /** Sur iPhone : la liste occupe tout l'écran. */
  fullWidth?: boolean;
  /** Sur iPhone : une page est passée devant la liste (la barre native se cache). */
  behind?: boolean;
  /** Mac : la barre réduite à une colonne d'avatars, qui laisse la place à la conversation (⌘B). */
  compact?: boolean;
  /** Mac : réduire ou agrandir la barre (⌘B). */
  onToggleCompact?: () => void;
};

/**
 * iPhone, iOS 26 et plus : la barre du bas en Liquid Glass (lib/nativeBar.ts), avec les boutons de celle de
 * l'interface : le menu à gauche, « Nouveau » à droite (`spacer` les sépare).
 */
const GLASS_BAR: BarItem[] = [
  { id: "menu", label: "Menu", symbol: "line.3.horizontal" },
  { id: "spacer", label: "", symbol: "" },
  { id: "new", label: "Nouveau", symbol: "plus" },
];

/**
 * Une ligne de la liste : un agent (sa dernière conversation), un groupe, une conversation libre, ou un fil (ticket #24).
 * Un fil est rangé sous son agent ou sa conversation libre (`nested`), sinon à sa date (les fils d'Orion, épinglé en haut).
 */
type Row =
  | { kind: "agent"; key: string; agent: Agent; summary?: ConversationSummary; at: number }
  | { kind: "group"; key: string; summary: ConversationSummary; at: number }
  | { kind: "free"; key: string; summary: ConversationSummary; at: number }
  | { kind: "thread"; key: string; summary: ConversationSummary; at: number; nested: boolean };

export function Sidebar(props: Props) {
  const { conversations, activeId, onNewConversation, onNewAgent, onNewGroup, onOpenTeams, onOpenSettings, onConnectApps, ongoing, ongoingOpen, onOpenOngoing, sends, documentsOpen, onOpenDocuments, skillsOpen, onOpenSkills, today, routines, fullWidth, behind, compact, onToggleCompact } = props;
  const agents = useAgents();
  const glass = nativeBar && Boolean(fullWidth);
  const [menu, setMenu] = useState(false);
  const [main, setMain] = useState(false);
  const name = useName(main);
  useNativeBar(glass && !behind ? GLASS_BAR : null, (id) => (id === "new" ? setMenu(true) : id === "menu" ? setMain(true) : undefined));
  const master = agents.find((a) => a.master);
  const active = conversations.find((c) => c.id === activeId);
  // Un fil ouvert s'éclaire lui-même, pas la ligne de son agent.
  const activeAgentId = active?.kind === "direct" && !active.threadOf ? active.agentIds[0] : undefined;
  const masterSummary = conversations.find((c) => c.kind === "direct" && c.agentIds[0] === MASTER_ID && !c.threadOf);

  const rows = useMemo<Row[]>(() => {
    const list: Row[] = [];
    for (const agent of agents) {
      if (agent.master) continue;
      const summary = conversations.find((c) => c.kind === "direct" && c.agentIds[0] === agent.id && !c.threadOf);
      list.push({ kind: "agent", key: agent.id, agent, summary, at: summary?.updatedAt ?? agent.createdAt });
    }
    for (const c of conversations) {
      if (c.kind === "group") list.push({ kind: "group", key: c.id, summary: c, at: c.updatedAt });
      else if (c.threadOf) continue;
      else if (c.agentIds.length === 0 && (c.preview || c.running || c.id === activeId)) list.push({ kind: "free", key: c.id, summary: c, at: c.updatedAt });
    }
    return list.sort((a, b) => b.at - a.at);
  }, [agents, conversations, activeId]);

  // Les épinglés, dans l'ordre où ils l'ont été. Ils quittent la liste.
  const pins = useMemo(() => rows.filter((r) => pinDate(r)).sort((a, b) => (pinDate(a) ?? 0) - (pinDate(b) ?? 0)), [rows]);
  const masterRow: Row | undefined = master && { kind: "agent", key: master.id, agent: master, summary: masterSummary, at: 0 };
  const isActive = (row: Row) => (row.kind === "agent" ? row.agent.id === activeAgentId : row.summary.id === activeId);

  const unpinned = useMemo(() => rows.filter((r) => !pinDate(r)), [rows]);
  const shown = useMemo(() => withThreads(unpinned, conversations), [unpinned, conversations]);

  // Ce qui travaille en ce moment, partout (réponses, sous-tâches en arrière-plan) : seulement quand il y en a.
  const ongoingPill = (ongoing > 0 || ongoingOpen) && (
    <button
      onClick={onOpenOngoing}
      className={`no-drag flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium tabular-nums ${ongoingOpen ? "bg-selected text-text" : "bg-accent-soft text-accent hover:bg-[color-mix(in_srgb,var(--accent)_16%,transparent)]"}`}
      aria-pressed={ongoingOpen}
      title="Ce qui travaille en ce moment, sur tous tes appareils"
    >
      {ongoing > 0 && <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />}
      {ongoing > 0 ? `${ongoing} en cours` : "En cours"}
    </button>
  );

  // Un envoi attend ta décision : la pastille rouvre la fenêtre (elle s'ouvre d'elle-même quand il arrive).
  const sendsPill = sends.count > 0 && (
    <button
      onClick={sends.onOpen}
      className="no-drag flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] px-2.5 text-[12px] font-medium text-danger tabular-nums hover:bg-[color-mix(in_srgb,var(--danger)_18%,transparent)]"
      title="Ce que tes agents veulent envoyer en ton nom"
    >
      <span className="size-1.5 rounded-full bg-danger" aria-hidden="true" />
      {sends.count > 1 ? `${sends.count} envois à valider` : "1 envoi à valider"}
    </button>
  );
  // Le brief du matin a du neuf depuis ta dernière visite : la pastille ouvre la page Aujourd'hui.
  const todayPill = today.available && today.fresh && !today.open && (
    <button
      onClick={today.onOpen}
      className="no-drag flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-accent-soft px-2.5 text-[12px] font-medium text-accent hover:bg-[color-mix(in_srgb,var(--accent)_16%,transparent)]"
      title="Ton brief du jour"
    >
      <Sun size={13} aria-hidden="true" />
      Aujourd'hui
    </button>
  );
  const pills = (ongoingPill || sendsPill || todayPill) && (
    <div className="flex items-center justify-end gap-1.5">
      {todayPill}
      {sendsPill}
      {ongoingPill}
    </div>
  );

  // Le menu : les pages et les réglages, en bas à gauche (il monte), une feuille sur iPhone.
  const go = (action: () => void) => () => {
    setMain(false);
    action();
  };
  const mainMenu = main && (
    <Menu onClose={() => setMain(false)} className={compact ? "bottom-0 left-full ml-2 w-64" : "bottom-11 left-0 w-64"} label="Menu">
      {today.available && <MenuItem icon={Sun} label="Aujourd'hui" active={today.open} hint={today.count ? `${today.count} à voir` : undefined} onClick={go(today.onOpen)} />}
      {routines.available && (
        <MenuItem icon={AlarmClock} label="Routines" active={routines.open} hint={routines.alert ? `${routines.alert} à regarder` : routines.ideas ? `${routines.ideas} idée${routines.ideas > 1 ? "s" : ""}` : undefined} onClick={go(routines.onOpen)} />
      )}
      <MenuItem icon={FolderOpen} label="Documents" active={documentsOpen} onClick={go(onOpenDocuments)} />
      {props.brain?.available && <MenuItem icon={Brain} label="Cerveau" active={props.brain.open} onClick={go(props.brain.onOpen)} />}
      {props.projects?.available && <MenuItem icon={FolderGit2} label="Projets" active={props.projects.open} onClick={go(props.projects.onOpen)} />}
      <MenuItem icon={BookOpen} label="Savoir-faire" active={skillsOpen} onClick={go(onOpenSkills)} />
      <MenuItem icon={Plug} label="Applications connectées" onClick={go(onConnectApps)} />
      <MenuSeparator />
      <MenuItem icon={Settings2} label="Réglages" hint={isIOS ? undefined : "⌘,"} onClick={go(onOpenSettings)} />
    </Menu>
  );

  // « Nouveau » : en bas à droite sur Mac (le menu monte), une feuille sur iPhone.
  const newMenu = menu && (
    <Menu onClose={() => setMenu(false)} className={compact ? "bottom-0 left-full ml-2" : "right-0 bottom-11"} label="Nouveau">
      <MenuItem icon={SquarePen} label="Nouvelle conversation" hint={isIOS ? undefined : "⌘N"} onClick={() => (setMenu(false), onNewConversation())} />
      <MenuItem icon={Bot} label="Nouvel agent" onClick={() => (setMenu(false), onNewAgent())} />
      <MenuItem icon={Users} label="Nouveau groupe" onClick={() => (setMenu(false), onNewGroup())} />
      <MenuItem icon={LayoutGrid} label="Équipes prêtes…" onClick={() => (setMenu(false), onOpenTeams())} />
    </Menu>
  );

  // Les épinglés : Orion, l'agent maître, puis ce que tu as épinglé. Sur iPhone, ils défilent de côté.
  const strip = masterRow && (
    <div
      className="no-drag flex min-w-0 shrink-0 flex-wrap items-start gap-0.5 px-2 pb-1.5 phone:no-scrollbar phone:flex-1 phone:flex-nowrap phone:overflow-x-auto phone:pt-1"
      role="list"
      aria-label="Épinglés"
    >
      <PinnedItem row={masterRow} active={activeAgentId === MASTER_ID} {...props} />
      <span className="mx-1 mt-[18px] h-8 w-px shrink-0 bg-border" aria-hidden="true" />
      {pins.map((row) => (
        <PinnedItem key={row.key} row={row} active={isActive(row)} {...props} />
      ))}
      {pins.length === 0 && (
        <p className="mt-2.5 max-w-[170px] text-[12px] leading-snug text-faint">
          {isIOS ? "Appui long sur un agent ou un groupe pour l'épingler ici." : "Épingle un agent ou un groupe ici, depuis son menu « … »."}
        </p>
      )}
    </div>
  );

  if (compact) {
    return (
      <Rail
        master={masterRow}
        pins={pins}
        rows={unpinned}
        isActive={isActive}
        pills={{ ongoing, ongoingOpen, onOpenOngoing, sends, today }}
        initial={initial(name)}
        alert={routines.alert}
        mainOpen={main}
        newOpen={menu}
        onMain={() => setMain((m) => !m)}
        onNew={() => setMenu((m) => !m)}
        mainMenu={mainMenu}
        newMenu={newMenu}
        {...props}
      />
    );
  }

  return (
    <aside className={`relative flex ${fullWidth ? "w-full" : "w-[308px]"} shrink-0 flex-col bg-sidebar`}>
      {fullWidth ? (
        // iPhone : le bandeau en haut, et « En cours » à sa droite quand quelque chose travaille.
        <div className="safe-top flex shrink-0 items-start gap-1 pr-3 pb-1">
          {strip}
          {pills && <div className="shrink-0 pt-3">{pills}</div>}
        </div>
      ) : (
        <>
          {/* Mac : la ligne des feux de la fenêtre, avec « En cours » quand quelque chose travaille, et de quoi réduire la barre. */}
          <div className="drag safe-top flex h-[52px] shrink-0 items-center justify-end gap-1 px-3 pt-1">
            {pills}
            {onToggleCompact && (
              <button onClick={onToggleCompact} className="no-drag rounded-lg p-1.5 text-faint hover:bg-hover hover:text-text" aria-label="Réduire la barre latérale" title="Réduire la barre latérale (⌘B)">
                <PanelLeftClose size={16} />
              </button>
            )}
          </div>
          {strip}
        </>
      )}

      <nav className={`min-h-0 flex-1 overflow-y-auto px-2.5 ${glass ? "under-glass-bar" : "pb-3"}`} aria-label="Conversations">
        <ul className="space-y-0.5">
          {shown.map((row) => (
            <RowItem key={row.key} row={row} active={isActive(row)} {...props} />
          ))}
        </ul>
        {rows.length === 0 && shown.length === 0 && (
          <div className="px-4 pt-6 text-center text-[13px] text-muted">
            <p>Crée tes premiers agents : chacun a sa mission, et ils peuvent travailler ensemble.</p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <button onClick={onNewAgent} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3.5 py-1.5 font-medium text-text hover:bg-[color-mix(in_srgb,var(--surface)_92%,var(--text))]">
                <Plus size={14} /> Créer un agent
              </button>
              <button onClick={onOpenTeams} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3.5 py-1.5 font-medium text-text hover:bg-[color-mix(in_srgb,var(--surface)_92%,var(--text))]">
                <LayoutGrid size={14} /> Choisir une équipe prête
              </button>
            </div>
          </div>
        )}
      </nav>

      {glass ? (
        // La liste défile sous la barre native ; « Mettre à jour » flotte juste au-dessus.
        <div className="under-glass-bar pointer-events-none absolute inset-x-0 bottom-0 *:pointer-events-auto">
          <UpdateButton floating />
          {newMenu}
          {mainMenu}
        </div>
      ) : (
        <>
          <UpdateButton />
          {/* À gauche, le menu (comme celui de Claude Code) ; à droite, « Nouveau », seul bouton plein. */}
          <div className="safe-bottom flex items-center gap-2 px-3 pt-1.5 pb-3">
            <div className="relative min-w-0 flex-1">
              <button
                onClick={() => setMain((m) => !m)}
                className={`flex max-w-full items-center gap-2 rounded-full py-1 pr-2.5 pl-1 text-left hover:bg-hover ${main ? "bg-hover" : ""}`}
                aria-expanded={main}
                aria-label="Menu"
              >
                <span className="relative flex size-7 shrink-0 items-center justify-center rounded-full bg-button text-[12px] font-semibold text-button-text">
                  {initial(name)}
                  {routines.alert > 0 && <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-sidebar bg-danger" aria-label="Une routine à regarder" />}
                </span>
                <span className="min-w-0 truncate text-[13px] font-medium">{name || "Menu"}</span>
                <ChevronUp size={14} className={`shrink-0 text-faint transition-transform ${main ? "" : "rotate-180"}`} />
              </button>
              {mainMenu}
            </div>
            <div className="relative">
              <button
                onClick={() => setMenu((m) => !m)}
                className="flex size-9 items-center justify-center rounded-full bg-button text-button-text shadow-soft transition-transform hover:scale-105 active:scale-95"
                aria-label="Nouveau"
                aria-expanded={menu}
                title={isIOS ? undefined : "Nouveau"}
              >
                <Plus size={18} strokeWidth={2.2} />
              </button>
              {newMenu}
            </div>
          </div>
        </>
      )}
    </aside>
  );
}

type RailProps = Props & {
  master?: Row;
  pins: Row[];
  rows: Row[];
  isActive: (row: Row) => boolean;
  pills: { ongoing: number; ongoingOpen: boolean; onOpenOngoing: () => void; sends: Props["sends"]; today: Props["today"] };
  initial: string;
  alert: number;
  mainOpen: boolean;
  newOpen: boolean;
  onMain: () => void;
  onNew: () => void;
  mainMenu: ReactNode;
  newMenu: ReactNode;
};

/**
 * La barre réduite (Mac, ⌘B) : une colonne de 80 points sous les feux de la fenêtre. Orion, les épinglés puis les
 * conversations, en avatars seuls (le nom et l'aperçu au survol) ; « En cours », les envois et Aujourd'hui en pastilles ;
 * le menu et « Nouveau » en bas. Clic droit sur un avatar : ses options, à côté de la colonne.
 */
function Rail({ master, pins, rows, isActive, pills, initial, alert, mainOpen, newOpen, onMain, onNew, mainMenu, newMenu, ...props }: RailProps) {
  const [options, setOptions] = useState<{ row: Row; top: number } | null>(null);
  const aside = useRef<HTMLElement>(null);
  const { ongoing, ongoingOpen, onOpenOngoing, sends, today } = pills;
  const openOptions = (row: Row, target: HTMLElement) => {
    const box = aside.current?.getBoundingClientRect();
    setOptions({ row, top: target.getBoundingClientRect().top - (box?.top ?? 0) });
  };
  const item = (row: Row) => <RailItem key={row.key} row={row} active={isActive(row)} status={props.status} onOpen={() => (row.kind === "agent" ? props.onOpenAgent(row.agent) : props.onSelect(row.summary.id))} onOptions={(el) => openOptions(row, el)} />;

  return (
    <aside ref={aside} className="relative flex w-[80px] shrink-0 flex-col items-center bg-sidebar">
      {/* Les feux de la fenêtre. */}
      <div className="drag safe-top h-[52px] w-full shrink-0" />
      <button onClick={props.onToggleCompact} className="mb-1 rounded-lg p-1.5 text-faint hover:bg-hover hover:text-text" aria-label="Agrandir la barre latérale" title="Agrandir la barre latérale (⌘B)">
        <PanelLeftOpen size={16} />
      </button>
      {(today.available && today.fresh && !today.open) || sends.count > 0 || ongoing > 0 || ongoingOpen ? (
        <div className="mb-1 flex flex-col items-center gap-1">
          {today.available && today.fresh && !today.open && (
            <button onClick={today.onOpen} className="flex size-8 items-center justify-center rounded-full bg-accent-soft text-accent hover:bg-[color-mix(in_srgb,var(--accent)_16%,transparent)]" title="Ton brief du jour" aria-label="Aujourd'hui">
              <Sun size={15} />
            </button>
          )}
          {sends.count > 0 && (
            <button
              onClick={sends.onOpen}
              className="flex size-8 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] text-[12px] font-semibold text-danger tabular-nums"
              title={sends.count > 1 ? `${sends.count} envois à valider` : "1 envoi à valider"}
            >
              {sends.count}
            </button>
          )}
          {(ongoing > 0 || ongoingOpen) && (
            <button
              onClick={onOpenOngoing}
              className={`relative flex size-8 items-center justify-center rounded-full text-[12px] font-semibold tabular-nums ${ongoingOpen ? "bg-selected text-text" : "bg-accent-soft text-accent"}`}
              aria-pressed={ongoingOpen}
              title={ongoing > 0 ? `${ongoing} en cours, sur tous tes appareils` : "En cours"}
            >
              {ongoing > 0 ? ongoing : "·"}
              {ongoing > 0 && <span className="absolute top-0.5 right-0.5 size-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />}
            </button>
          )}
        </div>
      ) : null}

      <nav className="no-scrollbar min-h-0 w-full flex-1 overflow-y-auto px-2 pt-1 pb-2" aria-label="Conversations">
        <ul className="flex flex-col items-center gap-1">
          {master && item(master)}
          {pins.map(item)}
          {rows.length > 0 && <li className="my-1 h-px w-8 shrink-0 bg-border" aria-hidden="true" />}
          {rows.map(item)}
        </ul>
      </nav>

      {options && (
        <div className="absolute left-full ml-1" style={{ top: options.top }}>
          <RowMenu row={options.row} onClose={() => setOptions(null)} className="top-0 left-0" {...props} />
        </div>
      )}

      <UpdateButton compact />
      <div className="safe-bottom flex flex-col items-center gap-2 pt-1.5 pb-3">
        <div className="relative">
          <button onClick={onMain} className={`flex rounded-full p-1 hover:bg-hover ${mainOpen ? "bg-hover" : ""}`} aria-expanded={mainOpen} aria-label="Menu" title="Menu">
            <span className="relative flex size-7 items-center justify-center rounded-full bg-button text-[12px] font-semibold text-button-text">
              {initial}
              {alert > 0 && <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-sidebar bg-danger" aria-label="Une routine à regarder" />}
            </span>
          </button>
          {mainMenu}
        </div>
        <div className="relative">
          <button onClick={onNew} className="flex size-9 items-center justify-center rounded-full bg-button text-button-text shadow-soft transition-transform hover:scale-105 active:scale-95" aria-label="Nouveau" aria-expanded={newOpen} title="Nouveau">
            <Plus size={18} strokeWidth={2.2} />
          </button>
          {newMenu}
        </div>
      </div>
    </aside>
  );
}

/** Un avatar de la barre réduite : le nom et l'aperçu au survol, une bulle quand il travaille, l'état d'Orion en point. */
function RailItem({ row, active, status, onOpen, onOptions }: { row: Row; active: boolean; status: ConnectionStatus; onOpen: () => void; onOptions: (target: HTMLElement) => void }) {
  const agents = useAgents();
  const master = row.kind === "agent" && Boolean(row.agent.master);
  const summary = row.summary;
  const running = summary?.running;
  const preview = running ? "En train d'écrire…" : summary?.preview || (row.kind === "agent" ? row.agent.role || "Agent" : "");
  const dot = master && !running ? { ok: "bg-ok", checking: "bg-faint", error: "bg-danger", unconfigured: "bg-faint" }[status.state] : null;
  return (
    <li className="shrink-0">
      <button
        onClick={onOpen}
        onContextMenu={(e) => {
          e.preventDefault();
          onOptions(e.currentTarget);
        }}
        className={`relative flex size-[52px] items-center justify-center rounded-2xl ${active ? "bg-selected" : "hover:bg-hover"}`}
        aria-current={active ? "page" : undefined}
        aria-label={rowTitle(row)}
        title={`${rowTitle(row)}${preview ? ` · ${preview}` : ""} · clic droit : options`}
      >
        {master ? (
          <span className="flex rounded-full bg-[linear-gradient(135deg,var(--accent),var(--accent-2)_55%,var(--warm))] p-[2px]">
            <span className="flex rounded-full bg-sidebar p-[2px]">
              <AgentAvatar agent={row.agent} size={34} badge />
            </span>
          </span>
        ) : row.kind === "agent" ? (
          <AgentAvatar agent={row.agent} size={36} />
        ) : row.kind === "group" ? (
          <GroupAvatar agents={row.summary.agentIds.map((id) => agents.find((a) => a.id === id))} size={36} />
        ) : (
          <TopicAvatar size={36} />
        )}
        {running && (
          <span className="absolute top-1 right-0.5 flex h-[16px] items-center rounded-full bg-surface px-1 shadow-soft" aria-label="Au travail">
            <span className="typing scale-[0.6]">
              <i />
              <i />
              <i />
            </span>
          </span>
        )}
        {/* L'état d'Orion à gauche : son étoile est à droite. */}
        {dot && <span className={`absolute bottom-1.5 left-1.5 size-2.5 rounded-full border-2 border-sidebar ${dot}`} aria-hidden="true" />}
      </button>
    </li>
  );
}

/** Le prénom de l'utilisateur (Réglages, Profil), pour le bouton du menu. Relu à chaque ouverture du menu, et après une synchro. */
function useName(open: boolean): string {
  const [name, setName] = useState("");
  useEffect(() => {
    const read = () => void window.orion.preferences.get().then((p) => setName(p.name), () => {});
    read();
    return window.orion.onSync(read);
  }, [open]);
  return name;
}

/** L'initiale du prénom, pour le bouton du menu. */
function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "•";
}

/**
 * Une nouvelle version d'Orion est prête : sur le Mac, elle est déjà téléchargée (updates.ts) et s'installe en
 * redémarrant ; sur iPhone et iPad, elle attend dans TestFlight, que le bouton ouvre (apps/mobile/src/main/updates.ts).
 * `floating` : au-dessus de la barre native, la liste défile dessous ; il lui faut un fond plein.
 */
function UpdateButton({ floating, compact }: { floating?: boolean; compact?: boolean }) {
  const [update, setUpdate] = useState<UpdateStatus>({ state: "unsupported" });
  useEffect(() => {
    void window.orion.updates.status().then(setUpdate);
    return window.orion.onUpdate(setUpdate);
  }, []);
  if (update.state !== "ready") return null;
  if (compact) {
    return (
      <button
        onClick={() => void window.orion.updates.install()}
        className="mt-1 flex size-9 items-center justify-center rounded-full bg-accent text-accent-fg hover:opacity-90"
        aria-label={`Mettre à jour : Orion ${update.version}`}
        title={`Orion ${update.version} est prête : Orion redémarre sur la nouvelle version`}
      >
        <ArrowDownToLine size={16} />
      </button>
    );
  }
  return (
    <div className={floating ? "mx-3 rounded-2xl bg-sidebar shadow-pop" : "px-3 pt-1"}>
      <button
        onClick={() => void window.orion.updates.install()}
        className="flex w-full items-center gap-2.5 rounded-2xl bg-accent-soft py-1.5 pr-1.5 pl-3 text-left text-[13px] text-accent hover:bg-[color-mix(in_srgb,var(--accent)_16%,transparent)]"
        title={isIOS ? "Ouvre TestFlight, où la nouvelle version t'attend" : "Orion redémarre sur la nouvelle version"}
      >
        <ArrowDownToLine size={15} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate font-medium">{isIOS ? "Nouvelle version d'Orion" : `Orion ${update.version} est prête`}</span>
        <span className="shrink-0 rounded-full bg-accent px-3 py-1 text-[12px] font-semibold text-accent-fg">Mettre à jour</span>
      </button>
    </div>
  );
}

function rowTitle(row: Row): string {
  return row.kind === "agent" ? row.agent.name : row.summary.title;
}

/** Épinglé depuis : un agent, ou un groupe ou une conversation libre. Orion n'en a pas : il est toujours en tête. */
function pinDate(row: Row): number | undefined {
  if (row.kind === "thread") return undefined;
  return row.kind === "agent" ? row.agent.pinnedAt : row.summary.pinnedAt;
}

/**
 * Les fils (ticket #24) dans la liste : sous la ligne de leur agent, ou de leur conversation libre ; les autres (ceux
 * d'Orion ou d'un agent épinglé, en haut) à leur date. Les plus anciens d'abord, comme ils ont été ouverts.
 */
function withThreads(rows: Row[], conversations: ConversationSummary[]): Row[] {
  const threads = conversations.filter((c) => c.threadOf).sort((a, b) => a.createdAt - b.createdAt);
  if (threads.length === 0) return rows;
  const placed = new Set<string>();
  const under = (row: Row): Row[] => {
    const mine = threads.filter((t) =>
      row.kind === "agent" ? t.kind === "direct" && t.agentIds[0] === row.agent.id : row.kind === "free" && t.threadOf === row.summary.id,
    );
    for (const t of mine) placed.add(t.id);
    return mine.map((t) => ({ kind: "thread", key: t.id, summary: t, at: t.updatedAt, nested: true }));
  };
  const blocks = rows.map((row) => ({ at: row.at, rows: [row, ...under(row)] }));
  for (const t of threads) if (!placed.has(t.id)) blocks.push({ at: t.updatedAt, rows: [{ kind: "thread", key: t.id, summary: t, at: t.updatedAt, nested: false }] });
  return blocks.sort((a, b) => b.at - a.at).flatMap((b) => b.rows);
}

/**
 * Un épinglé du bandeau. Orion, l'agent maître, est plus grand, cerclé d'un halo, avec son étoile et son état dessous ;
 * les autres sont plus petits, sans halo. Une bulle « … » montre qu'il travaille. Ses actions : appui long (iOS) ou
 * clic droit (Mac).
 */
function PinnedItem({ row, active, ...props }: { row: Row; active: boolean } & Props) {
  const agents = useAgents();
  const [menu, setMenu] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const master = row.kind === "agent" && Boolean(row.agent.master);
  const running = row.summary?.running;
  useLongPress(button, isIOS ? () => setMenu(true) : null);
  const open = () => (row.kind === "agent" ? props.onOpenAgent(row.agent) : props.onSelect(row.summary.id));

  return (
    <div role="listitem" className="relative shrink-0">
      <button
        ref={button}
        onClick={open}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu(true);
        }}
        // Orion s'élargit si son état est long (« Injoignable »), au lieu de déborder.
        className={`no-callout flex flex-col items-center rounded-2xl px-1 pt-1 pb-1 ${master ? "min-w-[72px]" : "w-[58px]"} ${active ? "bg-selected" : "hover:bg-hover"}`}
        aria-current={active ? "page" : undefined}
        title={isIOS ? undefined : `${rowTitle(row)} · clic droit : options`}
      >
        <span className="relative flex">
          {master ? (
            <span className="flex rounded-full bg-[linear-gradient(135deg,var(--accent),var(--accent-2)_55%,var(--warm))] p-[2px]">
              <span className="flex rounded-full bg-sidebar p-[2px]">
                <AgentAvatar agent={row.agent} size={40} badge />
              </span>
            </span>
          ) : row.kind === "agent" ? (
            <AgentAvatar agent={row.agent} size={40} />
          ) : row.kind === "group" ? (
            <GroupAvatar agents={row.summary.agentIds.map((id) => agents.find((a) => a.id === id))} size={40} />
          ) : (
            <TopicAvatar size={40} />
          )}
          {running && !master && (
            <span className="absolute -top-1 -right-2.5 flex h-[18px] items-center rounded-full bg-surface px-1.5 shadow-soft" aria-label="Au travail">
              <span className="typing scale-75">
                <i />
                <i />
                <i />
              </span>
            </span>
          )}
        </span>
        <span className={`mt-0.5 max-w-full truncate text-[12px] leading-4 ${active ? "font-semibold" : "font-medium"}`}>{rowTitle(row)}</span>
        {master && <Status status={props.status} running={running} />}
      </button>
      {menu && <RowMenu row={row} onClose={() => setMenu(false)} className="top-full left-0 mt-1" {...props} />}
    </div>
  );
}

/**
 * Les actions d'une ligne ou d'un épinglé : nouvelle conversation, sa fiche, épingler ou détacher, supprimer. Sur un
 * agent, « Supprimer » supprime l'agent ; sa conversation seule se supprime depuis la conversation.
 */
function RowMenu({ row, onClose, className, ...props }: { row: Row; onClose: () => void; className?: string } & Props) {
  const master = row.kind === "agent" && Boolean(row.agent.master);
  const pinned = Boolean(pinDate(row));
  const act = (action: () => void) => () => {
    onClose();
    action();
  };
  const pin = () => (row.kind === "agent" ? props.onPinAgent(row.agent, !pinned) : props.onPinConversation(row.summary.id, !pinned));
  return (
    <Menu onClose={onClose} className={className} label={rowTitle(row)}>
      {row.kind === "agent" && (
        <>
          <MenuItem icon={MessageCirclePlus} label={`Nouvelle conversation avec ${row.agent.name}`} onClick={act(() => props.onNewAgentConversation(row.agent))} />
          <MenuItem icon={Pencil} label={`Gérer ${row.agent.name}`} onClick={act(() => props.onEditAgent(row.agent))} />
        </>
      )}
      {row.kind === "group" && <MenuItem icon={Pencil} label="Modifier le groupe" onClick={act(() => props.onEditGroup(row.summary.id))} />}
      {row.kind === "thread" && <MenuItem icon={X} label="Fermer le fil" onClick={act(() => removeRow(row, props))} />}
      {!master && row.kind !== "thread" && <MenuItem icon={pinned ? PinOff : Pin} label={pinned ? "Détacher du haut de la liste" : "Épingler en haut de la liste"} onClick={act(pin)} />}
      {!master && row.kind !== "thread" && (
        <>
          <MenuSeparator />
          <MenuItem icon={Trash2} danger label={row.kind === "agent" ? `Supprimer ${row.agent.name}` : "Supprimer la conversation"} onClick={act(() => removeRow(row, props))} />
        </>
      )}
    </Menu>
  );
}

/**
 * Supprimer une ligne : l'agent (qui demande lui-même confirmation), le groupe ou la conversation libre (et ses fils),
 * ou fermer un fil.
 */
function removeRow(row: Row, props: Props): void {
  if (row.kind === "agent") return props.onRemoveAgent(row.agent);
  if (row.kind === "thread") {
    if (confirm(`Fermer « ${row.summary.title} » ? Le fil est supprimé, sur tes autres appareils aussi.`)) props.onRemove(row.summary.id);
    return;
  }
  const threads = props.conversations.filter((c) => c.threadOf === row.summary.id).length;
  const along = threads > 1 ? ` Ses ${threads} fils aussi.` : threads === 1 ? " Son fil aussi." : "";
  if (confirm(`Supprimer « ${row.summary.title} » ?${along}`)) props.onRemove(row.summary.id);
}

/** iPhone : la ligne dont les actions sont sorties par un glissement. Une seule à la fois. */
let openRow: (() => void) | null = null;
/** Largeur de chaque action sortie par le glissement. */
const ACTION_W = 76;

function RowItem({ row, active, ...props }: { row: Row; active: boolean } & Props) {
  const agents = useAgents();
  const phone = usePhoneLayout();
  const [menu, setMenu] = useState(false);
  const summary = row.summary;
  const from = row.kind === "thread" ? props.conversations.find((c) => c.id === row.summary.threadOf) : undefined;
  const preview = summary?.running
    ? "En train d'écrire…"
    : summary?.preview || (row.kind === "agent" ? row.agent.role || "Agent" : from ? `Fil de « ${from.title} »` : "");
  const open = () => {
    if (row.kind === "agent") props.onOpenAgent(row.agent);
    else props.onSelect(row.summary.id);
  };

  // iPhone : glisser la ligne vers la gauche sort ses actions (Options, Supprimer), comme dans Mail ou Messages.
  const item = useRef<HTMLLIElement>(null);
  const slider = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const hideActions = useRef(0);
  const [swiped, setSwiped] = useState(false);
  const actionsWidth = 2 * ACTION_W;
  const slide = (x: number, animate: boolean) => {
    const el = slider.current;
    if (!el) return;
    const timing = animate && animated();
    el.style.transition = timing ? `transform ${DURATION}ms ${EASE}` : "";
    el.style.transform = x ? `translate3d(${x}px, 0, 0)` : "";
    // Rentrées, les actions sont cachées : sinon leur couleur se devine dans l'arrondi des coins de la ligne.
    window.clearTimeout(hideActions.current);
    if (x) actions.current?.style.setProperty("visibility", "visible");
    else hideActions.current = window.setTimeout(() => actions.current?.style.removeProperty("visibility"), timing ? DURATION : 0);
  };
  const close = useCallback(() => {
    slide(0, true);
    setSwiped(false);
  }, []);
  const reveal = () => {
    if (openRow !== close) openRow?.();
    openRow = close;
    slide(-actionsWidth, true);
    setSwiped(true);
  };
  // Actions sorties : toucher ailleurs les rentre.
  useEffect(() => {
    if (!swiped) return;
    const outside = (e: TouchEvent) => !item.current?.contains(e.target as Node) && close();
    document.addEventListener("touchstart", outside, { capture: true, passive: true });
    return () => document.removeEventListener("touchstart", outside, { capture: true });
  }, [swiped, close]);
  useEffect(
    () => () => {
      if (openRow === close) openRow = null;
    },
    [close],
  );
  useSwipe(
    slider,
    phone
      ? {
          axis: "x",
          claim: (delta) => swiped || delta < 0,
          move: (delta) => {
            const x = (swiped ? -actionsWidth : 0) + delta;
            slide(x > 0 ? x * 0.25 : -rubber(-x, actionsWidth), false);
          },
          end: (delta, velocity) => {
            const x = (swiped ? -actionsWidth : 0) + delta;
            if (velocity < -0.3 || (x < -actionsWidth / 2 && velocity <= 0.3)) reveal();
            else close();
          },
        }
      : null,
  );
  // Appui long : ses options, comme le menu contextuel d'iOS.
  useLongPress(
    slider,
    phone
      ? () => {
          close();
          setMenu(true);
        }
      : null,
  );

  return (
    <li ref={item} className="no-callout group relative phone:overflow-hidden phone:rounded-2xl">
      {phone && (
        <div ref={actions} className="invisible absolute inset-y-0 right-0 flex text-[12px] font-medium text-white" aria-hidden={!swiped}>
          <button
            onClick={() => (close(), setMenu(true))}
            tabIndex={swiped ? 0 : -1}
            className="flex flex-col items-center justify-center gap-1 bg-faint"
            style={{ width: ACTION_W }}
          >
            <MoreHorizontal size={18} />
            Options
          </button>
          <button onClick={() => (close(), removeRow(row, props))} tabIndex={swiped ? 0 : -1} className="flex flex-col items-center justify-center gap-1 bg-danger" style={{ width: ACTION_W }}>
            {row.kind === "thread" ? <X size={18} /> : <Trash2 size={18} />}
            {row.kind === "thread" ? "Fermer" : "Supprimer"}
          </button>
        </div>
      )}
      <div
        ref={slider}
        className="relative bg-sidebar"
        // Actions sorties : toucher la ligne les rentre, sans l'ouvrir.
        onClickCapture={(e) => {
          if (!swiped) return;
          e.preventDefault();
          e.stopPropagation();
          close();
        }}
      >
        <button
          onClick={open}
          className={`flex w-full items-center gap-3 rounded-2xl px-2.5 py-2 pr-9 text-left ios:pr-11 phone:pr-3 ${row.kind === "thread" && row.nested ? "py-1.5 pl-[30px]" : ""} ${active ? "bg-selected" : "hover:bg-hover"}`}
          aria-current={active ? "page" : undefined}
        >
          {row.kind === "agent" && <AgentAvatar agent={row.agent} size={40} />}
          {row.kind === "group" && <GroupAvatar agents={row.summary.agentIds.map((id) => agents.find((a) => a.id === id))} />}
          {row.kind === "free" && <TopicAvatar />}
          {row.kind === "thread" && <ThreadMark summary={row.summary} nested={row.nested} />}
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-2">
              <span className="truncate text-[14px] font-medium">{rowTitle(row)}</span>
              {summary && !summary.running && summary.preview && (
                <span className="ml-auto shrink-0 text-[11px] text-faint group-hover:invisible group-has-focus-visible:invisible">{shortTime(summary.updatedAt)}</span>
              )}
            </span>
            <span className={`block truncate text-[13px] ${summary?.running ? "text-accent" : "text-muted"}`}>{preview}</span>
          </span>
        </button>
        {/* iPhone : pas de « … » sur chaque ligne, les options sont au glissement et à l'appui long. */}
        {!phone && (
          <button
            onClick={() => setMenu((m) => !m)}
            className={`touch-target absolute top-1/2 right-2 -translate-y-1/2 rounded-lg p-1 text-muted hover:bg-hover hover:text-text ios:right-0.5 ${menu ? "" : "touch-show opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100"}`}
            aria-label="Plus d'actions"
          >
            <MoreHorizontal size={16} />
          </button>
        )}
      </div>
      {menu && <RowMenu row={row} onClose={() => setMenu(false)} className="top-12 right-1" {...props} />}
    </li>
  );
}

/**
 * Ce qui marque un fil dans la liste (ticket #24) : sous son agent, une petite branche ; à sa date, l'avatar de son
 * agent (ou d'une conversation libre) avec la branche en pastille.
 */
function ThreadMark({ summary, nested }: { summary: ConversationSummary; nested: boolean }) {
  const agents = useAgents();
  const agent = agents.find((a) => a.id === summary.agentIds[0]);
  if (nested) {
    return (
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-field text-muted" aria-hidden="true">
        <GitBranch size={13} />
      </span>
    );
  }
  return (
    <span className="relative flex shrink-0" aria-hidden="true">
      {agent ? <AgentAvatar agent={agent} size={40} /> : <TopicAvatar />}
      <span className="absolute -right-1 -bottom-1 flex size-[18px] items-center justify-center rounded-full border-2 border-sidebar bg-field text-muted">
        <GitBranch size={10} />
      </span>
    </span>
  );
}

function Status({ status, running }: { status: ConnectionStatus; running?: boolean }) {
  const view = running
    ? { dot: "bg-accent animate-pulse", label: "Au travail…" }
    : {
        ok: { dot: "bg-ok", label: "Prêt" },
        checking: { dot: "bg-faint animate-pulse", label: "Connexion…" },
        error: { dot: "bg-danger", label: "Injoignable" },
        unconfigured: { dot: "bg-faint", label: "À configurer" },
      }[status.state];
  return (
    <span className="flex items-center gap-1 text-[11px] leading-[14px] text-muted" title={status.state === "error" ? friendlyError(status.error) : undefined}>
      <span className={`size-1.5 rounded-full ${view.dot}`} />
      {view.label}
    </span>
  );
}
