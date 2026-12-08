import {
  AlarmClock, BarChart3, Bell, BookOpen, Briefcase, Calendar, CalendarDays, Car, Check, CheckSquare, ChevronRight, Clock, Cloud, CloudRain, CloudSun, Coffee, Copy,
  CreditCard, Dumbbell, File, FileText, Flag, FolderOpen, Gift, Globe, GraduationCap, Heart, Home, Image, Info, LayoutGrid, LineChart, ListChecks, Mail, MapPin,
  Maximize2, MessageSquare, MoreHorizontal, Music, Navigation, Package, PieChart, Pin, PinOff, Plane, Plug, Receipt, Search, ShoppingCart, Sparkles, Star, Sun,
  Thermometer, Ticket, Train, TrendingDown, TrendingUp, Trophy, User, Users, Utensils, Wallet, Wind, type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { copy as copyText } from "../../lib/copy";
import { Menu, MenuItem } from "../Menu";
import { Modal } from "../Modal";
import { usePhoneLayout } from "../../lib/platform";

/** Les icônes qu'une vue peut demander (`icon` d'une vue composée) : une liste fermée, celles de l'app. */
export const ICONS: Record<string, LucideIcon> = {
  "alarm-clock": AlarmClock, "bar-chart": BarChart3, bell: Bell, book: BookOpen, briefcase: Briefcase, calendar: Calendar, "calendar-days": CalendarDays, car: Car,
  check: Check, "check-square": CheckSquare, clock: Clock, cloud: Cloud, "cloud-rain": CloudRain, "cloud-sun": CloudSun, coffee: Coffee, "credit-card": CreditCard,
  dumbbell: Dumbbell, file: File, "file-text": FileText, flag: Flag, folder: FolderOpen, gift: Gift, globe: Globe, "graduation-cap": GraduationCap, heart: Heart,
  home: Home, house: Home, image: Image, info: Info, grid: LayoutGrid, "line-chart": LineChart, "list-checks": ListChecks, mail: Mail, "map-pin": MapPin,
  message: MessageSquare, music: Music, navigation: Navigation, package: Package, "pie-chart": PieChart, plane: Plane, plug: Plug, receipt: Receipt, search: Search,
  "shopping-cart": ShoppingCart, sparkles: Sparkles, star: Star, sun: Sun, thermometer: Thermometer, ticket: Ticket, train: Train, "trending-down": TrendingDown,
  "trending-up": TrendingUp, trophy: Trophy, user: User, users: Users, utensils: Utensils, wallet: Wallet, wind: Wind, euro: Wallet, weather: CloudSun,
};
export const iconFor = (name: unknown, fallback: LucideIcon = Sparkles): LucideIcon => (typeof name === "string" && ICONS[name.toLowerCase()]) || fallback;

/** Les tons des badges et des chiffres, ceux des fiches (Cards.tsx). */
export const TONE_CLASS: Record<string, string> = {
  good: "bg-[color-mix(in_srgb,var(--ok)_14%,transparent)] text-ok",
  warn: "bg-warm-soft text-warm",
  bad: "bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] text-danger",
  info: "bg-accent-soft text-accent",
  accent: "bg-accent-soft text-accent",
  neutral: "bg-field text-muted",
};
export const TONE_TEXT: Record<string, string> = { good: "text-ok", warn: "text-warm", bad: "text-danger", info: "text-accent", accent: "text-accent" };

export function Badge({ text, tone }: { text: string; tone?: string }) {
  return <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-medium whitespace-nowrap ${TONE_CLASS[tone ?? "neutral"] ?? TONE_CLASS.neutral}`}>{text}</span>;
}

export function Action({ icon: Icon, children, onClick, primary, disabled, title }: { icon?: LucideIcon; children?: ReactNode; onClick: () => void; primary?: boolean; disabled?: boolean; title?: string }) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors disabled:opacity-40 ${
        primary ? "bg-button text-button-text hover:opacity-90" : "border border-border hover:bg-hover"
      }`}
    >
      {Icon && <Icon size={14} />}
      {children}
    </button>
  );
}

const DAYS = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];
const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
/** Une date écrite par l'agent (`2026-11-13`, `2026-11-13T14:00`), à l'heure de l'agent, sans conversion de fuseau. */
export function parts(iso: string | undefined): { date: Date; time?: string } | null {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(iso) : null;
  if (!m) return null;
  return { date: new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)), ...(m[4] ? { time: `${Number(m[4])}:${m[5]}` } : {}) };
}
export function dayLabel(iso: string | undefined, withWeekday = true): string {
  const p = parts(iso);
  if (!p) return iso ?? "";
  const today = new Date();
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((start(p.date) - start(today)) / 86_400_000);
  if (diff === 0) return "aujourd'hui";
  if (diff === 1) return "demain";
  if (diff === -1) return "hier";
  return `${withWeekday ? DAYS[p.date.getDay()] + " " : ""}${p.date.getDate()} ${MONTHS[p.date.getMonth()]}${p.date.getFullYear() !== today.getFullYear() ? ` ${p.date.getFullYear()}` : ""}`;
}
export const whenLabel = (iso: string | undefined) => {
  const p = parts(iso);
  if (!p) return iso ?? "";
  return p.time ? `${dayLabel(iso)}, ${p.time.replace(":", " h ")}`.replace(/ h 00$/, " h") : dayLabel(iso);
};
/** Une échéance : orange le jour même, rouge une fois passée. */
export function dueTone(iso: string | undefined): string {
  const p = parts(iso);
  if (!p) return "text-muted";
  const today = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()).getTime();
  const day = new Date(p.date.getFullYear(), p.date.getMonth(), p.date.getDate()).getTime();
  return day < today ? "text-danger" : day === today ? "text-warm" : "text-muted";
}
export const hostOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
};

/**
 * Le cadre commun des vues : l'icône, le titre, un résumé court, « Ouvrir en grand », et le menu (Épingler, Copier en
 * texte). `children` reçoit `large` : la vue dans le fil (false) ou en grand (true).
 */
export function Frame({
  icon: Icon,
  title,
  summary,
  children,
  text,
  pinned,
  onPin,
  canExpand = true,
  footer,
  more,
}: {
  icon: LucideIcon;
  title: string;
  summary?: string;
  children: (large: boolean) => ReactNode;
  /** La vue en texte, pour « Copier en texte ». */
  text?: () => string;
  pinned?: boolean;
  /** Absent : la vue n'est pas encore une fiche (serveur ancien, bloc pas encore rangé), elle ne s'épingle pas. */
  onPin?: (pinned: boolean) => void;
  canExpand?: boolean;
  /** Sous la vue, dans le fil comme en grand. */
  footer?: ReactNode;
  /** D'autres choix du menu « … » (Annuler le dernier changement d'un agent). */
  more?: { icon: LucideIcon; label: string; onClick: () => void }[];
}) {
  const [menu, setMenu] = useState(false);
  const [large, setLarge] = useState(false);
  const [copied, setCopied] = useState(false);
  const phone = usePhoneLayout();
  const copy = () => {
    if (!text) return;
    void copyText(text()).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="view not-prose my-3 overflow-hidden rounded-2xl border border-border bg-surface">
      <div className="flex items-center gap-2.5 border-b border-border px-3.5 py-2.5">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
          <Icon size={15} />
        </span>
        <p className="display line-clamp-2 min-w-0 flex-1 text-[19px] leading-tight">{title || "Sans titre"}</p>
        {summary && <span className="section-label shrink-0">{summary}</span>}
        {pinned && <Pin size={13} className="shrink-0 text-faint" aria-label="Épinglée" />}
        {canExpand && (
          <button type="button" onClick={() => setLarge(true)} aria-label="Ouvrir en grand" title="Ouvrir en grand" className="rounded-lg p-1.5 text-muted hover:bg-hover">
            <Maximize2 size={14} />
          </button>
        )}
        {(onPin || text || !!more?.length) && (
          <div className="relative">
            <button type="button" onClick={() => setMenu(true)} aria-label="Options de la vue" className="rounded-lg p-1.5 text-muted hover:bg-hover">
              <MoreHorizontal size={15} />
            </button>
            {menu && (
              <Menu onClose={() => setMenu(false)} className={phone ? "" : "top-8 right-0 w-72"} label={title || "La vue"}>
                {onPin && <MenuItem icon={pinned ? PinOff : Pin} label={pinned ? "Désépingler" : "Épingler en haut de la conversation"} onClick={() => (setMenu(false), onPin(!pinned))} />}
                {canExpand && <MenuItem icon={Maximize2} label="Ouvrir en grand" onClick={() => (setMenu(false), setLarge(true))} />}
                {text && <MenuItem icon={Copy} label={copied ? "Copié" : "Copier en texte"} onClick={() => (setMenu(false), copy())} />}
                {more?.map((m) => <MenuItem key={m.label} icon={m.icon} label={m.label} onClick={() => (setMenu(false), m.onClick())} />)}
              </Menu>
            )}
          </div>
        )}
      </div>
      <div className="px-3.5 py-3">{children(false)}</div>
      {footer && <div className="border-t border-border px-3.5 py-2.5">{footer}</div>}
      {large && (
        <Modal title={title || "La vue"} subtitle={summary} onClose={() => setLarge(false)} width="max-w-3xl">
          <div className="max-h-[75vh] overflow-y-auto pb-2">{children(true)}</div>
          {footer && <div className="mt-1 border-t border-border pt-2.5">{footer}</div>}
        </Modal>
      )}
    </div>
  );
}

/** La case d'une vue (liste, rappels) : un rond vide à faire, une étoile qui s'allume une fois fait. */
export function StarCheck({ done, size = 18 }: { done: boolean; size?: number }) {
  if (!done) return <span className="block shrink-0 rounded-full border-[1.5px] border-current" style={{ width: size, height: size }} aria-hidden="true" />;
  return (
    <svg width={size + 3} height={size + 3} viewBox="0 0 24 24" aria-hidden="true" className="star-on shrink-0 text-star">
      <path d="M12 1.5C12.9 8.2 15.8 11.1 22.5 12C15.8 12.9 12.9 15.8 12 22.5C11.1 15.8 8.2 12.9 1.5 12C8.2 11.1 11.1 8.2 12 1.5Z" fill="currentColor" />
    </svg>
  );
}

/** Une ligne discrète sous une réponse : « Liste mise à jour · Courses », qui ouvre la vue. */
export function UpdateLine({ icon: Icon, text, onOpen }: { icon: LucideIcon; text: string; onOpen?: () => void }) {
  return (
    <button type="button" onClick={onOpen} disabled={!onOpen} className="not-prose my-2 flex items-center gap-2 rounded-full border border-border px-3 py-1.5 text-[13px] text-muted enabled:hover:bg-hover">
      <Icon size={14} className="text-accent" />
      {text}
      {onOpen && <ChevronRight size={14} />}
    </button>
  );
}
