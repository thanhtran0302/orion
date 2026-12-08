/**
 * Plugin natif d'Orion (ios/App/App/OrionNative.swift) : ce que la webview ne sait pas faire seule.
 * Tout passe par lui pour que le processus principal du Mac tourne ici sans changement : fichiers, Trousseau,
 * requêtes vers Hermes (sans CORS, flux SSE compris), récepteur des retours d'autorisation, apparence.
 */
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { BarItem } from "../../desktop/src/renderer/src/lib/nativeBar";
import type { DeviceKind, DevicePermission, SpeakOptions, SpeechEvent, SpeechVoice, VoiceOptions } from "../../desktop/src/shared/types";
import type { FileEntry } from "../../desktop/src/main/deviceText";

export type BootInfo = {
  /** Le contenu des fichiers de userData (Application Support/Orion), lus d'un coup au démarrage. */
  files: Record<string, string>;
  /** Clé AES-256 de safeStorage, gardée dans le Trousseau (base64). */
  key: string;
  version: string;
  /** Le numéro du build (la date et l'heure de son envoi sur TestFlight) : updates.ts le compare au dernier envoyé. */
  build: string;
  device: "iPhone" | "iPad";
  /** iPhone, iOS 26 et plus : la barre du bas de la liste peut être native, en Liquid Glass (`setBar`). */
  glass: boolean;
};

export type FetchHead = { id: string; status: number; headers: Record<string, string> };
export type FetchData = { id: string; data: string };
/** `code` reprend les codes d'erreur de Node (ENOTFOUND, ECONNREFUSED…) que lit `networkErrorMessage`. */
export type FetchEnd = { id: string; error?: string; code?: string };

export interface OrionNativePlugin {
  boot(): Promise<BootInfo>;
  writeFile(options: { name: string; data: string }): Promise<void>;
  removeFile(options: { name: string }): Promise<void>;

  /** `body` : du texte ; `bodyBase64` : des octets (un morceau de document). */
  fetch(options: { id: string; url: string; method: string; headers: Record<string, string>; body?: string; bodyBase64?: string }): Promise<void>;
  cancel(options: { id: string }): Promise<void>;


  setTheme(options: { theme: "system" | "light" | "dark" }): Promise<void>;
  /** Le texte, et la même chose mise en forme (`html`) : le plugin y ajoute du RTF. Une app d'avant le ticket 47 ignore `html`. */
  copy(options: { text: string; html?: string }): Promise<void>;
  setBadge(options: { count: number }): Promise<void>;
  open(options: { url: string }): Promise<void>;
  openSettings(options: { notifications?: boolean }): Promise<void>;
  /** La feuille de partage, pour un fichier : `data` en texte, ou en base64 avec `base64`. */
  share(options: { name: string; data: string; base64?: boolean }): Promise<{ completed: boolean }>;
  /** Télécharge un fichier dans un fichier (sans passer par la webview : il peut peser des Go), puis la feuille de partage. */
  download(options: { url: string; headers: Record<string, string>; name: string }): Promise<{ completed: boolean }>;
  /** Texte d'un document RTF (base64), lu par NSAttributedString. */
  extractText(options: { data: string; type: "rtf" }): Promise<{ text: string }>;
  /** Petite vibration (gestes de l'interface). */
  haptic(options: { style: "light" | "medium" | "selection" }): Promise<void>;
  /**
   * Messages vocaux : écoute le micro et transcrit (reconnaissance vocale d'Apple, sur l'iPhone quand il le peut). Avec
   * `endpointMs`, la dictée s'arrête d'elle-même après le dernier mot ; avec `silenceMs`, si rien n'est dit.
   */
  startDictation(options?: VoiceOptions): Promise<{ onDevice: boolean }>;
  stopDictation(): Promise<{ text: string; durationMs: number }>;
  cancelDictation(): Promise<void>;
  /**
   * « Écouter » une réponse : la voix française d'iOS dit les morceaux l'un après l'autre (événement « speech »). `voice` :
   * l'identifiant d'une voix de `speechVoices` ; `rate` : 1 pour la vitesse normale ; `append` : à la suite de la lecture
   * en cours, qui prend l'identifiant `id`.
   */
  speak(options: { id: string; parts: string[] } & SpeakOptions): Promise<void>;
  stopSpeaking(): Promise<void>;
  /** Les voix françaises installées (la fiche d'un agent, « Sa voix »). */
  speechVoices(): Promise<{ voices: SpeechVoice[] }>;
  /** La barre native du bas de la liste, en Liquid Glass (GlassBar.swift) : ses boutons, ou `null` pour la cacher. */
  setBar(options: { items: BarItem[] | null }): Promise<void>;
  /** « Parler à Orion » (Talk.swift) : la liste des agents, pour que Siri et Raccourcis proposent les bons prénoms. */
  talkTargets(options: { agents: { id: string; name: string }[] }): Promise<void>;

  /** Les données de l'iPhone pour les agents (DeviceData.swift) : l'autorisation d'iOS, sans rien demander. */
  accessStatus(options: { kind: DeviceKind }): Promise<{ permission: DevicePermission }>;
  /** La demande à iOS (sa fenêtre s'affiche la première fois), puis la réponse. */
  accessRequest(options: { kind: DeviceKind }): Promise<{ permission: DevicePermission }>;
  /** Lire ; rejette avec une phrase pour l'agent (ou « not_allowed »). */
  accessQuery(options: { kind: DeviceKind; args: Record<string, unknown> }): Promise<{ result: Record<string, unknown> }>;
  /** Ajouter, modifier ou supprimer (agenda, rappels, contacts ; `args.action`), après l'accord de l'utilisateur. */
  accessChange(options: { kind: DeviceKind; args: Record<string, unknown> }): Promise<{ result: Record<string, unknown> }>;
  /** Choisir un dossier dans Fichiers : son nom et son signet (base64), ou rien si l'utilisateur annule. */
  pickFolder(): Promise<{ name?: string; bookmark?: string }>;
  /** Un dossier partagé (son signet) et un chemin dedans. */
  folderInfo(options: { bookmark: string; path: string }): Promise<{ missing?: boolean; dir?: boolean; size?: number; modified?: number }>;
  folderList(options: { bookmark: string; path: string; limit: number }): Promise<{ entries: FileEntry[] }>;
  folderSearch(options: { bookmark: string; query: string; limit: number }): Promise<{ entries: FileEntry[] }>;
  /** Le fichier, en base64 (25 Mo au plus) ; iCloud le télécharge s'il le faut. */
  folderRead(options: { bookmark: string; path: string }): Promise<{ data: string }>;

  /**
   * Les boutons des notifications (OrionNotifications.swift, ticket 8) : l'adresse du service, la clé de cet appareil
   * et son identifiant de synchro, rangés dans le Trousseau (lisibles après le premier déverrouillage, cet appareil
   * seulement), pour répondre sans ouvrir l'app. `clearActionAccess` les retire.
   */
  setActionAccess(options: { url: string; token: string; device: string }): Promise<void>;
  clearActionAccess(): Promise<void>;

  addListener(event: "fetchHead", listener: (e: FetchHead) => void): Promise<PluginListenerHandle>;
  addListener(event: "fetchData", listener: (e: FetchData) => void): Promise<PluginListenerHandle>;
  addListener(event: "fetchEnd", listener: (e: FetchEnd) => void): Promise<PluginListenerHandle>;
  addListener(event: "dictation", listener: (e: { text?: string; ended?: boolean; error?: string; durationMs?: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: "dictationLevel", listener: (e: { level: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: "speech", listener: (e: SpeechEvent) => void): Promise<PluginListenerHandle>;
  addListener(event: "barAction", listener: (e: { id: string }) => void): Promise<PluginListenerHandle>;
  /** « Parler à Orion » : le bouton Action, Siri ou Raccourcis (gardé jusqu'à ce qu'on l'écoute). */
  addListener(event: "talk", listener: (e: { agentId?: string; agentName?: string }) => void): Promise<PluginListenerHandle>;
}

export const OrionNative = registerPlugin<OrionNativePlugin>("OrionNative");

let info: BootInfo | null = null;

export async function boot(): Promise<BootInfo> {
  info = await OrionNative.boot();
  return info;
}

export function bootInfo(): BootInfo {
  if (!info) throw new Error("Orion n'a pas encore démarré.");
  return info;
}
