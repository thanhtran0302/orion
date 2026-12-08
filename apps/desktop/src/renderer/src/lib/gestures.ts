import { useEffect, useRef, type RefObject } from "react";

/**
 * Gestes tactiles de l'app iOS (iPhone et iPad) : glisser pour revenir, pour répondre, pour fermer une feuille, appui
 * long. Sur Mac, rien ne les déclenche : il n'y a pas d'événements tactiles.
 */

/** Largeur de la zone du bord gauche d'où part le retour, comme dans les apps d'iOS. */
export const EDGE = 24;
/** Courbe et durée des animations de navigation et des feuilles, proches de celles d'iOS. */
export const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
export const DURATION = 380;

/** Distance avant de décider si le doigt glisse pour nous (dans notre axe) ou pour autre chose (défiler). */
const SLOP = 10;

/** « Réduire les animations » (Accessibilité) : tout se place d'un coup. */
export function animated(): boolean {
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Petite vibration. L'app iOS l'écoute (apps/mobile/src/boot.ts) ; ailleurs, rien ne se passe. */
export function haptic(style: "light" | "medium" | "selection" = "light"): void {
  document.dispatchEvent(new CustomEvent("orion:haptic", { detail: style }));
}

/** Au-delà de `limit`, le doigt va plus loin que ce qu'il tire : une résistance, comme un élastique. */
export function rubber(delta: number, limit: number): number {
  const over = Math.abs(delta) - limit;
  return over <= 0 ? delta : Math.sign(delta) * (limit + over * 0.25);
}

/** Entre `el` et `root`, quelque chose a déjà défilé vers le bas : le doigt qui descend le fait d'abord remonter. */
export function scrolledBelowTop(el: Element | null, root: Element): boolean {
  for (let node = el; node && node !== root.parentElement; node = node.parentElement) if (node.scrollTop > 0) return true;
  return false;
}

/** Entre `el` et `root`, un contenu qui défile de côté (tableau, bloc de code, fiches) : le doigt le fait défiler. */
export function scrollsSideways(el: Element | null, root: Element): boolean {
  for (let node = el; node && node !== root; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

export type Swipe = {
  axis: "x" | "y";
  /** Sens accepté au départ : 1 vers la droite (ou le bas), -1 vers la gauche (ou le haut), 0 les deux. */
  direction?: 1 | -1 | 0;
  /** Au toucher : ce doigt peut-il nous concerner (point de départ, état du moment) ? */
  begin?: (touch: Touch, target: Element | null) => boolean;
  /** Au premier mouvement net dans notre axe : on prend le geste ? Sinon il reste au défilement. */
  claim?: (delta: number, target: Element | null) => boolean;
  /** Geste pris, le doigt bouge : `delta` depuis le toucher, dans notre axe. */
  move: (delta: number) => void;
  /** Le doigt se lève : `velocity` en px/ms dans notre axe (positive vers la droite ou le bas). Interrompu : 0 et 0. */
  end: (delta: number, velocity: number) => void;
};

/**
 * Glissement d'un doigt sur `ref`, dans un axe. Tant qu'il n'a pas bougé de quelques pixels, rien n'est décidé ; s'il
 * part dans l'autre axe (ou le mauvais sens), il est laissé au défilement. Pris, il ne fait plus défiler la page.
 * `swipe` à null : rien n'est écouté.
 */
export function useSwipe(ref: RefObject<HTMLElement | null>, swipe: Swipe | null): void {
  const current = useRef(swipe);
  current.current = swipe;
  const enabled = swipe !== null;

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let origin: { x: number; y: number; target: Element | null } | null = null;
    let claimed = false;
    let delta = 0;
    let samples: { t: number; d: number }[] = [];

    const onStart = (e: TouchEvent) => {
      const s = current.current;
      const touch = e.touches[0];
      const target = e.target as Element | null;
      origin = s && e.touches.length === 1 && (!s.begin || s.begin(touch, target)) ? { x: touch.clientX, y: touch.clientY, target } : null;
      claimed = false;
      delta = 0;
      samples = [];
    };
    const onMove = (e: TouchEvent) => {
      const s = current.current;
      if (!s || !origin) return;
      if (e.touches.length !== 1) return finish(e, true);
      const dx = e.touches[0].clientX - origin.x;
      const dy = e.touches[0].clientY - origin.y;
      const main = s.axis === "x" ? dx : dy;
      if (!claimed) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP) return;
        const cross = s.axis === "x" ? dy : dx;
        const way = s.direction ?? 0;
        if (Math.abs(main) <= Math.abs(cross) || (way !== 0 && Math.sign(main) !== way) || (s.claim && !s.claim(main, origin.target))) {
          origin = null;
          return;
        }
        claimed = true;
      }
      e.preventDefault();
      delta = main;
      const now = performance.now();
      samples = [...samples.filter((p) => now - p.t < 100), { t: now, d: main }];
      s.move(main);
    };
    const finish = (e: TouchEvent, interrupted: boolean) => {
      const s = current.current;
      const was = claimed;
      origin = null;
      claimed = false;
      if (!was || !s) return;
      // Le doigt a glissé : pas de clic sur ce qu'il touchait.
      if (e.cancelable) e.preventDefault();
      const first = samples[0];
      const last = samples.at(-1);
      const velocity = first && last && last.t > first.t ? (last.d - first.d) / (last.t - first.t) : 0;
      if (interrupted) s.end(0, 0);
      else s.end(delta, velocity);
    };
    const onEnd = (e: TouchEvent) => finish(e, false);
    const onCancel = (e: TouchEvent) => finish(e, true);

    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onCancel);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onCancel);
    };
  }, [ref, enabled]);
}

/** Durée de l'appui long, comme le menu contextuel d'iOS. */
const HOLD_MS = 450;

/**
 * Appui long sur `ref` : le doigt reste posé sans bouger. Une petite vibration, puis `onHold` (avec ce que le doigt
 * touche) ; le clic qui suivrait le lever du doigt est annulé. `accept` : seulement certains points de départ.
 * `onHold` à null : rien n'est écouté.
 */
export function useLongPress(
  ref: RefObject<HTMLElement | null>,
  onHold: ((target: Element | null) => void) | null,
  accept?: (target: Element | null) => boolean,
): void {
  const current = useRef({ onHold, accept });
  current.current = { onHold, accept };
  const enabled = onHold !== null;

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let timer = 0;
    let origin: { x: number; y: number } | null = null;
    let held = false;
    const stop = () => {
      window.clearTimeout(timer);
      origin = null;
    };
    const onStart = (e: TouchEvent) => {
      stop();
      held = false;
      const target = e.target as Element | null;
      if (e.touches.length !== 1 || (current.current.accept && !current.current.accept(target))) return;
      origin = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      timer = window.setTimeout(() => {
        held = true;
        origin = null;
        haptic("medium");
        current.current.onHold?.(target);
      }, HOLD_MS);
    };
    const onMove = (e: TouchEvent) => {
      if (!origin) return;
      const t = e.touches[0];
      if (Math.hypot(t.clientX - origin.x, t.clientY - origin.y) > 8) stop();
    };
    const onEnd = (e: TouchEvent) => {
      stop();
      if (held && e.cancelable) e.preventDefault();
      held = false;
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: true });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", stop);
    return () => {
      stop();
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", stop);
    };
  }, [ref, enabled]);
}
