import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { DURATION, EASE, EDGE, animated, useSwipe } from "../lib/gestures";

type Props = {
  /** Ce qui est devant : la liste, ou la zone principale (conversation, Réglages). */
  view: "list" | "main";
  /** Change quand la page principale change (conversation, Réglages, etc.) pour replacer les panneaux. */
  stackKey?: string;
  list: ReactNode;
  main: ReactNode;
  /** Revenir à la liste, après un glissement depuis le bord gauche (le bouton retour fait pareil). */
  onBack: () => void;
};

/** La liste glisse moins vite que la conversation, et s'assombrit un peu dessous, comme dans les apps d'iOS. */
const PARALLAX = 0.3;
const SHADE = 0.12;

/**
 * iPhone : la liste et la zone principale posées l'une sur l'autre, comme la navigation d'iOS. Une conversation
 * arrive de la droite ; un glissement depuis le bord gauche la ramène en suivant le doigt, et la liste réapparaît
 * dessous. Les deux restent montées (la liste garde sa position) ; celle de derrière ne reçoit ni clics ni clavier.
 */
export function PhoneStack({ view, stackKey, list, main, onBack }: Props) {
  const listLayer = useRef<HTMLDivElement>(null);
  const mainLayer = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  const timer = useRef(0);

  /** `progress` : 0, la zone principale devant ; 1, la liste devant ; entre les deux, pendant le geste. */
  const place = useCallback((progress: number, animate: boolean) => {
    const l = listLayer.current;
    const m = mainLayer.current;
    const s = shade.current;
    if (!l || !m || !s) return;
    const width = m.offsetWidth;
    const timing = animate && animated() ? `${DURATION}ms ${EASE}` : "";
    l.style.transition = m.style.transition = timing && `transform ${timing}`;
    s.style.transition = timing && `opacity ${timing}`;
    m.style.transform = progress > 0 ? `translate3d(${progress * width}px, 0, 0)` : "";
    l.style.transform = progress < 1 ? `translate3d(${-(1 - progress) * PARALLAX * width}px, 0, 0)` : "";
    s.style.opacity = String((1 - progress) * SHADE);
    // Pendant le mouvement, les deux plans se voient ; ensuite, celui de derrière est caché.
    const front = progress === 0 ? m : l;
    const behind = progress === 0 ? l : m;
    l.style.visibility = m.style.visibility = "";
    front.style.visibility = "visible";
    window.clearTimeout(timer.current);
    if (progress === 0 || progress === 1) {
      timer.current = window.setTimeout(() => {
        behind.style.visibility = "hidden";
        front.style.visibility = "visible";
      }, timing ? DURATION : 0);
    }
  }, []);

  useLayoutEffect(() => {
    place(view === "list" ? 1 : 0, !first.current);
    first.current = false;
  }, [view, stackKey, place]);
  useLayoutEffect(() => () => window.clearTimeout(timer.current), []);

  useSwipe(
    mainLayer,
    view === "main"
      ? {
          axis: "x",
          direction: 1,
          begin: (touch) => touch.clientX - (mainLayer.current?.getBoundingClientRect().left ?? 0) < EDGE,
          move: (delta) => place(Math.max(0, delta) / (mainLayer.current?.offsetWidth || 1), false),
          end: (delta, velocity) => {
            const width = mainLayer.current?.offsetWidth ?? 0;
            if (delta > width * 0.4 || (velocity > 0.35 && delta > 0)) {
              // Le clavier se ferme une fois revenu à la liste, pas pendant le geste.
              (document.activeElement as HTMLElement | null)?.blur?.();
              place(1, true);
              onBack();
            } else place(0, true);
          },
        }
      : null,
  );

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div ref={listLayer} className="absolute inset-0 flex flex-col" inert={view === "main"}>
        {list}
        <div ref={shade} className="pointer-events-none absolute inset-0 bg-black opacity-0" />
      </div>
      <div ref={mainLayer} className="absolute inset-0 flex flex-col bg-bg shadow-[-10px_0_30px_rgb(0_0_0/0.12)]" inert={view === "list"}>
        {main}
      </div>
    </div>
  );
}
