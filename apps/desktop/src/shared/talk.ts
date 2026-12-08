/**
 * « Parler à Orion » d'un geste (ticket #46) : ce qui ne dépend ni du Mac ni de l'iPhone (test/talk.test.ts).
 *
 * - Le lien orion://parler (et orion://parler?agent=<id>) ouvre la conversation, micro ouvert. Il ne porte jamais de
 *   texte à envoyer : sinon n'importe quelle page web ou app pourrait écrire à un agent en ton nom. Un lien qui porte
 *   autre chose est refusé en entier.
 * - À qui parle le geste : l'agent demandé (Siri, Raccourcis, le lien), sinon celui choisi dans les Réglages de cet
 *   appareil, sinon Orion. Un agent qui n'existe plus laisse la place à Orion, et on le dit.
 * - Les réglages, nettoyés, et les trois raccourcis du Mac.
 */
import type { TalkKey, TalkPrefs, TalkRequest, TalkShortcut, VoiceOptions } from "./types";

/** Le message part un peu plus d'une seconde après le dernier mot ; rien entendu en 8 secondes, le micro se ferme. */
export const TALK_ENDPOINT_MS = 1200;
export const TALK_SILENCE_MS = 8000;

/** Les accélérateurs d'Electron, et ce que l'utilisateur lit. */
export const TALK_KEYS: Record<TalkKey, { accelerator: string; label: string }> = {
  "ctrl-opt-space": { accelerator: "Control+Alt+Space", label: "⌃⌥Space" },
  "ctrl-shift-space": { accelerator: "Control+Shift+Space", label: "⌃⇧Space" },
  "opt-shift-space": { accelerator: "Alt+Shift+Space", label: "⌥⇧Space" },
};

/** Coupé tant que l'utilisateur ne l'a pas allumé : un raccourci global ne doit gêner personne. */
export const TALK_SHORTCUT_DEFAULTS: TalkShortcut = { enabled: false, key: "ctrl-opt-space" };

/** Ce que le geste demande : un agent (Siri, Raccourcis, le lien), et son prénom quand iOS le connaît encore. */
export type TalkAsk = { agentId?: string; agentName?: string };

/** Un identifiant d'agent d'Orion (« orion », ou un UUID). */
const AGENT_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** Le lien orion://parler, avec au plus un agent. Autre chose (une autre page, un texte, un paramètre inconnu) : `null`. */
export function talkLink(raw: string): TalkAsk | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "orion:" || url.host.toLowerCase() !== "parler" || !/^\/?$/.test(url.pathname)) return null;
  if (url.hash || url.username || url.password || url.port) return null;
  const keys = [...url.searchParams.keys()];
  if (keys.length > 1 || keys.some((key) => key !== "agent")) return null;
  const agent = url.searchParams.get("agent");
  if (agent === null) return {};
  return AGENT_ID.test(agent) ? { agentId: agent } : null;
}

type Known = { id: string; name: string; master?: boolean };

/**
 * À qui parle le geste. Pas connecté : rien, la page de connexion reste. L'agent demandé, sinon celui des Réglages,
 * sinon Orion ; un agent qui n'existe plus laisse la place à Orion, avec une phrase pour le dire.
 */
export function talkTarget(ask: TalkAsk, context: { configured: boolean; agents: Known[]; prefs?: TalkPrefs }): TalkRequest | null {
  if (!context.configured) return null;
  const orion = context.agents.find((a) => a.master);
  if (!orion) return null;
  const autoSend = context.prefs?.autoSend !== false;
  const wanted = ask.agentId ?? context.prefs?.agentId ?? orion.id;
  if (context.agents.some((a) => a.id === wanted)) return { agentId: wanted, autoSend };
  // Le prénom vient de Siri ou de Raccourcis (iOS se souvient de l'agent choisi), jamais d'un lien.
  const name = ask.agentId && ask.agentName ? ask.agentName.replace(/\s+/g, " ").trim().slice(0, 32) : "";
  return { agentId: orion.id, autoSend, note: `${name || "This agent"} is no longer here: ${orion.name} is listening to you.` };
}

/** Les réglages du geste, sur cet appareil : Orion (`master`) et l'envoi au silence par défaut. */
export function cleanTalk(t: Partial<TalkPrefs>, master: string): TalkPrefs {
  return {
    agentId: typeof t.agentId === "string" && AGENT_ID.test(t.agentId) ? t.agentId : master,
    autoSend: t.autoSend !== false,
  };
}

export function cleanTalkShortcut(s: Partial<TalkShortcut>): TalkShortcut {
  return {
    enabled: s.enabled === true,
    key: typeof s.key === "string" && s.key in TALK_KEYS ? s.key : TALK_SHORTCUT_DEFAULTS.key,
  };
}

/** La dictée du geste : fin de phrase au silence si le message part tout seul, et le micro qui se ferme si rien n'est dit. */
export function talkDictation(autoSend: boolean): VoiceOptions {
  return { ...(autoSend ? { endpointMs: TALK_ENDPOINT_MS } : {}), silenceMs: TALK_SILENCE_MS };
}

/** Les options de dictée reçues de l'interface, dans des bornes raisonnables. Rien de valable : la dictée du champ. */
export function voiceOptions(raw: unknown): VoiceOptions | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { endpointMs, silenceMs } = raw as Record<string, unknown>;
  const ms = (value: unknown, min: number, max: number) =>
    typeof value === "number" && Number.isFinite(value) ? Math.round(Math.min(Math.max(value, min), max)) : undefined;
  const endpoint = ms(endpointMs, 300, 5000);
  const silence = ms(silenceMs, 2000, 30_000);
  if (endpoint === undefined && silence === undefined) return undefined;
  return { ...(endpoint !== undefined ? { endpointMs: endpoint } : {}), ...(silence !== undefined ? { silenceMs: silence } : {}) };
}
