/**
 * Prévenir l'utilisateur quand Orion n'est pas au premier plan : une réponse est prête, ou un agent attend son feu vert.
 * Et le rappel d'un rendez-vous, 10 minutes avant, même au premier plan (`notifyMeeting`).
 *
 * Deux moyens à la fois :
 * - une notification macOS (un clic rouvre la conversation ; un rappel a aussi « Fait » et « Plus tard », sous
 *   « Options », `reminderButtons`). macOS ne la délivre qu'à une app signée : une version de
 *   développement ou non signée reçoit l'événement `failed` (« Notifications are not allowed for this application »).
 *   On garde le dernier résultat (userData/notifications.json) pour le dire dans les Réglages.
 * - le Dock, qui ne demande aucune signature : un rebond, et un badge qui compte ce qui attend l'utilisateur.
 *   Le badge s'efface quand la fenêtre reprend le focus.
 * Sur iPhone et iPad, quand le service du serveur les prévient lui-même (push.ts), rien de tout ça : il le fait,
 * même app en veille, et une seule fois.
 */
import { app, Notification, shell, type BrowserWindow, type NotificationConstructorOptions } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BriefMeeting, ChatMessage, Conversation, NotificationStatus } from "../shared/types";
import { getAgent } from "./agents";
import { meetingAlert } from "./meetingText";
import { getPreferences } from "./preferences";
import { pushActive } from "./push";
import { listRoutines, reminderActionsAvailable, reminderDone, remindLater } from "./routines";
import { hidePaths } from "../shared/paths";
import { laterChoices, laterLine, reminderState } from "../shared/reminders";

export type NotifyDeps = {
  window: () => BrowserWindow | null;
  /** Ramène Orion au premier plan. */
  focus: () => void;
  /** Ouvre une conversation dans la fenêtre. */
  open: (conversationId: string) => void;
  /** Ouvre la page Aujourd'hui (le rappel d'un rendez-vous). */
  today: () => void;
  /** Ce que macOS a fait de la dernière notification a changé. */
  changed: (status: NotificationStatus) => void;
};

const SETTINGS_URL = "x-apple.systempreferences:com.apple.Notifications-Settings.extension";
const file = () => join(app.getPath("userData"), "notifications.json");

let status: NotificationStatus | null = null;
/** Réponses en cours : on prévient quand l'une d'elles se termine. */
const answering = new Set<string>();
/** Demandes de feu vert (et rappels) déjà signalés. */
const asked = new Set<string>();
/** Un rappel plus ancien que ça (Mac resté éteint) arrive sans notification. */
const REMINDER_FRESH_MS = 10 * 60_000;
/** Ce qui attend l'utilisateur depuis qu'il a quitté la fenêtre : le nombre du badge. */
let waiting = 0;
/** Notifications affichées : macOS retire celles que le ramasse-miettes détruit, on les garde donc en vie. */
const live = new Set<Notification>();

export function notificationStatus(): NotificationStatus {
  if (!status) {
    try {
      const saved = JSON.parse(readFileSync(file(), "utf8")) as NotificationStatus;
      status = saved.state === "ok" || saved.state === "blocked" ? saved : { state: "unknown" };
    } catch {
      status = { state: "unknown" }; // aucune notification encore envoyée
    }
  }
  return status;
}

function remember(next: NotificationStatus, deps: NotifyDeps): NotificationStatus {
  status = next;
  try {
    const tmp = file() + ".tmp";
    writeFileSync(tmp, JSON.stringify(next));
    renameSync(tmp, file());
  } catch {
    /* pas grave : le prochain essai le redira */
  }
  deps.changed(next);
  return next;
}

/**
 * Message d'un agent publié : prévenir si sa réponse vient de se terminer, s'il attend un feu vert ou une réponse, ou
 * si une de ses tâches planifiées vient d'envoyer un rappel.
 */
export function notifyUser(deps: NotifyDeps, conversation: Conversation, message: ChatMessage): void {
  if (message.role !== "assistant") return;
  const name = (message.agentId && getAgent(message.agentId)?.name) || "Orion";
  for (const approval of message.approvals ?? []) {
    if (approval.state !== "pending" || asked.has(approval.id)) continue;
    asked.add(approval.id);
    alert(deps, conversation.id, `${name} attend ton feu vert`, "Ouvre Orion pour voir ce qu'il veut faire.");
  }
  for (const question of message.questions ?? []) {
    if (question.state !== "pending" || asked.has(question.id)) continue;
    asked.add(question.id);
    alert(deps, conversation.id, `${name} te pose une question`, plain(question.question) || "Ouvre la conversation pour répondre.");
  }
  // L'agent d'une mission attend ta réponse (missions.ts) : une fois par question, si elle vient d'être posée.
  for (const mission of message.missions ?? []) {
    const key = `mission:${mission.id}:${mission.askedAt}`;
    if (mission.state !== "needs_input" || !mission.question || asked.has(key) || Date.now() - (mission.askedAt ?? 0) > REMINDER_FRESH_MS) continue;
    asked.add(key);
    alert(deps, conversation.id, `${getAgent(mission.to)?.name ?? "Ton agent"} a une question pour toi`, plain(mission.question));
  }
  // Le rappel d'une tâche planifiée arrive fini, écrit par le service : il prévient s'il vient d'arriver, pas au retour
  // d'un Mac resté éteint.
  // Une ligne discrète (rétablie, manquée, rien à signaler) ne prévient pas ; un échec, si.
  if (message.reminder) {
    const { outcome } = message.reminder;
    // « Déjà passée 4 fois cette heure-ci » (une routine sur événement) ne prévient pas ; « mise en pause », si.
    if (outcome === "recovered" || outcome === "missed" || outcome === "quiet" || outcome === "limited") return;
    // Un passage montré avant la fin (il attend un feu vert) : la réponse prévient une fois finie.
    if (message.status === "running") return;
    // Déjà fait ou reporté depuis un autre appareil : plus rien à annoncer.
    if (message.reminder.done || message.reminder.later) return;
    if (asked.has(message.id) || Date.now() - message.createdAt > REMINDER_FRESH_MS) return;
    asked.add(message.id);
    const body = outcome === "failed" ? `« ${message.reminder.name} » n'a pas pu se faire` : plain(message.text) || "Ton rappel est arrivé.";
    alert(deps, conversation.id, name, body, outcome ? undefined : reminderButtons(deps, message, name));
    return;
  }
  if (message.status === "running") {
    answering.add(message.id);
    return;
  }
  if (!answering.delete(message.id) || message.status !== "done") return;
  // Le travail d'un agent dans le fil d'une mission ne prévient pas (comme sur l'iPhone) : son compte rendu, ou sa question, le fera.
  if (conversation.mission && message.onServer) return;
  alert(deps, conversation.id, name, plain(message.text) || "Ta réponse est prête.");
}

/**
 * Un rendez-vous dans 10 minutes : le service vient d'en envoyer le rappel (le brief du matin, meetingText.ts). Le Mac
 * prévient lui-même, même fenêtre au premier plan : c'est une alarme, pas une nouvelle que l'app montre déjà. Sur iPhone,
 * le service l'a poussé par APNs, sauf si Orion était ouvert : seulement dans ce cas, l'app prévient. Le toucher ouvre la
 * page Aujourd'hui (« Rejoindre », la préparation).
 */
export function notifyMeeting(deps: NotifyDeps, meeting: BriefMeeting): void {
  const key = `rdv:${meeting.id}:${meeting.start}`;
  const text = meetingAlert(meeting, Date.now());
  if (!text || !getPreferences().notify || asked.has(key)) return;
  const focused = deps.window()?.isFocused() ?? false;
  if (pushActive() && !focused) return;
  asked.add(key);
  if (!focused) {
    waiting += 1;
    app.dock?.setBadge(String(waiting));
    app.dock?.bounce("informational");
  }
  void show(deps, text, () => {
    deps.focus();
    deps.today();
  });
}

/**
 * Le Mac vient de taper un code de connexion (ou d'ouvrir un lien) dans la page des agents (ticket #41) : « Code tapé
 * pour leboncoin.fr · SMS de LEBONCOIN ». Seulement quand Orion n'est pas au premier plan, sans badge : rien n'attend
 * l'utilisateur. Un clic ouvre la conversation.
 */
export function notifyLoginCode(deps: NotifyDeps, used: { site: string; link: boolean; from?: string; agent?: string; conversationId?: string }): void {
  if (!used.site || !getPreferences().notify || deps.window()?.isFocused() || pushActive()) return;
  const body = `${used.link ? "Lien de connexion ouvert" : "Code tapé"} pour ${used.site}${used.from ? ` · ${used.from}` : ""}`;
  void show(deps, { title: used.agent ?? "Orion", body }, () => {
    deps.focus();
    if (used.conversationId) deps.open(used.conversationId);
  });
}

/** Des boutons sur une notification (un rappel) : son identifiant, pour la remplacer, et ce que fait chaque bouton. */
type Buttons = { id: string; labels: string[]; onAction: (index: number) => void };

function alert(deps: NotifyDeps, conversationId: string, title: string, body: string, buttons?: Buttons): void {
  if (!getPreferences().notify || deps.window()?.isFocused() || pushActive()) return;
  waiting += 1;
  app.dock?.setBadge(String(waiting));
  app.dock?.bounce("informational");
  const options: NotificationConstructorOptions = buttons ? { title, body, id: buttons.id, actions: buttons.labels.map((text) => ({ type: "button", text })) } : { title, body };
  void show(
    deps,
    options,
    () => {
      deps.focus();
      deps.open(conversationId);
    },
    buttons?.onAction,
  );
}

const FAILED = "Ta réponse n'est pas passée. Ouvre Orion pour réessayer.";

/**
 * La notification d'un rappel qui arrive a les mêmes boutons que sa bulle (tickets 31 et 8) : « Fait », puis les choix
 * de « Plus tard » (macOS les range sous « Options »). Le bouton passe par le service, comme dans l'app ; la notification
 * est alors remplacée, sans son, par ce qui s'est fait (« C'est noté », « Je te le rappelle à 15 h 10 ») ou par ce qui
 * n'a pas marché. Rien sur un serveur qui ne sait pas le faire, ni pour une tâche qui n'est pas un rappel.
 */
function reminderButtons(deps: NotifyDeps, message: ChatMessage, title: string): Buttons | undefined {
  const key = message.reminder?.key;
  const routine = key ? listRoutines().find((r) => r.key === key) : undefined;
  if (!key || reminderState(message, routine, reminderActionsAvailable()).kind !== "open") return undefined;
  const labels = laterChoices().map((c) => c.label);
  return {
    id: message.id,
    labels: ["Fait", ...labels],
    onAction: (index) => {
      // Les heures se comptent au moment du clic : la notification a pu attendre.
      const choice = index > 0 ? laterChoices().find((c) => c.label === labels[index - 1]) : undefined;
      const task =
        index === 0
          ? reminderDone(key, true, message.id).then(() => "C'est noté")
          : choice
            ? remindLater(key, choice.at.getTime(), message.id).then(() => laterLine(choice.at.getTime(), routine?.timeZone ?? null))
            : Promise.reject(new Error("Choisis une heure à venir dans Orion."));
      void task.then(
        (text) => show(deps, { id: message.id, title, body: text, silent: true }),
        (e: unknown) => show(deps, { id: message.id, title, body: (e instanceof Error && e.message) || FAILED, silent: true }),
      );
    },
  };
}

/** Notification d'essai, depuis les Réglages : elle part même quand Orion est au premier plan. */
export function testNotification(deps: NotifyDeps): Promise<NotificationStatus> {
  return show(deps, { title: "Orion", body: "Les notifications marchent : Orion te préviendra ici." });
}

export async function openNotificationSettings(): Promise<void> {
  await shell.openExternal(SETTINGS_URL);
}

/** La fenêtre reprend le focus : plus rien n'attend, le badge s'efface. */
export function watchWindow(window: BrowserWindow): void {
  window.on("focus", () => {
    waiting = 0;
    app.dock?.setBadge("");
  });
}

/**
 * Affiche une notification et note ce que macOS en a fait. Résout avec ce résultat, ou l'état connu au bout de 5 s.
 * `onAction` : un de ses boutons (`actions`), par son rang.
 */
function show(deps: NotifyDeps, options: NotificationConstructorOptions, onClick?: () => void, onAction?: (index: number) => void): Promise<NotificationStatus> {
  if (!Notification.isSupported()) return Promise.resolve(remember({ state: "blocked", error: "Notifications non prises en charge.", at: Date.now() }, deps));
  return new Promise((resolve) => {
    const notification = new Notification(options);
    live.add(notification);
    const timer = setTimeout(() => resolve(notificationStatus()), 5000);
    notification.on("show", () => {
      clearTimeout(timer);
      resolve(remember({ state: "ok", at: Date.now() }, deps));
    });
    notification.on("failed", (_e, error) => {
      clearTimeout(timer);
      live.delete(notification);
      resolve(remember({ state: "blocked", error, at: Date.now() }, deps));
    });
    notification.on("click", () => {
      live.delete(notification);
      onClick?.();
    });
    if (onAction) {
      notification.on("action", (details: { actionIndex?: number } | undefined, index?: number) => {
        live.delete(notification);
        onAction(typeof details?.actionIndex === "number" ? details.actionIndex : (index ?? 0));
      });
    }
    notification.on("close", () => live.delete(notification));
    notification.show();
  });
}

/** Texte d'une notification : sans Markdown ni blocs de code, ni chemin de fichier, 140 caractères au plus. */
function plain(text: string): string {
  return hidePaths(text)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#*_>`|[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}
