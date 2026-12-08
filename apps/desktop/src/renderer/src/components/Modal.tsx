import { ChevronLeft, X } from "lucide-react";
import { createContext, useEffect, type ReactNode } from "react";
import { usePhoneLayout } from "../lib/platform";
import { friendlyError } from "@shared/errors";
import { Sheet } from "./Sheet";

/**
 * Fenêtre de dialogue centrée (sur iPhone, une feuille qui monte du bas, voir `Sheet`). Échap ou la croix la ferment,
 * sauf si `onClose` est absent. `onBack` : une flèche avant le titre, qui revient à la vue d'avant (le titre la nomme).
 * L'en-tête (titre, croix) reste en place ; seul le contenu défile, avec une barre fine qui s'arrête avant les coins.
 * `no-drag` : sans lui, les zones qui servent à déplacer la fenêtre (en haut) avalent les clics, sur la croix notamment.
 */
/**
 * De quoi fermer la fenêtre depuis son contenu (la bibliothèque, avant d'ouvrir une conversation) : sur iPhone, la
 * feuille descend d'abord. Null hors d'une fenêtre, ou si elle ne se ferme pas.
 */
export const ModalClose = createContext<(() => void) | null>(null);

export function Modal({ title, subtitle, onClose, onBack, children, width = "max-w-md" }: { title: string; subtitle?: string; onClose?: () => void; onBack?: () => void; children: ReactNode; width?: string }) {
  const phone = usePhoneLayout();
  useEffect(() => {
    if (!onClose || phone) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, phone]);

  if (phone)
    return (
      <Sheet label={title} onClose={onClose}>
        {(close) => (
          <>
            <div className="flex items-start px-5 pt-1">
              {onBack && (
                <button onClick={onBack} className="touch-target -mt-1 -ml-2.5 mr-1 shrink-0 rounded-full p-1 text-accent" aria-label={`Retour : ${title}`}>
                  <ChevronLeft size={24} strokeWidth={2.2} />
                </button>
              )}
              <div>
                <h2 className="display text-[20px] font-semibold">{title}</h2>
                {subtitle && <p className="mt-1 text-[14px] text-muted">{subtitle}</p>}
              </div>
              {onClose && (
                <button onClick={close} className="touch-target -mt-2 -mr-2.5 ml-auto shrink-0 rounded-full p-1.5 text-muted" aria-label="Fermer">
                  <X size={18} />
                </button>
              )}
            </div>
            <div className="px-5 pb-3">
              <ModalClose.Provider value={onClose ? close : null}>{children}</ModalClose.Provider>
            </div>
          </>
        )}
      </Sheet>
    );

  return (
    <div className="modal-backdrop no-drag fixed inset-0 z-10 flex items-center justify-center bg-black/25 p-6 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-label={title}>
      <div className={`modal-sheet fade-in flex max-h-full w-full ${width} flex-col overflow-hidden rounded-panel bg-surface shadow-overlay`}>
        <div className="flex shrink-0 items-start px-6 pt-6">
          {onBack && (
            <button onClick={onBack} className="-mt-0.5 -ml-1.5 mr-1 shrink-0 rounded-full p-1 text-muted hover:bg-hover hover:text-text" aria-label={`Retour : ${title}`}>
              <ChevronLeft size={18} />
            </button>
          )}
          <div>
            <h2 className="display text-[17px] font-semibold">{title}</h2>
            {subtitle && <p className="mt-1 text-[13px] leading-snug text-muted">{subtitle}</p>}
          </div>
          {onClose && (
            <button onClick={onClose} className="touch-target -mt-1 -mr-1 ml-auto shrink-0 rounded-full p-1.5 text-muted hover:bg-hover ios:-mt-2.5 ios:-mr-2.5" aria-label="Fermer">
              <X size={16} />
            </button>
          )}
        </div>
        <div className="modal-scroll min-h-0 overflow-y-auto px-6 pb-6">
          <ModalClose.Provider value={onClose ?? null}>{children}</ModalClose.Provider>
        </div>
      </div>
    </div>
  );
}

const FIELD = "selectable rounded-xl border border-transparent bg-field px-3 outline-none placeholder:text-faint focus:border-accent focus:bg-surface";

/** Les réglages d'un champ que l'appelant peut changer : la marge du haut, la largeur, la hauteur, la taille du texte. */
const FIELD_DEFAULTS: [kind: RegExp, value: string][] = [
  [/^mt-/, "mt-1.5"],
  [/^w-/, "w-full"],
  [/^py-/, "py-2"],
  [/^text-\[/, "text-[14px]"],
];

/**
 * Un champ de saisie, avec `extra` en plus : ce qu'il précise (`mt-0`, `w-48`, `py-1`, `text-[13px]`) remplace le
 * réglage par défaut du même genre. Ajoutées l'une à l'autre, deux classes de même propriété ne se départagent pas par
 * leur ordre dans `className` mais par leur place dans la feuille de style, où `mt-1.5` passe après `mt-0` : le champ
 * gardait sa marge et se décalait de sa ligne.
 */
export function fieldClass(extra = ""): string {
  const own = extra.split(/\s+/).filter(Boolean);
  const defaults = FIELD_DEFAULTS.filter(([kind]) => !own.some((c) => kind.test(c))).map(([, value]) => value);
  return [FIELD, ...defaults, ...own].join(" ");
}

export const inputClass = fieldClass();

export const labelClass = "mt-4 block text-[13px] font-medium";

/** Message d'erreur lisible à partir d'une erreur IPC. */
export function ipcError(e: unknown): string {
  return friendlyError(String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), "Ça n'a pas marché. Réessaie dans un instant.");
}
