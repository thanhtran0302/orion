# Orion Desktop

Orion est une app macOS pour parler à ton agent [Hermes Agent](https://github.com/NousResearch/hermes-agent) (Nous Research).

L'agent tourne sur ton serveur. Orion est son client : conversations, agents, groupes, applications connectées. L'app parle à ton serveur, où Orion Sync relaie vers Hermes. Avec un compte Orion, elle parle aussi à compte.orionspace.app, seulement pour te connecter (ton e-mail et un code) ; avec ton propre serveur, à rien d'autre. Aucune conversation ne passe ailleurs.

Orion est un projet indépendant, sans lien avec Nous Research.

> **Statut** : version 0.2, macOS seulement (Trousseau, `textutil`, notifications).
> - Signée (Developer ID) et notarisée par Apple : télécharge le `.dmg` sur [orion-releases](https://github.com/thanhtran0302/orion-releases/releases/latest) et glisse Orion dans Applications. Elle se met à jour seule.
> - Pour développer : `pnpm dev`, mais pas en même temps que l'app installée (mêmes fichiers de données).
> - Publier une version : [docs/empaquetage.md](docs/empaquetage.md#5-publier-une-version-depuis-le-mac).
>
> Toutes les fonctions, sur Mac et iOS, expliquées avec des schémas : [docs/fonctions.md](../../docs/fonctions.md).

## Prérequis

- Un Mac, avec Node.js 22 ou plus récent et [pnpm](https://pnpm.io) 10.
- **Hermes Agent 0.22 ou plus récent**, avec son API server activée.
- **Orion Sync** devant lui, sur le même serveur, en HTTPS. Le Mac ne parle plus directement à Hermes. Deux façons :
  - **Ton propre serveur, sans compte** : Orion Sync avec la fonction `key-signin` (sa version de ce dépôt), installé à la main ([apps/sync](../sync/README.md#installer-sur-le-serveur)), avec `HERMES_API_KEY` égal à l'`API_SERVER_KEY` de Hermes.
  - **Avec un compte Orion** : Orion Sync 0.13.0 ou plus récent, relié à ton compte. Chez un client, une commande installe tout, avec un code d'installation donné par OrionSpace.

### Activer l'API server de Hermes

Sur la machine de Hermes, ajoute ces lignes à `~/.hermes/.env` :

```bash
API_SERVER_ENABLED=true
API_SERVER_KEY=<ta clé>
```

Génère une clé longue avec `openssl rand -hex 32`. Puis relance le gateway :

```bash
hermes gateway restart
```

L'API écoute sur `127.0.0.1:8642`, et Orion Sync, sur la même machine, la relaie. Pour publier le serveur en HTTPS (nginx, Cloudflare), suis [docs/serveur-distant.md](docs/serveur-distant.md).

## Installation

Pour l'utiliser : télécharge le `.dmg` sur [orion-releases](https://github.com/thanhtran0302/orion-releases/releases/latest) (`arm64` pour Apple Silicon, `x64` pour Intel), ouvre-le, et **glisse Orion dans Applications depuis le Finder**. Une app lancée sans ce glissement tourne depuis une copie isolée par macOS et ne peut pas se mettre à jour : Réglages, Avancé, le dit.

Pour la développer, dans ce dossier :

```bash
pnpm install
pnpm dev
```

- `pnpm dev` lance l'app en mode développement. L'interface se recharge à chaud, et l'app redémarre seule si le processus principal change.
- `pnpm install` renomme aussi l'`Electron.app` de développement en « Orion », pour le Dock, et lui donne les phrases que macOS montre quand Orion demande un accès (`scripts/dev-app-name.mjs`).
- `pnpm dev`, `pnpm build` et `pnpm dist` construisent d'abord `OrionAccess.app` (`scripts/build-access.mjs`, avec `swiftc`) : le petit programme qui lit la position, les contacts, l'agenda, les rappels et les photos pour les agents, quand l'utilisateur le permet (`native/`, `src/main/deviceNative.ts`). Sans Xcode ni ses outils, Orion marche sans ces données.

Autres commandes :

```bash
pnpm build && pnpm start                       # à partir du build
pnpm typecheck                                 # vérification des types
pnpm test                                      # tests (le juge des commandes du terminal du Mac, le texte des données de l'appareil…)
APPLE_KEYCHAIN_PROFILE=orion-notary pnpm dist   # .dmg et .zip signés et notarisés, dans release/
```

## Premier lancement

Orion s'ouvre sur la page de connexion. Deux façons d'entrer :

**Ton propre serveur, sans compte** : touche **Utiliser ton propre serveur**, puis donne :

1. L'**adresse du serveur** : celle d'Orion Sync, par exemple `https://orion.exemple.fr` (`https://` est ajouté s'il manque). Pas le port 8642 de Hermes.
2. La **clé de l'API Hermes** : l'`API_SERVER_KEY` de `~/.hermes/.env`.

Orion vérifie que c'est bien Orion Sync (`/orion/v1/health`, avec `key-signin`), puis le serveur échange la clé de Hermes contre une **clé d'appareil** à cet appareil (`POST /orion/v1/auth/key`). La clé de Hermes ne sert qu'une fois : Orion ne la garde pas. Une mauvaise clé, une adresse qui n'est pas Orion Sync ou un serveur pas à jour ont chacun leur message.

**Avec un compte Orion** :

1. Ton **e-mail**, puis **Recevoir un code**.
2. Les **6 chiffres** reçus par e-mail. Coller le code marche ; l'envoi part tout seul au 6e chiffre.
3. Orion retrouve ton serveur tout seul (compte.orionspace.app), s'y inscrit et reçoit sa propre **clé d'appareil**. Si ton compte n'a pas encore de serveur, la page dit « On prépare ton serveur », avec **Réessayer**.

Dans les deux cas, la clé de l'appareil est chiffrée avec le Trousseau, puis tes conversations arrivent. Après **Se déconnecter**, la page revient sur la même façon d'entrer.

Ensuite, dans les Réglages (⌘,) :
- **Compte** : ton e-mail (ou l'adresse de ton serveur) et **Se déconnecter**.
- **Appareils** : tes appareils connectés, leur dernière visite, et **Déconnecter** pour en couper un (un téléphone perdu, par exemple). Un appareil déconnecté revient à la page de connexion.

**En développement** :
- `pnpm dev` utilise le même dossier de données que l'Orion installé (`~/Library/Application Support/Orion`) : ne lance pas les deux en même temps. Pour un dossier à part : `pnpm build`, puis `node_modules/.bin/electron . --user-data-dir=/tmp/orion-dev`.
- Pour un orionspace.ai local (`pnpm dev` dans [apps/account](../account/README.md)), crée un fichier `.env` dans ce dossier :

  ```
  ORION_ACCOUNT_URL=http://localhost:8787
  ```

  Il n'est lu qu'en développement, jamais dans une app empaquetée. Il est dans `.gitignore` : ne le commite jamais, et donne-lui les permissions 600 (`chmod 600 .env`).

## Fonctionnalités

- **Conversations** : chaque conversation a sa session sur le serveur, donc Hermes garde le contexte. Tu suis la réponse en direct : texte, outils utilisés, demandes d'approbation. Le bouton Stop arrête tout. Une tâche encore en cours à la fermeture est reprise au lancement suivant. Si la dernière réponse échoue ou s'interrompt, « Réessayer » la refait dans la même bulle (dans un groupe mené par Orion Sync, c'est le service qui refait le tour). « Copier » copie une réponse (au survol sur Mac, sous la bulle sur iPhone) ou ton propre message (au survol sur Mac), mise en forme pour Mail, Notes ou Gmail et en texte propre pour le reste, les blocs d'Orion réécrits sans JSON ni chemin de fichier (`src/shared/copy.ts`, `src/renderer/src/lib/copy.tsx`) ; le clic droit sur un message propose aussi « Copier en Markdown ». Un tableau large défile de côté, s'ouvre en grand avec un zoom, et se copie pour un tableur (`TableTools.tsx`).
- **Question à côté** (⌘J, la bulle « ? » en haut à droite ; sur iPhone, le menu de l'en-tête ou l'appui long sur une réponse) : une question sur la conversation (« C'est quoi FTTH ? »), posée dans un panneau à côté, même pendant que l'agent travaille. Sur un passage sélectionné d'une réponse : « Expliquer », « Raccourcir » ou « Ton » (plus simple, plus poli, plus direct, plus chaleureux ; « Plus… » sur iPhone). Ni la question ni la réponse n'entrent dans la conversation ou dans la session de l'agent : chaque question tourne dans une session jetable qui reçoit la fin de la conversation (`conversation_history` de `/v1/runs`), supprimée ensuite. L'agent n'y fait rien : au premier outil ou feu vert, il s'arrête, et l'app propose de poser la question dans la conversation. La réponse se copie, va dans ton message, et compte dans l'utilisation de la semaine. Le panneau fermé, tout est effacé. Côté code : `src/main/aside.ts`, `src/main/asideText.ts`, `src/renderer/src/components/AsidePanel.tsx`.
- **Fils** (ticket 24) : « Continuer dans un fil » sur un message (clic droit, appui long sur iPhone) ou « Nouveau fil » dans le menu de l'en-tête ouvre, dans une conversation directe, une conversation à côté avec le même agent, qui répond pendant que la conversation d'origine travaille. Trois fils au plus ; sous leur agent dans la liste, avec « Fil de « … » · Revenir » ; « Rapporter dans la conversation », « Fermer le fil ». Son premier message reçoit la fin de la conversation d'origine. Supprimer la conversation supprime ses fils. Côté code : `src/shared/threads.ts`, `src/main/threadText.ts`. [docs/fonctions.md](../../docs/fonctions.md#les-fils).
- **Jev** (si le serveur l'annonce) : en conversation directe, « C'est plutôt pour Gabrielle · Lui demander » sous un message qu'un autre agent traiterait mieux (l'agent d'ici répond quand même) ; et la question à côté qui demande d'agir est reconnue tout de suite. Côté code : `src/main/jev.ts`, et [apps/sync](../sync/README.md#le-bon-agent-et-la-question-à-côté).
- **Approbations** : quand l'agent veut faire une action sensible, une carte te demande : autoriser une fois, pour toute la conversation, ou refuser. Seuls les choix que Hermes accepte pour cette demande s'affichent.
- **Questions de l'agent** : quand il a besoin de toi pour continuer (une ville, une date, une option), une carte affiche sa question et ses choix (4 au plus, avec son conseil). Un clic répond, ou plusieurs cases puis Envoyer, ou une réponse libre. La tâche reprend aussitôt.
- **Sous-tâches et « En cours »** : un agent peut lancer des sous-tâches en arrière-plan (delegate_task de Hermes), qui continuent après sa réponse. Une carte sous la réponse les montre (chaque tâche, le chrono, « Arrêter »), et l'écran « En cours » (la pastille « 2 en cours » en haut de la liste, quand quelque chose travaille) liste tout ce qui travaille, sur tous tes appareils. Quand les résultats reviennent, l'agent reprend la main tout seul pour donner la suite. Avec Orion Sync, c'est le service qui les suit et relance l'agent, même app fermée (`apps/sync/src/delegations.ts`) ; sans lui, l'app, tant qu'elle est ouverte. Hermes n'a pas de commande pour les arrêter : « Arrêter » le demande à l'agent, en quelques secondes. Côté code : `src/main/delegations.ts`, `src/main/ongoing.ts`, `src/renderer/src/components/Delegations.tsx` et `OngoingPage.tsx`.
- **Rien ne part sans ton feu vert** : un mail ou un message qu'un agent veut envoyer par tes applications attend ta décision, avec l'aperçu exact (compte, destinataires, sujet, texte, pièce jointe) dans la fenêtre « Avant que ça parte », qui s'ouvre d'elle-même, et une notification. Il faut Orion Sync 0.26.0 ([apps/sync](../sync/README.md#les-envois-en-ton-nom)). Côté code : `src/main/sends.ts`, `src/renderer/src/components/Sends.tsx`.
- **Les attentes** : quand un agent attend une réponse par mail (une candidature), une ligne « J'attends : … · Annuler » sous sa réponse ; ton serveur surveille tes mails et l'agent reprend tout seul quand elle arrive, ou à la date limite. Il faut Orion Sync 0.25.0 ([apps/sync](../sync/README.md#les-attentes)). Au-dessus du champ de saisie, une pastille tant qu'une attente est ouverte dans la conversation, qui se déplie (`WaitPill.tsx`). Dans un groupe mené par le service, il faut `waits-led`, sinon la consigne n'en parle pas. Côté code : `src/main/waits.ts`, `src/shared/waits.ts`, le bloc dans `Proposals.tsx`.
- **Le brief du matin** (le menu en bas à gauche, « Aujourd'hui ») : une fois allumé, ton serveur lit tes nouveaux mails et ton agenda toutes les 30 minutes, sans faire travailler tes agents, et prépare la page Aujourd'hui : ce qui t'attend dans Orion (feux verts, questions, envois, routines en échec), ta journée (avec « Rejoindre » pour une visio ; avec `brief-meetings`, « Pour préparer » replié sous un rendez-vous dans moins de 4 heures, et un rappel 10 minutes avant : le serveur le pousse à l'iPhone et le marque dans la fiche, le Mac prévient en la recevant, `src/main/meetingText.ts`), tes mails importants et pourquoi (« Préparer une réponse » : Orion écrit un brouillon dans Gmail ; « Ignorer »), ce que tes routines ont fait cette nuit et les idées. Elle s'ouvre toute seule une fois par jour quand elle a quelque chose ; une pastille « Aujourd'hui » dit qu'elle a du neuf ; une notification le matin, à l'heure choisie (Réglages, « Le brief du matin », avec ce qui compte pour toi). Il faut Orion Sync 0.27.0 ([apps/sync](../sync/README.md#le-brief-du-matin)). Côté code : `src/main/brief.ts`, `src/renderer/src/components/TodayPage.tsx`, `src/renderer/src/lib/brief.ts`.
- **Routines** (le menu en bas à gauche) : ce que tes agents font tout seuls, à heure fixe, un rappel écrit tel quel ou une tâche que l'agent fait vraiment, dont le résultat arrive dans une conversation avec une notification. Tu les crées en le demandant à un agent (une carte « Programmé » sous sa réponse : Modifier, Pause, Annuler), dans la page Routines, ou depuis le menu d'une conversation (« Programmer une routine »). La fiche change tout : nom, message ou consigne, horaire (une fois, chaque jour, certains jours, toutes les N minutes), conversation ; et Pause, Lancer maintenant, Supprimer, les derniers passages. La page les range (À regarder, Actives, En pause, Terminées) et a une vue Semaine. En haut, les idées de la nuit : ce que tu demandes souvent, qu'Orion propose de faire tout seul (« Oui », « Non merci »). Un échec prévient ; un passage manqué ou une routine rétablie laisse une ligne discrète. Les heures sont celles de ton fuseau, pas celles du serveur ; en voyage, Orion propose de garder l'heure de chez toi ou de passer à l'heure d'ici. Il faut Orion Sync 0.21.0 ([apps/sync](../sync/README.md#les-routines)). Côté code : `src/main/routines.ts`, `src/shared/schedule.ts`, `src/renderer/src/components/RoutinesPage.tsx`, `RoutineDialog.tsx` et `RoutineCard.tsx`.
- **Fichiers des agents** : quand un agent fait un document pour toi (un PDF, un tableur, une présentation…), une carte à son nom s'affiche avec « Télécharger » ; sur le Mac, il arrive dans Téléchargements, sur iPhone dans la feuille de partage. Un chemin de fichier écrit dans une réponse devient lui aussi un bouton à son nom. Il faut le service Orion Sync et le tableau de bord de Hermes (`hermes serve`, comme l'écran des agents) : `apps/sync/src/files.ts`, `src/main/files.ts`, `src/renderer/src/components/Files.tsx`.
- **Rien de technique à l'écran** : ni chemin de fichier, ni nom de serveur, de logiciel, de modèle ou de fournisseur, ni commande, ni erreur brute du serveur (`src/shared/paths.ts`, `src/shared/errors.ts`, et la consigne des agents dans `persona.ts`). Sauf pour le créateur d'Orion, dont le serveur annonce `creator` ([apps/sync](../sync/README.md#le-serveur-du-créateur)) : ses agents lui parlent des coulisses quand il parle d'Orion, et le vrai nom du moteur s'affiche (`src/main/selfText.ts`, `src/renderer/src/lib/creator.ts`). Une demande de feu vert dit ce que l'agent veut faire en mots simples ; la commande reste repliée sous « Voir le détail ».
- **Utilisation** (Réglages) : la part de ta limite de la semaine que tes agents ont utilisée, en pourcentage, par agent et jour par jour, et les semaines d'avant. Remise à zéro le lundi à 00:00. La limite (50 $ par semaine par défaut) se règle dans Réglages, Avancé, la même sur tous tes appareils ; la dépasser n'arrête rien (`src/shared/week.ts`, `src/main/usage.ts`).
- **Pièces jointes** : les images sont réduites et envoyées à l'agent. Pour les documents (PDF, Word, RTF, ODT, HTML, texte), Orion extrait le texte sur ton Mac.
- **Documents** : chaque fichier que tu envoies est gardé sur ton serveur, avec son texte, et tes agents s'en resservent : avant de te demander un document (CV, pièce d'identité, justificatif), ils regardent s'ils l'ont déjà et s'il est à jour, et te demandent seulement confirmation. En le lisant, l'agent le décrit (catégorie, description, date du document). La page Documents (le menu en bas à gauche) les montre, avec un aperçu (image, pages d'un PDF, ou texte), et de quoi les télécharger, les renommer, en mettre une nouvelle version, les supprimer ou en ajouter. Il faut le service Orion Sync ([apps/sync](../sync/README.md#les-documents)). Côté code : `src/main/documents.ts`, `src/renderer/src/components/DocumentsPage.tsx`, `DocumentViewer.tsx` et `PdfView.tsx`.
- **Agents** : Orion, l'agent maître, peut tout faire avec les outils du serveur. Tu crées d'autres agents avec un prénom, un rôle, une mission et une couleur. Orion peut aussi en proposer : rien n'est créé sans ton clic.
- **Groupes** : plusieurs agents dans la même conversation. Seuls ceux que la question concerne participent : à plusieurs, ils se concertent puis l'un d'eux répond pour tous. Ou sur @mention, d'un agent ou d'un groupe entier.
- **Épinglés** : un bandeau en haut de la liste. Orion y est toujours le premier, plus grand, avec son halo, son étoile et son état. Ensuite les agents, groupes ou conversations que tu épingles depuis leur menu (« … », ou appui long sur iPhone), plus petits. Ils quittent la liste, et l'épinglage (`pinnedAt`) suit tes autres appareils par la synchro.
- **Mémoire** : celle de Hermes pour Orion, et une mémoire propre à chaque agent, gardée sur ton Mac. La fiche d'Orion lit celle de Hermes par Orion Sync, en moins d'une seconde ([plus bas](#agents-mémoire-et-groupes)).
- **Savoir-faire** (le menu en bas à gauche) : les méthodes que tes agents suivent pour une tâche qui revient (réserver un train, résilier un abonnement). « Installés » : ce qu'a ton serveur, par origine (écrits pour toi, ajoutés, de base), et qui s'en sert ; un toucher montre la méthode, change qui s'en sert, la modifie ou la supprime. « Trouver » : une vitrine (tous les jours, technique, fournis avec ton serveur) et la recherche dans les catalogues de la communauté, avec un aperçu et la vérification du serveur avant d'installer. « Nouveau » : écrire le tien. Chaque fiche d'agent a un onglet « Savoir-faire » ; quand tu demandes à un agent de retenir comment faire, il propose une carte « Créer le savoir-faire ». Il faut Orion Sync 0.37.0 ([apps/sync](../sync/README.md#les-savoir-faire)). Côté code : `src/main/skills.ts`, `src/renderer/src/components/SkillsPage.tsx`, `SkillDialogs.tsx`, et `SkillProposal` dans `Proposals.tsx`.
- **Profil dédié** (facultatif) : un agent peut avoir son propre profil Hermes, avec sa mémoire, ses skills et son ordinateur.
- **Applications connectées** : Gmail, Agenda, Drive, GitHub, Notion, Slack, Linear… Un clic ouvre l'autorisation dans ton navigateur, au nom d'OrionSpace, et plusieurs comptes par application. Quand un agent a besoin d'une application qui n'est pas connectée, ou dont le compte a expiré, il affiche une carte « Connecter » dans sa réponse ; une fois connecté, il reprend la tâche tout seul.
- **Réponses mises en page** : titres, tableaux, encadrés, et fiches avec photo, prix et lien pour les annonces, produits ou lieux.
- **Le terminal de ton Mac** (facultatif, Réglages, « Ce Mac ») : les agents lancent des commandes sur ton Mac. La lecture passe seule ; ce qui modifie quelque chose ou touche à des fichiers sensibles attend ton feu vert, une fois ou pour toujours, et tout se retire ou se coupe d'un clic. Il faut le service Orion Sync ([apps/sync](../sync/README.md#le-terminal-du-mac)). Côté code : `src/main/mac.ts`, `src/main/macCommand.ts`, `src/renderer/src/components/MacApproval.tsx`.
- **Le navigateur de ton Mac** (facultatif, Réglages, « Ce Mac ») : les agents naviguent dans ton navigateur (Dia, Chrome 144 ou plus), dans une fenêtre à eux, avec tes comptes, tant qu'Orion est ouvert. Il faut cocher « Allow remote debugging » dans l'onglet qu'Orion ouvre, puis « Autoriser ». Orion s'en sert sauf refus dans sa fiche ; les autres agents, si leur fiche le dit. Tu peux prendre la main dans cette fenêtre. Pendant qu'un agent navigue, une bande en haut de l'écran (« Léa utilise Dia ») et une icône dans la barre des menus le montrent, avec **Prendre la main** et **Arrêter**. Il faut le service Orion Sync ([apps/sync](../sync/README.md#le-navigateur-du-mac)). Côté code : `src/main/browserControl.ts`, `src/main/macBrowser.ts`, `src/main/browserBand.ts` (la bande et l'icône, page `src/renderer/band.html`).
- **Réglages** (le menu en bas à gauche, ou ⌘,) : ton prénom, le tutoiement ou le vouvoiement, le thème, la taille du texte, les notifications.

Raccourcis : ⌘N nouvelle conversation · ⌘, réglages · ⌘J question à côté · Entrée envoyer · Maj + Entrée nouvelle ligne.

## Ce qui dépend de ton serveur

Orion n'ajoute aucun outil : l'agent a ceux de ton Hermes. Certaines fonctions demandent donc un peu de préparation côté serveur.

### Tâches discrètes

Hermes n'a pas d'API pour la mémoire. Avec Orion Sync 0.20.0 ou plus (fonction `memory`), le service la lit par le tableau de bord de Hermes, sans l'agent ([apps/sync](../sync/README.md#la-mémoire-de-lagent)). Sans lui, Orion fait lancer une courte commande `python` à l'agent, dans une session temporaire supprimée ensuite (`src/main/quiet.ts`), et lit le résultat exact de l'outil : rien n'est recopié par le modèle. Ajouter ou retirer un souvenir passe toujours par l'outil `memory` de l'agent, dans une telle session.

Pour la commande, il faut donc :
- que l'agent ait un terminal, avec `python` sur le serveur, qui voie les fichiers de Hermes (pas le bac à sable) ;
- que ces commandes ne demandent pas d'approbation. Sinon, Orion arrête la tâche et te propose de passer par une conversation.

### Questions de l'agent

Elles passent par l'outil `clarify` de Hermes, qui n'est pas activé par défaut pour l'API (la CLI et Discord l'ont). Sur le serveur :

```bash
hermes tools enable clarify --platform api_server
```

Sans lui, l'agent pose sa question dans sa réponse, en texte.

### Les applications connectées

Gmail, Agenda, Drive, Slack, Notion, Linear, GitHub… passent par **Composio**, derrière compte.orionspace.app, qui seul a sa clé. Ton serveur y est relié par sa clé de serveur (`ACCOUNT_SERVER_KEY`), et Hermes reçoit les outils par le serveur MCP `orion-apps` d'Orion Sync. Le principe et le contrat : [docs/connecteurs.md](../../docs/connecteurs.md) ; l'installation sur ton serveur : [apps/sync/README.md](../sync/README.md#les-applications-connectées).

- L'écran d'autorisation de chaque fournisseur affiche **OrionSpace** : chaque application a son app OAuth à notre nom, chez le fournisseur. Une application sans elle n'est pas proposée.
- Rien à poser sur le serveur pour Google ni pour Slack : ni client Google, ni app Slack, ni `gh`.
- Les connecteurs de Nous sont coupés (`tools.connectors.enabled: false`) : leur écran affichait « Hermes Agent ».

## Agents, mémoire et groupes

- **Orion, l'agent maître**, peut tout faire avec les outils du serveur. Il propose aussi des agents et des groupes : il écrit des blocs ` ```orion-agent ` et ` ```orion-group ` (JSON), que l'app affiche en cartes « Créer… ». Pour supprimer un agent, il écrit un bloc ` ```orion-agent-remove ` (`{"name": "Prénom"}`), affiché en carte « Supprimer… ». Rien ne se fait sans ton clic. Chaque tâche lui donne la liste à jour de tes agents (`src/main/rosterText.ts`) : elle passe avant sa mémoire et les anciennes conversations, qui gardent les agents supprimés depuis, et il ne propose plus ceux-là.
- **Un agent** a un prénom, un rôle, une mission et une couleur (`src/main/agents.ts`). Son identité part avec chaque tâche (`src/main/persona.ts`). Chaque conversation a sa propre session sur le serveur.
- **Supprimer un agent** : dans la liste (glisser vers la gauche sur iPhone, clic droit ou « … » sur Mac), dans sa fiche, ou par la carte d'Orion. Ses conversations directes sont effacées avec lui, sur tous tes appareils, et il quitte ses groupes. Sa dernière conversation seule se supprime depuis la conversation.
- **La mémoire** :
  - La mémoire générale de Hermes (outil `memory`) est celle d'Orion. Tous les agents s'en servent comme contexte, mais elle ne s'affiche que dans la fiche d'Orion. Avec Orion Sync 0.20.0 ou plus, la fiche la lit par le service, sans l'agent (`GET /orion/v1/memory`) ; sans lui, par une commande que l'agent lance, qui échoue quand son terminal est dans le bac à sable ([Tâches discrètes](#tâches-discrètes)). Ajouter ou retirer un souvenir passe par l'outil `memory` de l'agent (`src/main/memory.ts`).
  - Chaque autre agent a sa mémoire propre, centrée sur son rôle (`src/main/agentMemory.ts`), gardée sur ton Mac. Elle part avec chacune de ses tâches. L'agent la complète lui-même avec un bloc ` ```orion-memory ` (affiché « Retenu : … »). Tu la gères dans sa fiche : c'est instantané, sans tâche sur le serveur.
  - Un agent avec profil dédié a la mémoire de son profil sur le serveur.
- **Un groupe** réunit au moins deux agents (`src/main/orchestrator.ts`). Les agents parlent l'un après l'autre :
  - **Tour de table** : les spécialistes d'abord, Orion en dernier pour coordonner. Chacun peut répondre PASS (message masqué).
  - **Sur mention** : seuls les membres @mentionnés répondent, sinon Orion.
  - Un agent qui en @mentionne un autre lui passe la parole.
  - **@groupe** : mentionner un groupe, c'est mentionner tous ses membres. Dans un groupe, il est proposé en premier, puis ses membres et tes autres groupes ; ailleurs (Orion, un agent, une conversation libre), tes agents puis tes groupes. Les membres d'un groupe mentionné viennent répondre l'un après l'autre, Orion en dernier ; dans un autre groupe, ils y viennent en invités (leur consigne le leur dit).
  - Au plus N réponses d'agents par message (3, 6 ou 10). Le bouton Stop arrête tout.
  - Chaque membre a sa propre session dans le groupe et ne reçoit que les messages qu'il n'a pas encore vus.
- **Un groupe mené par le serveur** : si le service Orion Sync du serveur le propose ([apps/sync](../sync/README.md#les-groupes)), c'est lui qui mène les groupes, pas l'app (`src/main/groups.ts`). Le Mac et l'iPhone affichent alors exactement la même chose :
  - seuls les membres pertinents participent (une note de pertinence par membre, avec un seuil) ; personne quand ton message n'appelle pas de réponse (« merci ») ;
  - à plusieurs, ils se concertent en privé (repliée sous la réponse : « Concertation »), puis le mieux placé répond seul, au nom du groupe ;
  - les @mentions et le mode « Sur mention » marchent comme avant ; @groupe fait participer tous les membres (au plus 4), et c'est Orion qui rédige la réponse ; le bouton Stop et les feux verts passent par le service.

### Donner à un agent son propre profil Hermes

Par défaut, tous les agents tournent sur l'agent Hermes par défaut. Ils partagent ses outils, sa mémoire à long terme et son ordinateur ; seules leur identité et leurs conversations sont séparées.

Un profil Hermes est un agent à part : sa config, sa mémoire, ses skills, ses sessions et son ordinateur. Le gateway par défaut sert tous les profils à la même adresse, sous `/p/<profil>/`. Chaque préfixe exige la clé du profil ; la clé principale y est refusée.

1. Sur le serveur, avec l'utilisateur qui fait tourner Hermes, crée le profil :

   ```bash
   hermes profile create lea --clone
   ```

   `--clone` reprend la config (modèle, clés des fournisseurs), les skills et la mémoire de l'agent par défaut, qui divergent ensuite. Sans `--clone`, le profil part vide : configure-le avec `hermes -p lea setup`.

2. Donne-lui sa clé, dans `~/.hermes/profiles/lea/.env`. Retire d'abord `API_SERVER_ENABLED`, `API_SERVER_PORT` et `API_SERVER_KEY` copiés par `--clone` : c'est le gateway par défaut qui sert le profil.

   ```bash
   sed -i '/^API_SERVER_\(ENABLED\|PORT\|KEY\)=/d' ~/.hermes/profiles/lea/.env
   echo "API_SERVER_KEY=$(openssl rand -hex 32)" >> ~/.hermes/profiles/lea/.env
   ```

3. Le gateway voit le profil en 30 s environ (sinon `hermes gateway restart`). Vérifie avec `hermes -p lea gateway status`. Depuis le Mac, `curl <adresse>/p/lea/v1/health` répond 200 ; un 404 « Unknown or unconfigured profile » veut dire profil inconnu ou sans clé.

4. Dans Orion, ouvre la fiche de l'agent, « Avancé : profil dédié sur le serveur » : nom du profil (`lea`), clé (`grep API_SERVER_KEY ~/.hermes/profiles/lea/.env`), puis **Tester** et **Enregistrer**.

Ce qui se passe ensuite :
- Ses tâches partent vers `/p/<profil>/v1/...`, en conversation directe comme dans un groupe. L'app y met sa clé d'appareil ; Orion Sync la remplace par celle du profil.
- Le profil est noté sur chaque réponse : Stop, approbations et reprise au lancement visent le bon profil, même si la fiche change entre-temps.
- La clé part une fois à ton serveur : Orion Sync l'essaie auprès de Hermes, puis la garde. Elle n'est gardée ni sur tes appareils, ni dans la synchro.
- Orion, l'agent maître, reste sur l'agent par défaut.

Pour revenir à l'agent par défaut, vide le nom du profil dans la fiche. Le serveur oublie la clé dès qu'aucun agent n'utilise plus ce profil.

## Connecter des applications

Le bouton « Connecter des applications » (`AppsDialog.tsx`) ouvre la liste des applications que ton serveur propose, et tes comptes. Tout passe par ton serveur, sans l'agent (`src/main/account.ts`, `/orion/v1/apps/…`) : la liste arrive en une seconde.

1. **Connecter** ouvre directement l'autorisation dans ton navigateur (sur iPhone, le navigateur intégré), au nom d'OrionSpace.
2. Tu choisis ton compte et tu autorises. Le fournisseur revient sur compte.orionspace.app, qui dit « C'est fait ».
3. Orion relit tes comptes toutes les 2 secondes, et dès que tu reviens dans l'app : le nouveau compte apparaît, avec son adresse ou son espace.

**Plusieurs comptes** par application : **Ajouter un compte**. Chacun a un nom (« Gmail », « Gmail 2 », ou celui que tu choisis avec le crayon), que l'agent utilise pour choisir lequel prendre. Un compte expiré se **reconnecte** en gardant son nom ; **Déconnecter** révoque l'accès chez le fournisseur quand il le permet.

**Le premier réflexe de l'agent** (`src/main/reflexText.ts`, en tête de sa consigne) : chercher lui-même dans tes applications avant de te demander quoi que ce soit (jamais une photo ou un scan de ce qu'il peut trouver), puis prendre le problème en main. Chaque tâche emporte la liste de tes comptes connectés (`src/main/connectedApps.ts`) : relue quand le service est joint, puis avant une tâche si elle a plus de 2 minutes (au plus 1,5 s d'attente), et tenue à jour par la fenêtre Applications.

**Depuis une conversation** : quand l'agent a besoin d'une application qui n'est pas connectée, ou qu'un outil lui répond que le compte a expiré, il écrit un bloc ` ```orion-connect ` (`{"toolkit": "gmail", "app": "Gmail", "why": "…", "account": "Travail"}`, `account` facultatif) et termine sa réponse. L'app l'affiche en carte (`Proposals.tsx`, `src/renderer/src/lib/connect.ts` et `connections.tsx`) :

- **Connecter** (ou **Reconnecter** un compte expiré, qui garde son nom) ouvre l'autorisation comme la fenêtre, puis suit le compte. Une fois connecté, l'app répond à l'agent « C'est connecté : Gmail (…). Tu peux continuer. », dans la conversation de la carte, même si tu en as ouvert une autre entre-temps. Une application à clé aussi : le compte créé par le formulaire prend la place du lien.
- **L'app fermée pendant l'autorisation** (avec Orion Sync 0.47.0, fonction `apps-resume`) : la conversation part avec le lien, et c'est ton serveur qui relance l'agent, avec le même texte. Une seule reprise : avant de relancer, l'app demande au serveur si c'est encore à elle (`window.orion.apps.resuming`) ; **Annuler** le prévient aussi (`forget`). Un serveur plus ancien ne reçoit rien de plus.
- **Déjà connecté** ailleurs (fenêtre Applications, autre appareil) : la carte le dit, et propose **Continuer** sous la dernière réponse. Seul l'appareil qui a cliqué relance l'agent de lui-même.
- **Une application que ton serveur ne propose pas** : **Voir les applications** ouvre la fenêtre, la recherche remplie.
- Les blocs des vieilles conversations, d'avant les connecteurs (`{"app": "Slack"}`), sont reconnus par leur nom.

## Tes données

Tout ce qu'Orion garde reste sur ton Mac, dans `~/Library/Application Support/Orion/` :

| Fichier | Contenu |
|---|---|
| `settings.json` | Ton serveur, ta clé d'appareil chiffrée (Trousseau), son identifiant et ton e-mail |
| `conversations.json` | Historique des conversations et des groupes |
| `agents.json` | Tes agents |
| `agent-memory.json` | Mémoire propre de chaque agent |
| `preferences.json` | Profil, apparence, notifications |
| `sync.json` | État de la synchronisation avec tes autres appareils |
| `documents.json` | Les fiches de tes documents (les fichiers eux-mêmes sont sur ton serveur) |

Orion ne parle qu'à ton serveur, et, avec un compte Orion, à compte.orionspace.app pour te connecter. Tu peux effacer l'historique dans les Réglages.

**Synchronisation** : Orion Sync, sur ton serveur ([apps/sync](../sync/README.md)), garde tes agents, groupes, conversations et mémoires d'agents les mêmes sur ton Mac, ton iPhone et ton iPad. Ils restent aussi sur chaque appareil. Les clés ne voyagent jamais : chaque appareil a la sienne.

## Comment ça marche

- **Le processus principal parle à Hermes**, à travers Orion Sync : `src/main/hermes.ts`. La clé de l'appareil ne passe jamais par l'interface. La connexion est dans `src/main/account.ts` et `src/main/signin.ts`.
- **Chaque message lance un run** (`POST /v1/runs`) dans la session Hermes de la conversation. Sans réseau au départ (`shared/outbox.ts`, `sendFailure`), le message attend dans la boîte d'envoi (`src/main/outbox.ts`) au lieu d'une réponse en erreur, puis repart seul avec la même `Idempotency-Key` ; la réponse ne part aux autres appareils qu'une fois son run parti (`holdBack` dans `sync.ts`). Une réponse en échec parce que tous les moteurs sont saturés (`engineBusy`) repart toute seule plus tard, par « Réessayer », depuis l'appareil qui l'a menée (`src/main/busyRetry.ts`, règles dans `shared/busy.ts`, ticket 21).
- **Le flux de la synchro a un chien de garde** (`src/main/watchdog.ts`) : chaque trame et chaque « : keepalive » (toutes les 15 s) est un signe ; 40 s sans signe, la bande « Connexion perdue » et une reconnexion immédiate, puis de 0,5 à 10 s.
- **L'app suit le run en direct** (`/v1/runs/{id}/events`) : texte au fil de l'eau, outils utilisés, demandes d'approbation. Elle relit aussi l'état du run toutes les 2,5 s, au cas où le flux coupe.
- **Le bouton Stop** appelle `/v1/runs/{id}/stop`.
- **Les approbations** sont envoyées à `/v1/runs/{id}/approval`.
- **Les réponses sont mises en page** (`MessageItem.tsx`, `Cards.tsx`). La consigne des agents (`persona.ts`) leur demande du Markdown clair : titres, gras pour les chiffres clés, tableaux pour comparer, encadrés pour les conseils, et le vrai lien de chaque source.
  - Les éléments concrets (annonces, produits, lieux, offres) arrivent dans un bloc ` ```orion-cards ` (JSON) : l'app les affiche en fiches avec photo, prix, badges colorés (`good`, `warn`, `bad`, `info`), détails et bouton « Voir sur… ».
  - Une réponse avec fiches, tableau, image ou titres s'affiche comme un document, sans bulle et sur toute la largeur.
  - Une étape que tu dois faire toi-même sur l'écran de l'agent (connexion, code reçu par SMS, CAPTCHA) arrive dans un bloc ` ```orion-screen ` (`{"task": …}`) : l'app l'affiche en carte « À toi de jouer ». « Prendre la main » ouvre l'écran en grand et te donne la main ; « Rendre la main » la rend et répond à l'agent « C'est fait, tu peux continuer. ». Ça marche aussi sur iPhone et iPad ([apps/mobile](../mobile/README.md#ce-qui-change-par-rapport-au-mac)).
  - Une adresse brute s'affiche comme le nom du site. Un clic sur une image l'ouvre en grand dans le navigateur.

### Format réel des événements Hermes

Relevé sur la 0.21.5. Hermes n'utilise pas le champ SSE `event:`. Le type est dans `data.event` :

| `data.event` | Champs utiles |
|---|---|
| `message.delta` | `delta` |
| `tool.started` | `tool`, `preview` |
| `tool.completed` | `tool`, `duration`, `error` |
| `reasoning.available` | `text` |
| `run.completed` | `output`, `usage` (`input_tokens`, `output_tokens`, `cache_read_tokens`) |

Depuis la 0.22, approbations et questions sont dans `pending_controls` de l'état du run (`GET /v1/runs/{id}`), avec `kind` (`approval` ou `clarify`), `prompt_id` et `execution_generation` ; l'app gère aussi les événements `approval.request`, `clarify.request` et `*.settled`. Une question porte `question` (Hermes y ajoute une ligne « Reply "skip" to skip this question. », dans sa langue, que l'app retire), `choices` (le premier marqué « (Recommended) ») et `multi_select`. Les réponses (`/approval`, `/clarify`) doivent contenir exactement `request_id`, `execution_generation` et `choice` ou `answer` : le libellé d'un choix, un texte, ou un tableau JSON de libellés pour plusieurs choix.

Quand le moteur sature, vu sur le serveur avec Hermes 0.22.5 (ticket 21) : Hermes réessaie 3 fois, passe au suivant de `fallback_providers` (relu en marche, sans redémarrage), puis, s'il n'en reste aucun, attend jusqu'à 5 cycles de 15 à 60 s (`agent.auto_recovery_cycles`) avant d'échouer. Pour une saturation, un autre modèle du même fournisseur compte comme secours (seul le même modèle est sauté, `agent/backend_identity.py`). Une bascule ne laisse aucune trace dans le flux des événements (ni `message.interim`, ni ligne d'état), et le `runtime` de `run.completed` arrive vide sur `/v1/runs` (`{"provider":"","model":""}`). Seule la session le dit : `GET /api/sessions/{id}` → `session.model` est le modèle qui a fait la dernière réponse, et redevient celui de l'agent à la réponse suivante (`main/engines.ts`). Une réponse qui échoue malgré tout se termine par un texte avec « 429 » ou « overloaded » (`engineBusy`, `shared/errors.ts`).

Comment un run finit, lu dans `gateway/platforms/api_server_runs.py` (0.22.2) : un Stop donne `run.cancelled` ; `run.interrupted` vient seulement d'un arrêt ou d'un redémarrage du gateway (« Gateway shutdown interrupted the run. »), et l'app le montre comme une coupure, pas comme « Arrêté ». Un run lancé avec `Idempotency-Key` est gardé sur disque : après un redémarrage, `GET /v1/runs/{id}` le dit `interrupted` (« The gateway restarted before this run settled. »). Sans clé, ou une heure après sa fin (`_RUN_STATUS_TTL`), il répond 404 `run_not_found` : deux 404 de suite, et l'app (`follow.ts`) comme le service (`groups.ts`, `watch.ts`) finissent la réponse en le disant, au lieu de l'attendre pour toujours. Le flux `/events` porte `id: <seq>` et accepte `Last-Event-ID` ; sans lui, il rejoue tout depuis le début.

## Identité visuelle

- **Logo** (`build/icon.svg`, `src/renderer/src/components/OrionMark.tsx`) : la mascotte d'Orion, l'agent maître, dans le même style que les mascottes des agents (une forme et deux yeux). Son sourire est la ceinture d'Orion (trois étoiles), et Bételgeuse (orange, la chaleur humaine) brille en badge. Son avatar dans l'app (`AgentAvatar`) reprend les mêmes yeux, la ceinture et le badge. En dessous de 40 px, la ceinture devient trois points.
- **Couleurs** : la nuit étoilée pour la barre latérale et tes messages, la lumière chaude du jour pour la conversation. L'orange de Bételgeuse sert aux moments humains (« C'est fait »), le violet et le bleu à l'action.
- **Typographies** : Sora pour les titres et le nom ORION, la police système pour le reste.
- **Voix** : tutoiement, phrases courtes (« Dis-moi ce qui t'embête. Je m'en occupe. »). L'agent se présente comme Orion, grâce à la consigne envoyée avec chaque tâche (`src/main/persona.ts`).
- **Orion se connaît** : la consigne lui dit qu'il est Orion, aussi appelé OrionSpace, ce que fait l'app, sa version, et où lire ce qui est nouveau : les notes de version publiques d'`orion-releases` (`src/main/selfText.ts`). Il répond donc à « quoi de neuf ? » ou « comment je fais X dans Orion ? » au lieu de parler d'un produit inconnu.
- **Icône du Dock** : `build/icon.png`, générée depuis le SVG avec `./node_modules/.bin/electron scripts/render-svg.mjs build/icon.svg build/icon.png 1024 --mac`.
- **Nom dans le Dock** : en développement, macOS affiche le nom du paquet `Electron.app` (`app.setName` ne change que le menu). `scripts/dev-app-name.mjs` le renomme « Orion » dans son `Info.plist`. Il est relancé après chaque `pnpm install` (`postinstall`).

## Licence

MIT. Voir [LICENSE](LICENSE).

Hermes Agent est un projet de Nous Research, sous licence MIT lui aussi.
