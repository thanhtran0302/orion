/**
 * « Écouter » une réponse (ticket 23) : une seule lecture à la fois dans toute l'app, avec la voix de l'appareil
 * (gratuite, sans réseau, rien ne part). Sur Mac, celle de macOS, par la fenêtre (`speechSynthesis`) ; sur iPhone, celle
 * d'iOS, par le plugin natif (`window.orion.speech`). Le texte est d'abord réécrit pour l'oral (shared/speech.ts).
 *
 * Chaque agent a sa voix (`Agent.voice`), la vitesse vient des Réglages, et « Lire ses réponses à voix haute » lit une
 * réponse pendant qu'elle s'écrit (`follow`).
 */
import { useEffect, useSyncExternalStore } from "react";
import { hidePaths } from "@shared/paths";
import { defaultVoice, followUp, matchVoice, speakViewsWith, speechRateOf, spokenText, utterances, voiceQuality } from "@shared/speech";
import { spokenView } from "@shared/views";
import type { AgentVoice, ChatMessage, SpeechRate, SpeechVoice } from "@shared/types";
import { isIOS } from "./platform";

// Les vues dans la conversation (ticket 27) : leur phrase, quand on écoute une réponse.
speakViewsWith(spokenView);

/** La réponse lue, et son agent (pour la bande « Léa parle »). `SAMPLE` : l'exemple de la fiche d'un agent. */
export type Reading = { messageId: string; agentId?: string };
export const SAMPLE = "sample";

let reading: Reading | null = null;
/** La lecture en cours, et son dernier lot de morceaux (sur iPhone, l'identifiant que la voix d'iOS rend à la fin). */
let token = "";
let batch = "";
let count = 0;
const listeners = new Set<() => void>();
/** Chromium oublie de prévenir de la fin d'un morceau qu'on ne garde pas : on les garde jusqu'à la fin. */
let queued: SpeechSynthesisUtterance[] = [];

/**
 * Une réponse lue pendant qu'elle s'écrit : ce qui est déjà parti à la voix (`said`), si la suite peut encore venir
 * (`open`), si la voix a tout dit en attendant (`idle`), et la voix de son agent.
 */
let stream: { messageId: string; said: string[]; open: boolean; idle: boolean; voice?: AgentVoice } | null = null;
/** Les réponses vues pendant qu'elles s'écrivaient : seules celles-là se lisent toutes seules. */
const candidates = new Set<string>();
/** Les réponses qu'on ne lit plus toutes seules : lues, arrêtées, écoutées à la main, ou arrivées app derrière. */
const over = new Set<string>();

/** La vitesse des Réglages, sur cet appareil. */
let rate = 1;
void window.orion.preferences.get().then((p) => (rate = speechRateOf(p.speechRate)), () => {});
export function setSpeechRate(value: SpeechRate): void {
  rate = speechRateOf(value);
}

function set(next: Reading | null): void {
  reading = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useReading(): Reading | null {
  return useSyncExternalStore(subscribe, () => reading);
}

/** La lecture est finie (ou coupée par l'appareil) : rien d'autre ne part pour elle. */
function finish(): void {
  if (stream) over.add(stream.messageId);
  stream = null;
  token = batch = "";
  queued = [];
  set(null);
}

/** La voix a dit le dernier morceau envoyé : fini, sauf si la réponse s'écrit encore (la suite viendra). */
function drained(): void {
  if (stream?.open) stream.idle = true;
  else finish();
}

if (isIOS)
  window.orion.onSpeech((event) => {
    if (!batch || event.id !== batch) return;
    if (event.state === "end") drained();
    else finish();
  });

/** Lit une réponse ; celle qui était lue s'arrête. `text` : ce que la bulle affiche ; `voice` : celle de son agent. */
export function listen(message: ChatMessage, text = message.text, voice?: AgentVoice): void {
  stopListening();
  // Écoutée à la main : elle ne repart pas toute seule.
  over.add(message.id);
  const parts = utterances(spokenText(hidePaths(text)));
  if (parts.length) begin({ messageId: message.id, ...(message.agentId ? { agentId: message.agentId } : {}) }, parts, voice);
}

/** « Écouter un exemple » (fiche d'un agent) : une phrase, avec la voix choisie. */
export function listenSample(text: string, voice?: AgentVoice): void {
  stopListening();
  begin({ messageId: SAMPLE }, utterances(text), voice);
}

/** La fiche se ferme : l'exemple s'arrête (une réponse lue, non). */
export function stopSample(): void {
  if (reading?.messageId === SAMPLE) stopListening();
}

export function stopListening(): void {
  if (!reading) return;
  if (stream) over.add(stream.messageId);
  stream = null;
  token = batch = "";
  queued = [];
  set(null);
  if (isIOS) void window.orion.speech.stop().catch(() => {});
  else window.speechSynthesis?.cancel();
}

/**
 * « Lire ses réponses à voix haute » (ticket 23) : appelée à chaque changement d'une réponse dont l'agent a la case
 * cochée, dans la conversation ouverte (`text` : ce que la bulle affiche). Les phrases partent dès qu'elles sont finies,
 * pendant que l'agent écrit ; à la fin, la lecture se recale sur le texte final. Une lecture déjà en cours (une autre
 * réponse, « Écouter ») passe d'abord : celle-ci attend son tour. Rien pour une réponse en échec, arrêtée ou passée
 * (groupe), ni pour une réponse qui commence quand l'app n'est pas devant.
 */
export function follow(message: ChatMessage, text: string, voice: AgentVoice | undefined): void {
  if (over.has(message.id)) return;
  const status = message.status ?? "done";
  if (status === "running") candidates.add(message.id);
  if (!candidates.has(message.id)) return;
  const mine = stream?.messageId === message.id ? stream : null;
  if (status === "error" || status === "stopped" || status === "passed") {
    over.add(message.id);
    if (mine) {
      mine.open = false;
      if (mine.idle) finish();
    }
    return;
  }
  const final = status !== "running";
  const parts = utterances(spokenText(hidePaths(text)));
  if (!mine) {
    if (reading) return; // son tour viendra
    const { said, next } = followUp([], parts, final);
    if (!next.length) {
      if (final) over.add(message.id);
      return;
    }
    if (!inFront()) {
      over.add(message.id);
      return;
    }
    stream = { messageId: message.id, said, open: !final, idle: false, ...(voice ? { voice } : {}) };
    begin({ messageId: message.id, ...(message.agentId ? { agentId: message.agentId } : {}) }, next, voice);
    return;
  }
  const { said, next } = followUp(mine.said, parts, final);
  mine.said = said;
  mine.open = !final;
  if (next.length) {
    mine.idle = false;
    send(next, mine.voice, true);
  } else if (final && mine.idle) finish();
}

/** Seul l'appareil qu'on regarde lit tout seul : la fenêtre devant (Mac), l'app ouverte (iPhone). */
function inFront(): boolean {
  return document.visibilityState === "visible" && (isIOS || document.hasFocus());
}

function begin(next: Reading, parts: string[], voice: AgentVoice | undefined): void {
  token = `${next.messageId}:${++count}`;
  set(next);
  send(parts, voice, false);
}

/** Envoie des morceaux à la voix : une nouvelle lecture, ou la suite de celle en cours (`append`). */
function send(parts: string[], voice: AgentVoice | undefined, append: boolean): void {
  const sent = (batch = `${token}#${++count}`);
  if (!isIOS) return speakHere(parts, voice, append);
  // La voix de l'agent se retrouve dans la liste d'iOS : lue d'abord si elle ne l'est pas encore.
  const ready = voice?.name && !voices.length ? (loading ?? readVoices()) : Promise.resolve();
  void ready
    .then(() => {
      const id = matchVoice(voices, voice)?.id;
      return window.orion.speech.speak(sent, parts, { ...(id ? { voice: id } : {}), rate, ...(append ? { append: true } : {}) });
    })
    .catch(() => sent === batch && finish());
}

function speakHere(parts: string[], wanted: AgentVoice | undefined, append: boolean): void {
  const synth = window.speechSynthesis;
  if (!synth) return finish();
  const all = synth.getVoices();
  const mine = asVoices(all);
  const chosen = matchVoice(mine, wanted) ?? defaultVoice(mine);
  const voice = chosen ? all.find((v) => v.voiceURI === chosen.id) : undefined;
  const reader = token;
  const added = parts.map((part) => {
    const utterance = new SpeechSynthesisUtterance(part);
    utterance.lang = voice?.lang ?? "fr-FR";
    if (voice) utterance.voice = voice;
    utterance.rate = rate;
    utterance.onend = () => reader === token && utterance === queued.at(-1) && drained();
    // `interrupted` et `canceled` : une autre lecture, ou Arrêter. Le reste (pas de voix, erreur du système) finit tout.
    utterance.onerror = (e) => reader === token && e.error !== "interrupted" && e.error !== "canceled" && finish();
    return utterance;
  });
  queued = append ? [...queued, ...added] : added;
  for (const utterance of added) synth.speak(utterance);
}

// ---------------------------------------------------------------- Les voix de l'appareil

/** Sur Mac, les voix de la fenêtre : leur qualité se lit dans leur nom (« Audrey (Enhanced) »). */
function asVoices(list: SpeechSynthesisVoice[]): SpeechVoice[] {
  return list.map((v) => ({ id: v.voiceURI, name: v.name, language: v.lang.replace("_", "-"), quality: voiceQuality(v.name) }));
}

let voices: SpeechVoice[] = [];
let loading: Promise<void> | null = null;
const voiceListeners = new Set<() => void>();

function readVoices(): Promise<void> {
  const list = isIOS ? window.orion.speech.voices() : Promise.resolve(window.speechSynthesis ? asVoices(window.speechSynthesis.getVoices()) : []);
  const read = list.then(
    (found) => {
      voices = found;
      for (const listener of voiceListeners) listener();
    },
    () => {
      if (loading === read) loading = null;
    },
  );
  loading = read;
  return read;
}

// Sur Mac, les voix se chargent après le premier appel, et préviennent quand elles changent. Sur iPhone, la voix d'un
// agent se retrouve par son nom : la liste est lue tout de suite.
if (!isIOS) window.speechSynthesis?.addEventListener("voiceschanged", () => void readVoices());
void readVoices();

/** Les voix de l'appareil (la fiche d'un agent, « Sa voix ») : relues à l'ouverture, une voix a pu être téléchargée. */
export function useVoices(): SpeechVoice[] {
  useEffect(() => void readVoices(), []);
  return useSyncExternalStore(
    (listener) => {
      voiceListeners.add(listener);
      return () => voiceListeners.delete(listener);
    },
    () => voices,
  );
}
