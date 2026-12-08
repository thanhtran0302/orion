import { Check, Copy, Maximize2, Minus, Plus, X } from "lucide-react";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { numericColumns, tableHtml, tableTsv, type TableCell } from "@shared/copy";
import { useAgent } from "../lib/agents";
import { remember, remembered } from "../lib/brief";
import { copy } from "../lib/copy";
import { haptic } from "../lib/gestures";
import { useHideNativeBar } from "../lib/nativeBar";
import { isIOS, usePhoneLayout } from "../lib/platform";
import { MessageContext } from "../lib/screen";

/**
 * Les tableaux (ticket 47) : un tableau large défile de côté (ses colonnes gardent leur largeur, un léger fondu au bord
 * droit dit qu'il y a une suite), et deux petits boutons en haut à droite, au survol sur Mac, après un toucher sur
 * iPhone : « Ouvrir en grand » et « Copier le tableau ». Les mêmes sur les tableaux des réponses et des vues composées.
 */

/** Un tableau tel qu'il est affiché : la ligne des noms de colonnes, puis les lignes. */
export type TableData = { head: string[]; rows: TableCell[][] };

const COPIED = "Copié. Colle-le dans Numbers, Excel ou Google Sheets.";

/**
 * Ce que le tableau affiche, case par case : une pastille de fichier donne le nom du fichier, une @mention le prénom ;
 * le lien http(s) d'une case est gardé pour le HTML.
 */
export function readTable(table: HTMLTableElement): TableData {
  const text = (cell: HTMLTableCellElement) => (cell.textContent ?? "").replace(/\s+/g, " ").trim();
  const cell = (c: HTMLTableCellElement): TableCell => {
    const href = c.querySelector("a[href]")?.getAttribute("href") ?? "";
    return { text: text(c), ...(/^https?:\/\//i.test(href) ? { href } : {}) };
  };
  const head = table.tHead?.rows[0] ? [...table.tHead.rows[0].cells].map(text) : [];
  const rows = [...table.tBodies].flatMap((body) => [...body.rows]).map((row) => [...row.cells].map(cell));
  return { head, rows };
}

/** Les colonnes faites de nombres s'alignent à droite, en chiffres de même largeur (`data-num`, styles.css). */
function useNumericColumns(frame: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const table = frame.current?.querySelector("table");
    if (!table) return;
    const numeric = numericColumns(readTable(table).rows.map((r) => r.map((c) => c.text)));
    for (const row of table.rows) [...row.cells].forEach((c, i) => c.toggleAttribute("data-num", numeric[i] === true));
  });
}

/** Le titre d'un tableau ouvert en grand : le dernier titre (h1 à h3) avant lui dans la réponse, sinon `fallback`. */
function titleOf(el: HTMLElement | null, fallback: string): string {
  for (let node = el?.previousElementSibling; node; node = node.previousElementSibling) {
    if (/^H[1-3]$/.test(node.tagName) && node.textContent?.trim()) return node.textContent.trim();
  }
  return fallback;
}

/** « Tableau de Léa », « Tableau d'Orion ». */
export const tableOf = (name: string | undefined) => (name ? `Tableau ${/^[aeiouyéèêh]/i.test(name) ? "d'" : "de "}${name}` : "Tableau");

/** Un tableau d'une réponse (Markdown) : dans son cadre arrondi, avec ses outils. */
export function MarkdownTable({ children }: { children?: ReactNode }) {
  const message = useContext(MessageContext);
  const agent = useAgent(message?.agentId);
  return (
    <TableTools frame="md-table" title={tableOf(message ? (agent?.name ?? "Orion") : undefined)}>
      <table>{children}</table>
    </TableTools>
  );
}

/**
 * Le cadre d'un tableau et ses outils. `children` : le tableau (`<table>`), dessiné dans le fil puis, en grand, dans
 * `TableDialog`. `read` : ses lignes (par défaut, ce qui est affiché) ; `title` : son titre s'il n'en a pas dans la réponse.
 */
export function TableTools({ children, title, frame, read = readTable }: { children: ReactNode; title: string; frame: string; read?: (table: HTMLTableElement) => TableData }) {
  const wrap = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useNumericColumns(scroller);

  // Une suite à droite : le fondu au bord (`table-more`).
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const update = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, []);

  // iPhone : les boutons s'en vont quand on fait défiler la conversation (pas le tableau lui-même).
  useEffect(() => {
    if (!shown) return;
    const hide = (e: Event) => e.target !== scroller.current && setShown(false);
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [shown]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const close = useCallback(() => setOpen(null), []);
  const copyTable = async () => {
    const table = scroller.current?.querySelector("table");
    if (!table) return;
    const { head, rows } = read(table);
    const tsv = tableTsv([...(head.length ? [head] : []), ...rows.map((r) => r.map((c) => c.text))]);
    if (!(await copy({ text: tsv, html: tableHtml(head, rows) }))) return;
    haptic("selection");
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 2500);
  };
  const stop = (fn: () => void) => (e: MouseEvent) => {
    e.stopPropagation();
    fn();
  };
  const button = "touch-target rounded-full p-1.5 text-muted hover:bg-hover hover:text-text";

  return (
    <div ref={wrap} className={`table-wrap group/table relative ${more ? "table-more" : ""}`} onClick={isIOS ? () => setShown((s) => !s) : undefined}>
      <div ref={scroller} className={`table-frame ${frame}`}>
        {children}
      </div>
      <div
        className={`absolute top-1.5 right-1.5 z-[2] flex items-center gap-0.5 rounded-full bg-surface p-0.5 shadow-pop transition-opacity ${
          isIOS ? (shown ? "opacity-100" : "pointer-events-none opacity-0") : "opacity-0 group-hover/table:opacity-100 focus-within:opacity-100"
        }`}
      >
        <button type="button" onClick={stop(() => setOpen(titleOf(wrap.current, title)))} className={button} aria-label="Ouvrir le tableau en grand" title="Ouvrir en grand">
          <Maximize2 size={14} />
        </button>
        <button type="button" onClick={stop(() => void copyTable())} className={button} aria-label={copied ? "Tableau copié" : "Copier le tableau"} title={copied ? "Copié" : "Copier le tableau"}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      {copied && !open && (
        <p role="status" className="pop-in absolute top-11 right-1.5 z-[2] max-w-[calc(100%-12px)] rounded-xl bg-surface px-3 py-1.5 text-[12px] text-muted shadow-pop ios:top-14">
          {COPIED}
        </p>
      )}
      {open && (
        <TableDialog title={open} onClose={close} onCopy={() => void copyTable()} copied={copied}>
          {children}
        </TableDialog>
      )}
    </div>
  );
}

/** Les crans du zoom (« − 100 % + », ⌘+ et ⌘−) ; le pincement va de l'un à l'autre sans crans. */
const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const clamp = (zoom: number) => Math.round(Math.min(2, Math.max(0.5, zoom)) * 100) / 100;
const ROTATE_HINT = "orion.tableRotateHint";

/**
 * Un tableau ouvert en grand. La ligne des noms de colonnes reste en haut quand on descend, la première colonne à gauche
 * quand on va à droite (styles.css, `table-dialog`). Mac : un calque sur presque toute la fenêtre, « − 100 % + » (⌘+,
 * ⌘−, ⌘0, ou pincer sur le trackpad), « Copier le tableau », Échap. iPhone : en plein écran, pincer pour zoomer (calculé
 * ici : la page ne se zoome pas), et « Tourne ton iPhone… » la première fois.
 */
export function TableDialog({ title, children, onClose, onCopy, copied }: { title: string; children: ReactNode; onClose: () => void; onCopy: () => void; copied: boolean }) {
  const phone = usePhoneLayout();
  const panel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const current = useRef(1);
  /** Le point du tableau sous le pointeur (ou entre les doigts) : il reste en place pendant le zoom. */
  const anchor = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [hint] = useState(() => phone && window.innerHeight > window.innerWidth && !remembered(ROTATE_HINT));
  useHideNativeBar();
  useNumericColumns(scroller);

  const zoomTo = useCallback((next: number, at?: { x: number; y: number }) => {
    const el = scroller.current;
    const value = clamp(next);
    if (value === current.current) return;
    if (el) {
      const box = el.getBoundingClientRect();
      const left = at ? at.x - box.left : el.clientWidth / 2;
      const top = at ? at.y - box.top : el.clientHeight / 2;
      anchor.current = { x: (el.scrollLeft + left) / current.current, y: (el.scrollTop + top) / current.current, left, top };
    }
    current.current = value;
    setZoom(value);
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    const a = anchor.current;
    anchor.current = null;
    if (!el || !a) return;
    el.scrollLeft = a.x * zoom - a.left;
    el.scrollTop = a.y * zoom - a.top;
  }, [zoom]);
  const step = (direction: 1 | -1) => zoomTo((direction > 0 ? STEPS.find((s) => s > current.current + 0.001) : [...STEPS].reverse().find((s) => s < current.current - 0.001)) ?? current.current);

  // Échap, ⌘+, ⌘−, ⌘0 : avant le reste de l'app (le champ de saisie, la conversation).
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    if (hint) remember(ROTATE_HINT, "1");
    const onKey = (e: KeyboardEvent) => {
      const zoomKey = e.metaKey || e.ctrlKey;
      if (e.key === "Escape") onClose();
      else if (zoomKey && (e.key === "+" || e.key === "=")) step(1);
      else if (zoomKey && e.key === "-") step(-1);
      else if (zoomKey && e.key === "0") zoomTo(1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      previous?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose]);

  // Pincer : sur le trackpad du Mac, une molette avec ctrl ; sur iPhone, l'écart entre deux doigts.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let pinch: { distance: number; zoom: number } | null = null;
    const spread = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const middle = (t: TouchList) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomTo(current.current * Math.exp(-e.deltaY / 100), { x: e.clientX, y: e.clientY });
    };
    const onStart = (e: TouchEvent) => {
      if (e.touches.length === 2) pinch = { distance: spread(e.touches) || 1, zoom: current.current };
    };
    const onMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      zoomTo(pinch.zoom * (spread(e.touches) / pinch.distance), middle(e.touches));
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, [zoomTo]);

  const content = (
    <div ref={scroller} className={`md table-dialog min-h-0 flex-1 overflow-auto overscroll-contain ${phone ? "" : "rounded-b-panel"}`} style={{ touchAction: "pan-x pan-y" }}>
      <div style={{ zoom }}>{children}</div>
    </div>
  );
  const status = copied && (
    <p role="status" className="pop-in pointer-events-none absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full bg-text px-4 py-2 text-center text-[13px] text-bg shadow-pop ios:bottom-[calc(env(safe-area-inset-bottom)+72px)]">
      {COPIED}
    </p>
  );

  if (phone) {
    return createPortal(
      <div ref={panel} tabIndex={-1} className="fixed inset-0 z-50 flex flex-col bg-surface outline-none" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header className="safe-top flex shrink-0 items-center gap-2 border-b border-border pr-2 pl-4">
          <h2 className="display min-w-0 flex-1 truncate py-2.5 text-[20px]">{title}</h2>
          <button type="button" onClick={onClose} className="touch-target rounded-full px-3 text-[17px] font-semibold text-accent">
            Fermer
          </button>
        </header>
        {hint && <p className="shrink-0 bg-accent-soft px-4 py-2 text-[14px] text-accent">Tourne ton iPhone pour voir plus de colonnes.</p>}
        {content}
        <footer className="safe-bottom flex shrink-0 justify-center border-t border-border pt-2">
          <button type="button" onClick={onCopy} className="flex items-center gap-2 rounded-full px-4 py-2.5 text-[17px] font-medium text-accent">
            {copied ? <Check size={19} /> : <Copy size={19} />}
            {copied ? "Copié" : "Copier le tableau"}
          </button>
        </footer>
        {status}
      </div>,
      document.body,
    );
  }

  const tool = "flex items-center justify-center rounded-full p-1.5 text-muted hover:bg-hover hover:text-text";
  return createPortal(
    <div
      className="modal-backdrop no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onClick={(e) => e.stopPropagation()}
    >
      <div ref={panel} tabIndex={-1} className="fade-in relative flex h-[94vh] w-[94vw] flex-col rounded-panel bg-surface shadow-overlay outline-none">
        <header className="flex shrink-0 items-center gap-3 border-b border-border py-3 pr-3 pl-6">
          <h2 className="display min-w-0 flex-1 truncate text-[19px]">{title}</h2>
          <div className="flex shrink-0 items-center gap-0.5 rounded-full border border-border p-0.5" role="group" aria-label="Zoom">
            <button type="button" onClick={() => step(-1)} disabled={zoom <= 0.5} className={`${tool} disabled:opacity-40`} aria-label="Réduire" title="Réduire (⌘−)">
              <Minus size={14} />
            </button>
            <button type="button" onClick={() => zoomTo(1)} className="w-14 rounded-full py-1 text-center text-[13px] font-medium tabular-nums hover:bg-hover" title="Taille réelle (⌘0)">
              {Math.round(zoom * 100)} %
            </button>
            <button type="button" onClick={() => step(1)} disabled={zoom >= 2} className={`${tool} disabled:opacity-40`} aria-label="Agrandir" title="Agrandir (⌘+)">
              <Plus size={14} />
            </button>
          </div>
          <button type="button" onClick={onCopy} className="flex shrink-0 items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-[13px] font-medium hover:bg-hover">
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? "Copié" : "Copier le tableau"}
          </button>
          <button type="button" onClick={onClose} className={tool} aria-label="Fermer" title="Fermer (Échap)">
            <X size={16} />
          </button>
        </header>
        {content}
        {status}
      </div>
    </div>,
    document.body,
  );
}
