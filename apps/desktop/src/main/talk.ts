/**
 * « Parler à Orion » d'un geste (ticket #46), sur le Mac comme sur iOS : le bouton Action, Siri et Raccourcis
 * (apps/mobile/src/talk.ts), le raccourci clavier global et le lien orion://parler (talkNative.ts).
 *
 * Chaque demande devient une `TalkRequest` (shared/talk.ts) : l'agent, l'envoi au silence, et la phrase si l'agent
 * demandé n'existe plus. Elle attend ici que l'interface la prenne (`takeTalk`) : un geste ou un lien peut lancer
 * l'app, et l'interface n'écoute pas encore. Une demande trop vieille est oubliée : le micro ne s'ouvre pas une minute
 * plus tard, par surprise.
 */
import type { TalkRequest } from "../shared/types";
import { talkLink, talkTarget, type TalkAsk } from "../shared/talk";
import { listAgents } from "./agents";
import { onChanged } from "./changes";
import { getPreferences } from "./preferences";
import { resolveSettings } from "./settings";
import { listenForLinks, setShortcut, setTargets, shortcutTaken } from "./talkNative";

const FRESH_MS = 30_000;

let opener: (() => void) | null = null;
/** Ce qui a été demandé avant le démarrage (un lien qui a lancé l'app) : traité quand tout est chargé. */
let early: TalkAsk | null = null;
let pending: (TalkRequest & { at: number }) | null = null;

/** Les liens orion:// arrivent tôt : à appeler avant que l'app soit prête. */
export function listenForTalkLinks(): void {
  listenForLinks((url) => void talkLinkOpened(url));
}

/**
 * Agents et réglages chargés : `open` fait passer Orion devant et prévient l'interface qu'une demande l'attend. Le
 * raccourci du Mac et les prénoms pour Siri suivent ensuite chaque changement.
 */
export function startTalk(open: () => void): void {
  opener = open;
  onChanged(refresh);
  refresh();
  if (early) talkRequested(early);
  early = null;
}

/** Le geste, Siri, Raccourcis ou le raccourci du Mac. Pas connecté : rien. */
export function talkRequested(ask: TalkAsk = {}): void {
  if (!opener) {
    early = ask;
    return;
  }
  const { url, token } = resolveSettings();
  const request = talkTarget(ask, { configured: Boolean(url && token), agents: listAgents(), prefs: getPreferences().talk });
  if (!request) return;
  pending = { ...request, at: Date.now() };
  opener();
}

/** Un lien orion:// : seul orion://parler compte. Renvoie `false` pour un autre lien, ignoré. */
export function talkLinkOpened(url: string): boolean {
  const ask = talkLink(url);
  if (!ask) return false;
  talkRequested(ask);
  return true;
}

/** L'interface prend la demande qui l'attend, une seule fois. */
export function takeTalk(): TalkRequest | null {
  const request = pending;
  pending = null;
  if (!request || Date.now() - request.at > FRESH_MS) return null;
  const { at: _at, ...rest } = request;
  return rest;
}

export function talkShortcutTaken(): boolean {
  return shortcutTaken();
}

let targetsKey = "";
let shortcutKey = "";

/** Les agents ou les réglages ont changé (ici ou par la synchro) : Siri et le raccourci suivent, sans travail inutile. */
function refresh(): void {
  const agents = listAgents().map(({ id, name }) => ({ id, name }));
  const key = JSON.stringify(agents);
  if (key !== targetsKey) {
    targetsKey = key;
    setTargets(agents);
  }
  const shortcut = getPreferences().talkShortcut;
  const next = JSON.stringify(shortcut ?? null);
  if (next !== shortcutKey) {
    shortcutKey = next;
    setShortcut(shortcut, () => talkRequested());
  }
}
