/**
 * Les notifications du service du serveur (apps/sync/src/push.ts et watch.ts), pour être prévenu même quand l'appareil
 * qui a lancé la réponse dort :
 * - chaque réponse lancée ici lui est signalée (`watchRun`) : il suit le run et prévient quand elle est prête, ou qu'un
 *   agent attend un feu vert ou pose une question ;
 * - cet appareil dit s'il est au premier plan (`setForeground`) : tant qu'Orion est devant toi quelque part, rien ne
 *   part. Sur le Mac, une fenêtre active sans personne devant (aucune activité depuis 2 minutes) ne compte pas ;
 * - l'iPhone et l'iPad lui donnent leur jeton APNs (`setPushToken`, depuis apps/mobile/src/push.ts). Tant que le
 *   service les prévient, ils ne créent plus leurs propres notifications (`pushActive`, voir notify.ts) ;
 * - les boutons des notifications (« Autoriser une fois », « Refuser », ticket 8) : quand le service les annonce
 *   (`push-actions`), l'iPhone range l'adresse du service, sa clé d'appareil et son identifiant dans le Trousseau, après
 *   chaque inscription réussie, pour y répondre sans ouvrir l'app (`setActionAccess`) ; il les retire à la déconnexion.
 */
import { powerMonitor } from "electron";
import type { ChatMessage, Conversation } from "../shared/types";
import { getAgent } from "./agents";
import { getPreferences } from "./preferences";
import { callService, deviceId, onServiceReady, serviceHas } from "./sync";
import { serviceUrl } from "./sync";
import { onKeyForgotten, resolveSettings } from "./settings";

/** Un signe par minute tant qu'Orion est au premier plan : le service l'oublie au bout de 90 s. */
const HEARTBEAT_MS = 60_000;
const IDLE_S = 120;

let foreground = false;
let heartbeat: ReturnType<typeof setInterval> | undefined;
let token: string | null = null;
let registered = false;
/** iOS : demande l'autorisation et le jeton à iOS (apps/mobile/src/push.ts). Absent sur le Mac. */
let registrar: (() => void) | null = null;
let opener: (conversationId: string) => void = () => {};
/** iOS : ranger ou retirer l'accès des boutons des notifications dans le Trousseau (apps/mobile/src/push.ts). */
type ActionAccess = { set: (access: { url: string; token: string; device: string }) => Promise<void>; clear: () => Promise<void> };
let actionAccess: ActionAccess | null = null;

// Le service vient d'être joint (ou mis à jour) : il apprend où on en est.
onServiceReady(() => {
  void sendPresence();
  void syncToken();
});

/** Une réponse vient de partir (ou reprend) sur Hermes : le service la suit aussi. */
export function watchRun(conversation: Conversation, reply: ChatMessage): void {
  if (!serviceHas("watch") || !reply.runId || reply.onServer) return;
  const agent = reply.agentId ? getAgent(reply.agentId) : undefined;
  void callService("/runs/watch", {
    conversationId: conversation.id,
    messageId: reply.id,
    runId: reply.runId,
    agentName: agent?.name ?? "Orion",
    // L'agent qui répond : le service règle ses approbations selon son niveau de confiance (ticket 7), et l'historique
    // de la mémoire de Hermes dit qui a retenu quoi (ticket #19).
    ...(reply.agentId ? { agentId: reply.agentId } : {}),
    ...(conversation.kind === "group" ? { title: conversation.title } : {}),
    // Un profil dédié : le service a sa clé.
    ...(reply.profile ? { profile: reply.profile } : {}),
  }).catch((e: Error) => console.error(`Suivi par le serveur : ${e.message}`));
}

/** La fenêtre (ou l'app iOS) passe au premier plan, ou le quitte. */
export function setForeground(value: boolean): void {
  foreground = value;
  clearInterval(heartbeat);
  if (value) heartbeat = setInterval(() => void sendPresence(), HEARTBEAT_MS);
  void sendPresence();
}

async function sendPresence(): Promise<void> {
  const device = deviceId();
  if (!device || !serviceHas("push")) return;
  await callService("/presence", { device, foreground: foreground && idleSeconds() < IDLE_S }).catch(() => {});
}

function idleSeconds(): number {
  try {
    return powerMonitor.getSystemIdleTime();
  } catch {
    return 0;
  }
}

/** iOS : comment obtenir l'autorisation et le jeton, appelé quand le service sait prévenir. */
export function setPushRegistrar(register: () => void): void {
  registrar = register;
  void syncToken();
}

/** iOS : le jeton APNs de cet appareil, donné par iOS. */
export function setPushToken(value: string): void {
  token = value;
  void syncToken();
}

/** Réglages : les notifications ont été activées ou coupées. */
export function pushPreferencesChanged(): void {
  void syncToken();
}

async function syncToken(): Promise<void> {
  const device = deviceId();
  if (!registrar || !device || !serviceHas("push")) return;
  if (!getPreferences().notify) {
    void clearActionAccess();
    if (!registered) return;
    registered = false;
    await callService("/push/unregister", { device }).catch(() => {});
    return;
  }
  if (!token) return registrar();
  try {
    // `caps` : cette app sait répondre aux boutons des notifications (un service d'avant l'ignore).
    await callService("/push/register", { device, token, platform: "ios", caps: ["actions"] });
    registered = true;
    void giveActionAccess(device);
  } catch (e) {
    registered = false;
    console.error(`Notifications du serveur : ${(e as Error).message}`);
  }
}

/** iOS : comment ranger l'accès des boutons des notifications dans le Trousseau, et l'en retirer. */
export function setActionAccess(access: ActionAccess): void {
  actionAccess = access;
}

// Déconnecté (Se déconnecter, ou cet appareil déconnecté d'ailleurs) : les boutons ne doivent plus rien pouvoir.
onKeyForgotten(() => void clearActionAccess());

/**
 * Après une inscription réussie : l'adresse du service, la clé de cet appareil (`ord_…`, jamais celle de Hermes) et son
 * identifiant de synchro, pour que le code natif réponde aux boutons sans la webview. Sans `push-actions`, on les retire.
 */
async function giveActionAccess(device: string): Promise<void> {
  if (!actionAccess) return;
  const url = serviceUrl();
  const { token: key } = resolveSettings();
  if (!serviceHas("push-actions") || !url || !key.startsWith("ord_")) return clearActionAccess();
  await actionAccess.set({ url, token: key, device }).catch((e: Error) => console.error(`Boutons des notifications : ${e.message}`));
}

async function clearActionAccess(): Promise<void> {
  await actionAccess?.clear().catch((e: Error) => console.error(`Boutons des notifications : ${e.message}`));
}

/** Le service prévient cet appareil : il ne crée plus ses propres notifications. */
export function pushActive(): boolean {
  return registered && serviceHas("push") && getPreferences().notify;
}

export function onPushTap(open: (conversationId: string) => void): void {
  opener = open;
}

/** iOS : on a touché une notification du service. */
export function pushTapped(conversationId: string): void {
  opener(conversationId);
}

let todayOpener: () => void = () => {};

export function onTodayTap(open: () => void): void {
  todayOpener = open;
}

/** iOS : on a touché la notification du brief du matin (`open: "brief"`, apps/sync/src/brief.ts). */
export function todayTapped(): void {
  todayOpener();
}
