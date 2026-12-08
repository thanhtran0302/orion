import { useEffect, useRef } from "react";
import { isIOS } from "./platform";

/**
 * iPhone, iOS 26 et plus : la barre du bas de la liste est native, en Liquid Glass, posée par-dessus la webview
 * (apps/mobile/ios/App/App/GlassBar.swift). L'interface décrit ses boutons et reçoit leurs touchers ; le boot iOS fait
 * le lien avec le plugin natif. Le boot pose `data-glass` sur <html> quand l'appareil la permet. Sur Mac, et sur un
 * iOS plus ancien, rien ne change : la barre reste celle de l'interface.
 */
export const nativeBar = isIOS && document.documentElement.dataset.glass === "1";

/**
 * Un bouton de la barre. `symbol` : un nom de SF Symbol. `title` : le libellé s'affiche à côté de l'icône. L'identifiant
 * `spacer` n'est pas un bouton : un vide qui prend la place qui reste (les boutons qui le suivent vont à droite).
 */
export type BarItem = { id: string; label: string; symbol: string; title?: boolean };

let wanted: BarItem[] | null = null;
/** Les feuilles ouvertes (`Sheet`) : elles montent du bas, et la barre native, au-dessus de la webview, les couvrirait. */
let sheets = 0;

function publish(): void {
  document.dispatchEvent(new CustomEvent("orion:bar", { detail: sheets > 0 ? null : wanted }));
}

/** Montre la barre native avec ces boutons (`null` : cachée). `onAction` reçoit l'identifiant du bouton touché. */
export function useNativeBar(items: BarItem[] | null, onAction: (id: string) => void): void {
  const action = useRef(onAction);
  action.current = onAction;
  const key = JSON.stringify(items);
  useEffect(() => {
    if (!nativeBar) return;
    wanted = JSON.parse(key) as BarItem[] | null;
    publish();
  }, [key]);
  useEffect(() => {
    if (!nativeBar) return;
    const onTap = (e: Event) => action.current((e as CustomEvent<string>).detail);
    document.addEventListener("orion:bar-action", onTap);
    return () => {
      document.removeEventListener("orion:bar-action", onTap);
      wanted = null;
      publish();
    };
  }, []);
}

/** Tant que le composant est affiché, la barre native est cachée (les feuilles qui montent du bas). */
export function useHideNativeBar(): void {
  useEffect(() => {
    if (!nativeBar) return;
    sheets += 1;
    publish();
    return () => {
      sheets -= 1;
      publish();
    };
  }, []);
}
