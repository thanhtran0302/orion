/**
 * Les notifications du serveur sur iPhone et iPad (APNs, voir apps/sync/src/push.ts). Quand le service sait prévenir,
 * on demande à iOS l'autorisation (la même que pour les notifications d'Orion) et le jeton de l'appareil, qu'on donne
 * au service par apps/desktop/src/main/push.ts. Toucher une notification ouvre sa conversation, ou la page Aujourd'hui
 * pour le brief du matin. Ses boutons (« Autoriser une fois », « Refuser ») sont traités par le code natif, même app
 * fermée (OrionNotifications.swift) : on lui confie seulement l'accès au service, dans le Trousseau.
 */
import { PushNotifications } from "@capacitor/push-notifications";
import { pushTapped, setActionAccess, setPushRegistrar, setPushToken, todayTapped } from "../../desktop/src/main/push";
import { OrionNative } from "./native";

export function listenForPush(): void {
  void PushNotifications.addListener("registration", ({ value }) => setPushToken(value));
  void PushNotifications.addListener("registrationError", ({ error }) => console.error(`Notifications du serveur : ${error}`));
  // Le plugin garde le toucher qui a ouvert l'app jusqu'à ce qu'on l'écoute.
  void PushNotifications.addListener("pushNotificationActionPerformed", ({ notification }) => {
    const data = notification.data as { conversationId?: unknown; open?: unknown } | undefined;
    if (data?.open === "brief") todayTapped();
    else if (typeof data?.conversationId === "string") pushTapped(data.conversationId);
  });
  // Avant l'inscription : elle range l'accès des boutons dès qu'elle réussit.
  setActionAccess({ set: (access) => OrionNative.setActionAccess(access), clear: () => OrionNative.clearActionAccess() });
  setPushRegistrar(() => void register());
}

async function register(): Promise<void> {
  try {
    let { receive } = await PushNotifications.checkPermissions();
    if (receive === "prompt" || receive === "prompt-with-rationale") receive = (await PushNotifications.requestPermissions()).receive;
    if (receive === "granted") await PushNotifications.register();
  } catch (e) {
    console.error(`Notifications du serveur : ${(e as Error).message}`);
  }
}
