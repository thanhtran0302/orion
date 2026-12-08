# Orion iOS

Orion sur iPhone et iPad : les mêmes fonctions que l'app Mac ([apps/desktop](../desktop)), avec le même code. Toutes les fonctions, et ce qui change sur iOS : [docs/fonctions.md](../../docs/fonctions.md).

> **Statut** : version 0.1, distribuée par TestFlight.

## Comment c'est fait

L'app est une webview [Capacitor](https://capacitorjs.com) 8. Elle fait tourner **le code de l'app Mac, tel quel** :

- l'interface (`apps/desktop/src/renderer`), qui s'adapte au téléphone (`lib/platform.ts`, variantes `ios:` et `phone:` de `styles.css`) ;
- le processus principal (`apps/desktop/src/main`) et le preload, dans la même webview.

`vite.config.ts` branche ce code sur des équivalents iOS :

| Sur le Mac | Sur iOS |
|---|---|
| `electron` (fenêtre, IPC, safeStorage, Notification…) | `src/shims/electron.ts` |
| `node:fs` (fichiers de userData) | `src/shims/fs.ts` : tout est lu au démarrage, puis écrit au fil de l'eau |
| `fetch` de Node (sans CORS, flux SSE) | `src/fetch.ts` |
| `attachments.ts` (nativeImage, `textutil`) | `src/main/attachments.ts` |
| `updates.ts` (electron-updater) | `src/main/updates.ts` : les mises à jour passent par TestFlight |
| `mac.ts` (le terminal du Mac pour les agents) | `src/main/mac.ts` : rien sur iOS, les Réglages n'en parlent pas |
| `deviceNative.ts` (ce que les agents peuvent lire : OrionAccess.app, Notes, les dossiers du Mac) | `src/main/deviceNative.ts` : le plugin natif (`DeviceAccess.swift`, avec le `DeviceData.swift` du Mac), les dossiers choisis dans Fichiers |

Le reste passe par le plugin natif `ios/App/App/OrionNative.swift` : fichiers, clé du Trousseau, requêtes vers Hermes (URLSession), thème, badge, partage.

Une nouvelle fonction de l'app Mac arrive donc sur iOS sans rien faire, tant qu'elle n'utilise pas une nouvelle API d'Electron ou de Node. Sinon, il faut l'ajouter aux équivalents.

## Développer

Prérequis : Xcode stable (testé avec Xcode 27.1), Node.js 22, pnpm 10. Une bêta de Xcode suffit pour le simulateur, mais App Store Connect refuse les builds faits avec elle. Les dépendances de l'interface viennent de `apps/desktop` : installe-les aussi.

```bash
cd ../desktop && pnpm install
cd ../mobile && pnpm install
pnpm sync        # build de l'interface, puis copie dans le projet Xcode
pnpm open        # ouvre le projet dans Xcode, puis ▶︎ sur un simulateur ou ton iPhone
pnpm typecheck   # vérifie aussi le code du Mac avec les équivalents iOS
```

Après chaque modification du code (Mac ou iOS) : `pnpm sync`, puis relance depuis Xcode.

En Debug, Xcode affiche la console de la webview ; Safari (menu Développement) l'inspecte.

## Envoyer sur TestFlight

L'app existe dans App Store Connect (créée au premier envoi, le 20 octobre 2026). Pour chaque nouveau build :

```bash
pnpm testflight
```

Le script construit, archive, signe (signature automatique, équipe `ZZFMM59KZH`) et envoie. Il prend `/Applications/Xcode.app` même si `xcode-select` vise une bêta (autre Xcode : `DEVELOPER_DIR=… pnpm testflight`). Le numéro de build est la date et l'heure. Le build apparaît dans TestFlight après le traitement d'Apple, en général une dizaine de minutes.

Le script écrit ensuite ce numéro dans `ios.json`, à la racine du dépôt public [orion-releases](https://github.com/thanhtran0302/orion-releases) (avec `gh`). Les apps installées le lisent au lancement puis toutes les heures (`src/main/updates.ts`) : un build plus récent que le leur, envoyé depuis plus de 20 minutes, fait apparaître « Mettre à jour » en bas de la liste, qui ouvre TestFlight.

**Premier envoi** (déjà fait) : App Store Connect doit connaître l'app (`io.github.thanhtran0302.orion`, le même identifiant que l'app Mac). Xcode la crée depuis l'Organizer : **Distribute App**, puis **App Store Connect**. Il faut d'abord avoir accepté le dernier contrat de licence du programme sur <https://developer.apple.com/account>.

## Ce qui change par rapport au Mac

- **Messages vocaux** : champ vide, le micro remplace le bouton Envoyer. Un toucher lance l'enregistrement, et le texte s'écrit pendant que tu parles. Ensuite, tu l'envoies, tu le corriges dans le champ (crayon) ou tu l'annules. La reconnaissance vocale d'Apple transcrit sur l'iPhone quand il le peut : c'est gratuit, ça marche hors ligne, et rien ne part ailleurs. Seul le texte va à l'agent, avec une mention « message vocal » qui lui dit que la transcription a pu mal comprendre un mot. La bulle affiche « Message vocal » et la durée. Côté code : `startDictation`, `stopDictation` et `cancelDictation` du plugin natif, et `src/main/voice.ts`. La première fois, iOS demande l'accès au micro et à la reconnaissance vocale.
- **Parler à Orion d'un geste** (ticket #46) : l'action « Parler à Orion » (`ios/App/App/Talk.swift` : `TalkIntent`, `AgentEntity`, `OrionShortcuts`) pour le bouton Action, Siri (« Parle à Orion », « Dicte à Orion », « Parle à Léa dans Orion ») et l'app Raccourcis, dans la cible `App` (pas d'extension). Elle ne fait qu'ouvrir l'app et ranger la demande ; le plugin la remet au JavaScript seulement app au premier plan (événement `talk`, gardé jusqu'à ce qu'on l'écoute), comme le lien `orion://parler` (`CFBundleURLTypes` dans `Info.plist`, `appUrlOpen` de @capacitor/app). `src/talk.ts` les écoute après le premier rendu, puis c'est le code du Mac (`apps/desktop/src/main/talk.ts`). La dictée part avec `startDictation({ endpointMs: 1200, silenceMs: 8000 })` : elle s'arrête d'elle-même 1,2 s après le dernier mot (ou 8 s sans rien entendu), et l'événement `ended` porte `durationMs`. Les prénoms des agents arrivent à Siri par `talkTargets` (`src/main/talkNative.ts`). Réglages > Bouton Action et Siri : l'agent, « Envoyer quand je me tais ». Pas encore de bouton dans le Centre de contrôle (il demande une extension de widget).
- **Gestes** (`apps/desktop/src/renderer/src/lib/gestures.ts`) :
  - sur iPhone, une conversation arrive de la droite, et glisser depuis le bord gauche ramène à la liste, en suivant le doigt (`PhoneStack`) ;
  - sur iPhone, les menus et les fenêtres montent du bas de l'écran ; on les ferme en les tirant vers le bas ou en touchant à côté (`Sheet`) ;
  - sur iPhone, glisser une ligne de la liste vers la gauche sort « Options » et « Supprimer », et un appui long ouvre ses options ;
  - sur iPhone et iPad, glisser une réponse d'agent vers la droite y répond ;
  - sur iPhone, les réponses d'agent prennent toute la largeur : leurs actions (Répondre, Copier, Copier en Markdown, Sélectionner le texte) s'ouvrent par un appui long sur la bulle (`MessageSheet`), et Copier a aussi son bouton sous la bulle ;
  - « Copier » met dans le presse-papiers le texte, le HTML et du RTF (méthode `copy` du plugin natif, avec `html` : le RTF est fait par `NSAttributedString`), pour que Mail, Notes ou Gmail gardent la mise en forme ; un build d'avant ignore `html` et copie le texte ;
  - l'appui long et le glissement pour répondre vibrent un peu (méthode `haptic` du plugin natif).
- **Notifications** : Hermes n'envoie pas de notifications push, le service de synchro le fait ([apps/sync](../sync/README.md#les-notifications), avec une clé APNs à installer une fois). Il prévient même app fermée, quand une réponse est prête ou qu'un agent attend ton feu vert, et pas tant qu'Orion est au premier plan sur un de tes appareils. Toucher la notification ouvre la conversation (`src/push.ts`, `ios/App/App/AppDelegate.swift`, droit `aps-environment` dans `App.entitlements`). Sans clé APNs ni relais, Orion ne prévient que pendant qu'il est ouvert, ou dans la trentaine de secondes qu'iOS lui laisse en arrière-plan.
- **Applications** (Gmail, Slack, Notion…) : l'autorisation s'ouvre dans le navigateur intégré, par-dessus Orion. Le fournisseur revient sur compte.orionspace.app, pas sur l'iPhone : passer dans Safari pendant l'autorisation ne gêne plus rien. Touche « OK » pour revenir dans Orion, qui voit le nouveau compte tout seul (docs/connecteurs.md).
- **L'écran des agents** : le même que sur le Mac (bouton en haut à droite d'une conversation, ou « Prendre la main » sur la carte « À toi de jouer »), en portrait comme en paysage.
  - Un toucher fait un clic, deux doigts font défiler, et pincer zoome la page dans le navigateur de l'agent (noVNC).
  - « Clavier » ouvre celui de l'iPhone : ce qu'on tape passe par un champ caché, puis part à l'écran touche par touche (`lib/screenKeys.ts`). Un clavier physique d'iPad marche aussi, avec Tab, Échap et les flèches.
  - « Agrandir » montre l'écran en taille réelle : un doigt qui glisse déplace la partie visible, et un toucher reste un clic.
  - En paysage (un écran de moins de 500 points de haut), les commandes passent dans une colonne à droite, et l'écran prend toute la hauteur.
  - Le flux passe en `wss:` : c'est ce qu'accepte la politique de sécurité de `index.html`.
- **Ce que tes agents peuvent lire** (Réglages) : la position, les contacts, l'agenda, les rappels, les photos et des dossiers choisis dans Fichiers (iCloud Drive, Sur mon iPhone…), avec la fenêtre d'autorisation d'iOS la première fois (phrases dans `Info.plist`). Seulement pendant qu'Orion est ouvert. Pas les notes : iOS ne les ouvre à aucune app. Côté code : `src/main/deviceNative.ts`, `ios/App/App/DeviceAccess.swift`, et `apps/desktop/native/DeviceData.swift`, partagé avec le Mac (référencé par le projet Xcode). [docs/fonctions.md](../../docs/fonctions.md#ce-que-les-agents-peuvent-lire).
- **Pièces jointes** : photos, PDF, Word (.docx), ODT, RTF, HTML et texte. Le vieux format Word (.doc) et les .webarchive ne sont pas lus sur iOS.
- **Fichiers des agents** : « Télécharger » ouvre la feuille de partage (Enregistrer dans Fichiers, AirDrop, Mail…), au lieu du dossier Téléchargements du Mac (`src/main/downloads.ts`).
- **Se connecter** : la même page de connexion que sur le Mac : **Utiliser ton propre serveur** (l'adresse d'Orion Sync et la clé de l'API Hermes, sans compte), ou ton e-mail puis le code. Avec le code, iOS propose au-dessus du clavier le code reçu dans Mail, et coller les 6 chiffres d'un coup marche aussi. L'adresse d'orionspace.ai est fixée au build : `ORION_ACCOUNT_URL=… pnpm sync` pour un orionspace.ai local, et `pnpm testflight` l'ignore toujours.

## Tes données

Tout reste sur l'appareil, dans le dossier de l'app (`Application Support/Orion`), avec les mêmes fichiers que sur le Mac. Grâce à Orion Sync, sur ton serveur ([apps/sync](../sync/README.md)), tes agents et conversations sont les mêmes que sur le Mac. La clé de l'appareil est chiffrée avec une clé gardée dans le Trousseau d'iOS, qui ne quitte pas l'appareil : après une restauration sur un autre iPhone, Orion montre la page de connexion, et l'iPhone reçoit une nouvelle clé.

## Licence

MIT. Voir [LICENSE](LICENSE).

Hermes Agent est un projet de Nous Research, sous licence MIT lui aussi.
