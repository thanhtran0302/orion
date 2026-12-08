import type { CapacitorConfig } from "@capacitor/cli";
import { KeyboardResize } from "@capacitor/keyboard";

/** Même identifiant que l'app Mac (electron-builder.yml) : définitif, à ne plus changer après la première version. */
const config: CapacitorConfig = {
  appId: "io.github.thanhtran0302.orion",
  appName: "Orion",
  webDir: "dist",
  ios: {
    // Les zones sûres (encoche, indicateur d'accueil) sont gérées en CSS avec env(safe-area-inset-*).
    contentInset: "never",
    // Pas de rebond élastique sur toute la page : seules les listes et le fil défilent.
    scrollEnabled: false,
    limitsNavigationsToAppBoundDomains: false,
  },
  plugins: {
    // Le clavier rétrécit la webview : le champ de saisie reste au-dessus, sans calcul en CSS.
    Keyboard: { resize: KeyboardResize.Native, resizeOnFullScreen: true },
    // Réponse prête au premier plan : la bannière s'affiche quand même (dans le navigateur intégré, par exemple).
    LocalNotifications: { presentationOptions: ["banner", "list", "sound", "badge"] },
    // Notifications du serveur (apps/sync/src/push.ts) : rien au premier plan, l'app montre déjà la réponse.
    PushNotifications: { presentationOptions: [] },
    // Les requêtes vers Hermes passent par le plugin natif d'Orion (flux SSE compris), pas par CapacitorHttp.
    CapacitorHttp: { enabled: false },
  },
};

export default config;
