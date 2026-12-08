import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DURATION, EASE, animated, scrolledBelowTop, useSwipe } from "../lib/gestures";
import { useHideNativeBar } from "../lib/nativeBar";

type Props = {
  /** Nom de la feuille, pour les lecteurs d'écran. */
  label: string;
  /** Absent : la feuille ne se ferme pas (premier lancement, tant que rien n'est configuré). */
  onClose?: () => void;
  /** `menu` : une liste d'actions (`MenuItem`). */
  role?: "dialog" | "menu";
  /** Le contenu, ou une fonction qui reçoit de quoi fermer la feuille en la faisant descendre (bouton « Fermer »). */
  children: ReactNode | ((close: () => void) => ReactNode);
};

/**
 * Feuille qui monte du bas de l'écran, sur iPhone : les menus et les fenêtres de dialogue. On la ferme en la tirant
 * vers le bas, en touchant à côté, ou avec Échap. Son contenu défile ; tiré vers le bas quand il est tout en haut,
 * c'est la feuille qui descend. Rendue dans <body> : rien autour ne la coupe ni ne la décale.
 */
export function Sheet({ label, onClose, role = "dialog", children }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const closing = useRef(false);
  useHideNativeBar();

  /** Décale la feuille de `offset` pixels vers le bas ; le fond s'éclaircit d'autant. */
  const place = useCallback((offset: number, animate: boolean) => {
    const p = panel.current;
    const b = backdrop.current;
    if (!p || !b) return;
    const timing = animate && animated() ? `${DURATION}ms ${EASE}` : "";
    p.style.transition = timing && `transform ${timing}`;
    b.style.transition = timing && `opacity ${timing}`;
    p.style.transform = offset > 0 ? `translate3d(0, ${offset}px, 0)` : "";
    b.style.opacity = String(1 - Math.min(1, offset / Math.max(1, p.offsetHeight)));
  }, []);

  const close = useCallback(() => {
    if (!onClose || closing.current) return;
    closing.current = true;
    place(panel.current?.offsetHeight ?? 0, true);
    window.setTimeout(onClose, animated() ? DURATION : 0);
  }, [onClose, place]);

  // Elle monte depuis le bas.
  useLayoutEffect(() => {
    const p = panel.current;
    if (!p) return;
    place(p.offsetHeight, false);
    p.getBoundingClientRect();
    place(0, true);
  }, [place]);

  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, close]);

  useSwipe(
    panel,
    onClose
      ? {
          axis: "y",
          direction: 1,
          begin: () => !closing.current,
          // Contenu déjà défilé : le doigt le fait d'abord remonter.
          claim: (_delta, target) => !panel.current || !scrolledBelowTop(target, panel.current),
          move: (delta) => place(Math.max(0, delta), false),
          end: (delta, velocity) => {
            const height = panel.current?.offsetHeight ?? 0;
            if (delta > height * 0.25 || velocity > 0.5) close();
            else place(0, true);
          },
        }
      : null,
  );

  return createPortal(
    <div className="no-drag fixed inset-0 z-40" role={role === "dialog" ? "dialog" : undefined} aria-modal="true" aria-label={label}>
      <div ref={backdrop} className="absolute inset-0 bg-black/30" onClick={close} />
      <div
        ref={panel}
        role={role === "menu" ? "menu" : undefined}
        aria-label={role === "menu" ? label : undefined}
        className="absolute inset-x-0 bottom-0 flex flex-col rounded-t-panel bg-surface pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] shadow-overlay"
        style={{ maxHeight: "calc(100% - env(safe-area-inset-top) - 12px)" }}
      >
        <div className="flex shrink-0 justify-center pt-2 pb-1.5" aria-hidden="true">
          <span className="h-[5px] w-9 rounded-full bg-[color-mix(in_srgb,var(--text)_18%,transparent)]" />
        </div>
        <div className="safe-bottom min-h-0 overflow-y-auto overscroll-contain">{typeof children === "function" ? children(close) : children}</div>
      </div>
    </div>,
    document.body,
  );
}
