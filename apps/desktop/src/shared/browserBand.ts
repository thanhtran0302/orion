/**
 * La bande « Léa utilise Dia » et l'icône de la barre des menus, pendant qu'un agent travaille dans le navigateur du
 * Mac (ticket #14, main/browserBand.ts) : quand elles se montrent, et ce qu'elles disent.
 *
 * - La bande : tant qu'une réponse liée au navigateur du Mac a reçu une commande depuis moins de 15 s, ou que
 *   l'utilisateur a la main. Elle disparaît d'elle-même.
 * - L'icône : tant qu'un agent a utilisé le navigateur dans les 10 dernières minutes, ou que la bande est là.
 * - Rien quand « Les agents peuvent utiliser … sur ce Mac » est coupé.
 * Pas d'Electron ici : le module se teste avec Node (test/browserBand.test.ts).
 */

/** Une commande depuis moins de 15 s : l'agent navigue en ce moment (comme `active` de browserControl.ts). */
export const BAND_MS = 15_000;
/** L'icône de la barre des menus reste 10 minutes après la dernière action d'un agent. */
export const TRAY_MS = 10 * 60_000;

/** La dernière action d'un agent dans le navigateur du Mac, même après la fin de sa réponse. */
export type BrowserActivity = {
  agent: string;
  conversationId: string;
  at: number;
  site?: string;
  /** Sa réponse est encore liée au navigateur du Mac (pas encore finie). */
  running: boolean;
};

export type BandInput = {
  /** « Les agents peuvent utiliser … sur ce Mac » est activé. */
  enabled: boolean;
  /** Le navigateur des agents (« Dia »). */
  browser?: string;
  /** L'utilisateur a pris la main. */
  userControl: boolean;
  /** Le navigateur est prêt mais n'a pas encore autorisé Orion : il attend un clic sur « Autoriser ». */
  waitingAllow: boolean;
  last?: BrowserActivity;
};

/** Ce que la bande affiche (la page de la bande le reçoit tel quel). */
export type BandPage = {
  /** « Léa utilise Dia », « Tu as la main », « Autorise Orion dans Dia ». */
  title: string;
  site?: string;
  /** L'utilisateur a la main : le bouton devient « Rendre la main ». */
  held: boolean;
  /** « Arrêter » : la réponse est encore en cours. */
  canStop: boolean;
};

/** Les boutons de la bande et du menu de l'icône. */
export type BandAction = "take" | "release" | "stop";

/** Ce que le preload de la bande (preload/band.ts) donne à sa page (window.band). */
export type BandApi = {
  onView: (listener: (page: BandPage) => void) => void;
  act: (action: BandAction) => void;
};

export type BandView = BandPage & {
  /** La bande flottante se montre. */
  band: boolean;
  /** L'icône de la barre des menus se montre. */
  tray: boolean;
  /** « Prendre la main » : une réponse peut encore agir dans le navigateur. */
  canTake: boolean;
  /** La première ligne du menu de l'icône : « Léa utilise Dia · leboncoin.fr », « Léa a utilisé Dia · il y a 3 min ». */
  status: string;
  /** « Ouvrir la conversation ». */
  conversationId?: string;
  /** Quand regarder de nouveau : la bande ou l'icône disparaît d'elle-même à ce moment-là. */
  next?: number;
};

export function bandView(input: BandInput, now: number): BandView {
  const name = input.browser ?? "ton navigateur";
  const last = input.last;
  const age = last ? Math.max(0, now - last.at) : Infinity;
  const held = input.enabled && input.userControl;
  const working = input.enabled && Boolean(last?.running) && age < BAND_MS;
  const band = held || working;
  const tray = band || (input.enabled && age < TRAY_MS);
  const running = Boolean(last?.running);
  // « leboncoin.fr » plutôt que « www.leboncoin.fr ».
  const site = last?.site?.replace(/^www\./, "") || undefined;

  let title: string;
  let status: string;
  if (held) {
    title = "Tu as la main";
    status = `Tu as la main dans ${name}`;
  } else if (working && input.waitingAllow) {
    title = `Autorise Orion dans ${name}`;
    status = title;
  } else if (last && (working || running)) {
    title = `${last.agent} utilise ${name}`;
    status = site ? `${title} · ${site}` : title;
  } else if (last) {
    title = `${last.agent} a utilisé ${name}`;
    status = `${title} · ${ago(age)}`;
  } else {
    title = `Tes agents utilisent ${name}`;
    status = title;
  }

  // La bande s'en va 15 s après la dernière commande, l'icône 10 minutes après (tant que l'utilisateur n'a pas la main).
  const next = last && input.enabled && !held ? [last.at + BAND_MS, last.at + TRAY_MS].find((t) => t > now) : undefined;

  return {
    band,
    tray,
    title,
    ...(site && !held ? { site } : {}),
    held,
    canStop: input.enabled && running,
    canTake: input.enabled && running && !held,
    status,
    ...(last ? { conversationId: last.conversationId } : {}),
    ...(next !== undefined ? { next } : {}),
  };
}

function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 1 ? "à l'instant" : `il y a ${minutes} min`;
}
