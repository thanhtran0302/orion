import { useEffect, useRef, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { isIOS, usePhoneLayout } from "../lib/platform";
import { Sheet } from "./Sheet";

/** Sur iOS, un appui à côté ne déclenche pas toujours `mousedown` (zone sans rien à toucher) : on suit le pointeur. */
const DOWN = isIOS ? "pointerdown" : "mousedown";

/**
 * Petit menu flottant, fermé par un clic à côté ou Échap. Le parent doit être en `relative`.
 * Sur iPhone, une feuille qui monte du bas de l'écran (`label` la nomme pour les lecteurs d'écran).
 */
export function Menu({ onClose, children, className = "", label = "Options" }: { onClose: () => void; children: ReactNode; className?: string; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const phone = usePhoneLayout();
  useEffect(() => {
    if (phone) return;
    const onDown = (e: Event) => !ref.current?.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener(DOWN, onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(DOWN, onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose, phone]);
  if (phone)
    return (
      <Sheet label={label} role="menu" onClose={onClose}>
        <div className="px-2 pb-1">{children}</div>
      </Sheet>
    );
  return (
    <div ref={ref} role="menu" className={`no-drag fade-in absolute z-20 min-w-56 rounded-2xl bg-surface p-1.5 shadow-pop ${className}`}>
      {children}
    </div>
  );
}

export function MenuItem({ icon: Icon, label, hint, onClick, danger, active }: { icon?: LucideIcon; label: ReactNode; hint?: string; onClick: () => void; danger?: boolean; active?: boolean }) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] phone:gap-3.5 phone:px-3 phone:text-[17px] ${danger ? "text-danger" : "text-text"} ${active ? "bg-selected font-medium" : "hover:bg-hover"}`}
    >
      {Icon && <Icon size={15} className={`shrink-0 phone:size-[19px] ${danger ? "" : "text-muted"}`} />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint && <span className="shrink-0 text-xs text-faint">{hint}</span>}
    </button>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <p className="px-2.5 pt-2 pb-1 text-[11px] font-medium text-faint phone:px-3 phone:text-[13px]">{children}</p>;
}

export function MenuSeparator() {
  return <div className="mx-2 my-1 border-t border-border" />;
}
