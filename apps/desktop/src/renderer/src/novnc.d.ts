/** Ce qu'Orion utilise de noVNC, qui n'a pas de types : l'affichage de l'écran des agents (ScreenPanel). */
declare module "@novnc/novnc" {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, urlOrChannel: string | WebSocket, options?: { shared?: boolean; wsProtocols?: string[] });
    /** Regarder seulement : ni clavier ni souris. */
    viewOnly: boolean;
    /** Réduire l'écran distant à la taille du cadre. */
    scaleViewport: boolean;
    /** Demander à l'écran distant de prendre la taille du cadre. */
    resizeSession: boolean;
    /** Couper ce qui dépasse du cadre (sans réduire l'écran). */
    clipViewport: boolean;
    /** Glisser déplace la partie visible, au lieu de glisser à l'écran ; un toucher reste un clic. */
    dragViewport: boolean;
    focusOnClick: boolean;
    background: string;
    disconnect(): void;
    /** Appuie puis relâche une touche (un keysym X11), ou seulement l'un des deux avec `down`. */
    sendKey(keysym: number, code?: string | null, down?: boolean): void;
    focus(options?: FocusOptions): void;
  }
}
