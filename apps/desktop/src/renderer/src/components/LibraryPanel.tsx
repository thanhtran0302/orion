import {
  ArrowUpRight,
  CalendarDays,
  Check,
  Copy,
  Download,
  Ellipsis,
  FileImage,
  FolderOpen,
  Globe,
  LayoutGrid,
  ListChecks,
  Loader2,
  Mail,
  MapPin,
  MessageSquareText,
  Pin,
  PinOff,
  Search,
  ShoppingBag,
  User,
  X,
  type LucideIcon,
} from "lucide-react";
import { useContext, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { Library, LibraryItem, LibraryKind, LibraryOwner } from "@shared/library";
import { ofName } from "@shared/lessons";
import { fileName, hidePaths } from "@shared/paths";
import { weekStart } from "@shared/week";
import { useAgents } from "../lib/agents";
import { useDocuments } from "../lib/documents";
import { DURATION, animated } from "../lib/gestures";
import { isIOS, usePhoneLayout } from "../lib/platform";
import { DocumentViewer } from "./DocumentViewer";
import { kindOf } from "./Files";
import { Menu, MenuItem } from "./Menu";
import { ipcError, ModalClose } from "./Modal";

type Props = {
  owner: LibraryOwner;
  /** « Léa », « Orion » ; pour un groupe, absent. */
  name?: string;
  /** « Ouvrir la conversation à cet endroit » : la fiche se ferme, la conversation s'ouvre sur ce message. */
  onOpenAt?: (conversationId: string, messageId: string) => void;
};

type Filter = "all" | Exclude<LibraryKind, "view">;
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "Tout" },
  { id: "file", label: "Fichiers" },
  { id: "image", label: "Images" },
  { id: "link", label: "Liens" },
  { id: "document", label: "Documents" },
];

/** Les vues épinglées : ce qu'elles sont, en un mot, et leur icône. */
const VIEWS: Record<string, { label: string; icon: LucideIcon }> = {
  list: { label: "Liste", icon: ListChecks },
  form: { label: "Formulaire", icon: ListChecks },
  cards: { label: "Fiches", icon: LayoutGrid },
  mail: { label: "Mails", icon: Mail },
  draft: { label: "Brouillon", icon: Mail },
  agenda: { label: "Agenda", icon: CalendarDays },
  reminders: { label: "Rappels", icon: CalendarDays },
  research: { label: "Recherche", icon: Search },
  places: { label: "Lieux", icon: MapPin },
  trip: { label: "Voyage", icon: MapPin },
  order: { label: "Commande", icon: ShoppingBag },
  person: { label: "Fiche", icon: User },
  files: { label: "Fichiers", icon: FolderOpen },
  images: { label: "Images", icon: FileImage },
};

/** Au début, autant de lignes (hors épinglées) ; « Afficher la suite » en montre davantage. */
const PAGE = 150;

/** Sans casse ni accents, pour chercher. */
const fold = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** « aujourd'hui », « hier », « lun. », « 28 oct. » (et l'année, si ce n'est pas celle-ci). */
function dayLabel(at: number, now = Date.now()): string {
  const date = new Date(at);
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(new Date(now)) - start(date)) / 86_400_000);
  if (days <= 0) return "aujourd'hui";
  if (days === 1) return "hier";
  if (days < 7) return date.toLocaleDateString("fr-FR", { weekday: "short" });
  return date.toLocaleDateString("fr-FR", { day: "numeric", month: "short", ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
}

/** Ce qu'on montre d'un titre : jamais un chemin (le nom du fichier), ni le nom du moteur. */
const shownTitle = (item: LibraryItem) => (item.kind === "file" || item.kind === "image" ? fileName(item.title) : hidePaths(item.title)) || "Sans titre";

type RowState = { busy?: boolean; note?: string; error?: boolean; gone?: boolean };

/**
 * La bibliothèque d'un agent ou d'un groupe (ticket 48) : tout ce qu'il t'a donné, au même endroit. On filtre, on
 * cherche, on épingle ; chaque élément ramène à l'endroit de la conversation où il a été donné. Les gestes sont ceux de
 * la conversation : télécharger un fichier de l'agent (par son profil dédié), ouvrir un document, voir un lien.
 */
export function LibraryPanel({ owner, name, onOpenAt }: Props) {
  const ownerKey = JSON.stringify(owner);
  const agents = useAgents();
  const documents = useDocuments();
  const phone = usePhoneLayout();
  const closeModal = useContext(ModalClose);
  const group = "groupId" in owner;
  const [library, setLibrary] = useState<Library | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [limit, setLimit] = useState(PAGE);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [menu, setMenu] = useState<string | null>(null);
  const [big, setBig] = useState<LibraryItem | null>(null);
  const [viewing, setViewing] = useState<LibraryItem | null>(null);

  // La bibliothèque se calcule sur l'appareil : relue quand une épingle change, et un peu après ce qui la nourrit.
  useEffect(() => {
    const target = JSON.parse(ownerKey) as LibraryOwner;
    let alive = true;
    let timer = 0;
    const load = () =>
      void window.orion.library.list(target).then(
        (next) => alive && setLibrary(next),
        (e: unknown) => alive && setError(ipcError(e)),
      );
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 1500);
    };
    load();
    const offs = [window.orion.onLibrary(load), window.orion.onConversations(later), window.orion.onDocuments(later), window.orion.onViews(later)];
    return () => {
      alive = false;
      window.clearTimeout(timer);
      offs.forEach((off) => off());
    };
  }, [ownerKey]);

  // Une image en grand, un document ouvert : Échap ferme celui-là seulement, pas la fiche dessous.
  useEffect(() => {
    if (!big && !viewing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setBig(null);
      setViewing(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [big, viewing]);

  const items = useMemo(() => library?.items ?? [], [library]);
  const pins = useMemo(() => new Set(library?.pins ?? []), [library]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const i of items) c[i.kind] = (c[i.kind] ?? 0) + 1;
    return c;
  }, [items]);
  const active: Filter = filter === "all" || counts[filter] ? filter : "all";
  const needle = fold(query.trim());
  const shown = useMemo(
    () =>
      items.filter(
        (i) =>
          (active === "all" || i.kind === active) &&
          (!needle || fold(`${shownTitle(i)} ${i.site ?? ""} ${i.conversationTitle ?? ""}`).includes(needle)),
      ),
    [items, active, needle],
  );

  const nameOf = (agentId?: string) => agents.find((a) => a.id === agentId)?.name;
  const setRow = (key: string, state: RowState | null) =>
    setRows((r) => {
      const next = { ...r };
      if (state) next[key] = { ...r[key], ...state };
      else delete next[key];
      return next;
    });

  const openAt = (item: LibraryItem) => {
    if (!onOpenAt) return;
    setMenu(null);
    closeModal?.();
    // Sur iPhone, la feuille descend d'abord ; puis la conversation arrive.
    window.setTimeout(() => onOpenAt(item.conversationId, item.messageId), phone && closeModal && animated() ? DURATION : 0);
  };

  const download = (item: LibraryItem) => {
    if (!item.path || rows[item.key]?.busy) return;
    setRow(item.key, { busy: true, note: undefined, error: false });
    window.orion.files.download(item.path, item.profile).then(
      ({ saved }) => setRow(item.key, { busy: false, note: saved ? `Dans tes Téléchargements${saved !== fileName(item.path ?? "") ? ` : ${saved}` : ""}` : undefined }),
      (e: unknown) => {
        const message = ipcError(e);
        const agent = nameOf(item.by) ?? name;
        // L'ordinateur de l'agent a été nettoyé : la ligne passe en gris.
        if (/n'existe plus/.test(message)) setRow(item.key, { busy: false, gone: true, error: true, note: `Ce fichier n'existe plus sur l'ordinateur ${agent ? ofName(agent) : "de l'agent"}.` });
        else setRow(item.key, { busy: false, error: true, note: message });
      },
    );
  };

  /** Le geste principal : télécharger, ouvrir, voir, ou l'image en grand. */
  const main = (item: LibraryItem) => {
    if (item.kind === "view") return openAt(item);
    if (item.kind === "document") return item.documentId && documents.list.some((d) => d.id === item.documentId) ? setViewing(item) : setRow(item.key, { error: true, note: "Ce document n'est plus dans tes documents." });
    if (item.kind === "image" && item.url) return setBig(item);
    if (item.kind === "link" && item.url) return void window.open(item.url, "_blank", "noopener");
    download(item);
  };

  const pin = (item: LibraryItem, pinned: boolean) => {
    setMenu(null);
    setLibrary((l) => l && { ...l, pins: pinned ? [...l.pins, item.key] : l.pins.filter((k) => k !== item.key) });
    window.orion.library.pin(JSON.parse(ownerKey) as LibraryOwner, item.key, pinned).catch((e: unknown) => {
      setError(ipcError(e));
      void window.orion.library.list(JSON.parse(ownerKey) as LibraryOwner).then(setLibrary, () => {});
    });
  };

  const copy = (item: LibraryItem) => {
    setMenu(null);
    if (!item.url) return;
    void window.orion.copy(item.url).then(() => {
      setRow(item.key, { note: "Lien copié", error: false });
      window.setTimeout(() => setRow(item.key, { note: undefined }), 2000);
    });
  };

  /** Sous le nom : le genre, qui l'a donné (dans un groupe), la conversation, la date. */
  const subtitle = (item: LibraryItem): string => {
    const by = group && item.by ? `par ${nameOf(item.by) ?? "un agent"}` : undefined;
    // Dans un groupe, tout vient de la même conversation : son titre n'apprend rien.
    const where = item.conversationTitle && !group ? `« ${item.conversationTitle} »` : undefined;
    // Une adresse donnée nue a pour nom son site : il n'est pas répété dessous.
    const site = item.site && item.site !== item.title ? item.site : undefined;
    const when = dayLabel(item.at);
    switch (item.kind) {
      case "file": {
        const label = kindOf(item.path ?? item.title).label;
        return [label === "Document PDF" ? "PDF" : label, by, where, when].filter(Boolean).join(" · ");
      }
      case "image":
        return [site ?? "Image", by, where, when].filter(Boolean).join(" · ");
      case "link":
        return [site ?? "Lien", item.count > 1 ? `${item.count} fois` : undefined, by, when].filter(Boolean).join(" · ");
      case "document":
        return [item.by ? (group ? `Document · ${by}` : "Document") : "Envoyé par toi", where, when].filter(Boolean).join(" · ");
      case "view":
        return [VIEWS[item.viewType ?? ""]?.label ?? "Vue", where ? `épinglée dans ${where}` : "épinglée dans la conversation", by].filter(Boolean).join(" · ");
    }
  };

  // Les épinglés en haut (et les vues épinglées dans les conversations), puis par date, le plus récent d'abord.
  const now = Date.now();
  const week = weekStart(now);
  const month = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime();
  const top = shown.filter((i) => i.kind === "view" || pins.has(i.key));
  const rest = shown.filter((i) => i.kind !== "view" && !pins.has(i.key));
  const visible = rest.slice(0, limit);
  const sections: [string, LibraryItem[]][] = [
    ["Épinglés", top],
    ["Cette semaine", visible.filter((i) => i.at >= week)],
    ["Ce mois-ci", visible.filter((i) => i.at >= month && i.at < week)],
    ["Avant", visible.filter((i) => i.at < Math.min(week, month))],
  ];
  const viewed = viewing?.documentId ? documents.list.find((d) => d.id === viewing.documentId) : undefined;
  const who = name ?? "Le groupe";

  return (
    <div className="mt-3">
      <div className="sticky top-0 z-[1] -mx-6 space-y-2.5 bg-surface px-6 pt-1 pb-2.5 phone:-mx-5 phone:px-5">
        <div className="relative">
          <Search size={14} className="absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(PAGE);
            }}
            placeholder="Chercher un fichier, un lien, un document…"
            aria-label="Chercher dans la bibliothèque"
            className="selectable w-full rounded-xl border border-border bg-surface py-2 pr-8 pl-8 text-[13px] outline-none placeholder:text-faint focus:border-accent phone:text-[16px]"
          />
          {query && (
            <button onClick={() => setQuery("")} className="touch-target absolute top-1/2 right-1.5 -translate-y-1/2 rounded-full p-1 text-faint hover:text-text" aria-label="Effacer la recherche">
              <X size={13} />
            </button>
          )}
        </div>
        {items.length > 0 && (
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto" role="radiogroup" aria-label="Filtrer">
            {FILTERS.filter((f) => f.id === "all" || counts[f.id]).map((f) => (
              <button
                key={f.id}
                role="radio"
                aria-checked={active === f.id}
                onClick={() => {
                  setFilter(f.id);
                  setLimit(PAGE);
                }}
                className={`shrink-0 rounded-full border px-3 py-1 text-[12px] font-medium ${active === f.id ? "border-transparent bg-button text-button-text" : "border-border bg-surface text-muted hover:text-text"}`}
              >
                {f.label}
                {f.id !== "all" && <span className="ml-1 tabular-nums opacity-70">{counts[f.id]}</span>}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}

      {!library ? (
        <p className="flex items-center gap-2 py-8 text-[13px] text-muted">
          <Loader2 size={14} className="animate-spin" /> Un instant…
        </p>
      ) : items.length === 0 ? (
        <p className="py-8 text-center text-[13px] leading-relaxed text-muted">
          {who} ne t'a encore donné ni fichier, ni lien. Tout ce qui te sera donné dans {group ? "cette conversation" : "vos conversations"} se rangera ici.
        </p>
      ) : shown.length === 0 ? (
        <p className="py-8 text-center text-[13px] text-muted">{needle ? `Rien ne correspond à « ${query.trim()} ».` : "Rien ici pour l'instant."}</p>
      ) : (
        <>
          {sections.map(([label, list]) =>
            list.length === 0 ? null : (
              <section key={label} className="mt-3">
                <h3 className="section-label px-1 text-faint">{label}</h3>
                <ul className="mt-1.5 divide-y divide-border rounded-2xl border border-border bg-surface">
                  {list.map((item) => (
                    <Row
                      key={item.key}
                      item={item}
                      title={shownTitle(item)}
                      subtitle={subtitle(item)}
                      state={rows[item.key]}
                      pinned={pins.has(item.key)}
                      menuOpen={menu === item.key}
                      onMain={() => main(item)}
                      onMenu={(open) => setMenu(open ? item.key : null)}
                      onPin={item.kind === "view" ? undefined : (pinned) => pin(item, pinned)}
                      onOpenAt={onOpenAt ? () => openAt(item) : undefined}
                      onCopy={item.kind === "link" ? () => copy(item) : undefined}
                    />
                  ))}
                </ul>
              </section>
            ),
          )}
          {rest.length > limit && (
            <button onClick={() => setLimit((l) => l + PAGE)} className="mt-3 w-full rounded-full border border-border py-2 text-[13px] font-medium text-muted hover:bg-hover hover:text-text">
              Afficher la suite
            </button>
          )}
        </>
      )}

      {big?.url &&
        createPortal(
          <button type="button" onClick={() => setBig(null)} className="no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6" aria-label="Fermer l'image">
            <img src={big.url} alt={shownTitle(big)} referrerPolicy="no-referrer" className="max-h-full max-w-full rounded-xl object-contain" />
          </button>,
          document.body,
        )}
      {/* L'aperçu de la page Documents, par-dessus la fiche (rendu à la fin de la page : au-dessus d'elle). */}
      {viewing &&
        viewed &&
        createPortal(
          <DocumentViewer
            key={viewed.id}
            doc={viewed}
            onClose={() => setViewing(null)}
            source={onOpenAt && viewing.conversationTitle ? { title: viewing.conversationTitle, open: () => (setViewing(null), openAt(viewing)) } : undefined}
          />,
          document.body,
        )}
    </div>
  );
}

type RowProps = {
  item: LibraryItem;
  title: string;
  subtitle: string;
  state?: RowState;
  pinned: boolean;
  menuOpen: boolean;
  onMain: () => void;
  onMenu: (open: boolean) => void;
  onPin?: (pinned: boolean) => void;
  onOpenAt?: () => void;
  onCopy?: () => void;
};

/** Une ligne : l'icône (ou la vignette d'une image), le nom, et dessous le genre, la conversation et la date. */
function Row({ item, title, subtitle, state, pinned, menuOpen, onMain, onMenu, onPin, onOpenAt, onCopy }: RowProps) {
  const [thumbFailed, setThumbFailed] = useState(false);
  const Icon: LucideIcon =
    item.kind === "link" ? Globe : item.kind === "view" ? (VIEWS[item.viewType ?? ""]?.icon ?? LayoutGrid) : item.kind === "image" ? FileImage : kindOf(item.path ?? item.title).icon;
  const action =
    item.kind === "document" ? "Ouvrir" : item.kind === "link" ? "Voir" : item.kind === "view" ? "Ouvrir la conversation" : item.kind === "image" && item.url ? "Voir en grand" : "Télécharger";
  const ActionIcon = item.kind === "document" ? FolderOpen : item.kind === "link" ? ArrowUpRight : item.kind === "view" ? MessageSquareText : item.kind === "image" && item.url ? ArrowUpRight : Download;
  return (
    <li className={`group/row relative flex items-center gap-1 pr-1.5 first:rounded-t-2xl last:rounded-b-2xl hover:bg-hover ${state?.gone ? "opacity-50" : ""}`}>
      <button onClick={onMain} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-3 text-left" aria-label={`${action} : ${title}`} title={action}>
        {item.kind === "image" && item.url && !thumbFailed ? (
          <img src={item.url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setThumbFailed(true)} className="size-10 shrink-0 rounded-xl border border-border bg-field object-cover" />
        ) : (
          <span className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${item.kind === "view" ? "bg-warm-soft text-warm" : "bg-accent-soft text-accent"}`}>
            <Icon size={18} />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium">{title}</span>
          <span className={`block truncate text-[12px] ${state?.error ? "text-danger" : state?.note ? "text-ok" : "text-muted"}`}>{state?.note ?? subtitle}</span>
        </span>
        <span className="flex shrink-0 items-center text-faint">
          {state?.busy ? <Loader2 size={15} className="animate-spin" /> : state?.note && !state.error ? <Check size={15} className="text-ok" /> : <ActionIcon size={15} className="opacity-0 group-hover/row:opacity-100 ios:hidden" />}
        </span>
      </button>
      {onPin && (
        <button
          onClick={() => onPin(!pinned)}
          className={`touch-target shrink-0 rounded-full p-1.5 hover:bg-hover hover:text-text focus:opacity-100 ios:hidden ${pinned ? "text-accent" : "text-faint opacity-0 group-hover/row:opacity-100"}`}
          aria-label={pinned ? `Désépingler ${title}` : `Épingler ${title}`}
          title={pinned ? "Désépingler" : "Épingler"}
        >
          <Pin size={15} className={pinned ? "fill-current" : ""} />
        </button>
      )}
      <button
        // Ouvert : le menu se ferme au clic à côté (Menu) ; sans ceci, ce même clic le rouvrirait.
        onMouseDown={(e) => menuOpen && e.stopPropagation()}
        onClick={() => onMenu(!menuOpen)}
        className={`touch-target touch-show shrink-0 rounded-full p-1.5 text-faint hover:bg-hover hover:text-text focus:opacity-100 ${menuOpen ? "opacity-100" : "opacity-0 group-hover/row:opacity-100"}`}
        aria-label={`Plus d'actions : ${title}`}
        aria-expanded={menuOpen}
      >
        <Ellipsis size={16} />
      </button>
      {menuOpen && (
        <Menu onClose={() => onMenu(false)} className="top-11 right-1.5" label={title}>
          {onOpenAt && <MenuItem icon={MessageSquareText} label="Ouvrir la conversation à cet endroit" onClick={onOpenAt} />}
          {onPin && <MenuItem icon={pinned ? PinOff : Pin} label={pinned ? "Désépingler" : "Épingler"} onClick={() => onPin(!pinned)} />}
          {onCopy && <MenuItem icon={Copy} label="Copier le lien" onClick={onCopy} />}
          {isIOS && <MenuItem icon={ActionIcon} label={action} onClick={() => (onMenu(false), onMain())} />}
        </Menu>
      )}
    </li>
  );
}
