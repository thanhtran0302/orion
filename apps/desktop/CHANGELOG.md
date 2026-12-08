# Quoi de neuf dans Orion

Chaque version de l'app (Mac, iPhone, iPad), la plus récente en premier. Après une mise à jour, l'app montre une fois ce qui est nouveau ; Réglages, « Quoi de neuf », les montre toutes. Les mêmes notes accompagnent la version dans orion-releases.

Une version = une section `## <version> · <date>`, ajoutée en tête avant de publier (un test vérifie qu'elle correspond à `package.json`). Écris pour l'utilisateur : ce qu'il voit et où, en gras le nom de la nouveauté, pas de jargon.

## 0.2.68 · 8 décembre 2026

**Ton propre serveur, sans compte** : sur la page de connexion, « Utiliser ton propre serveur » demande seulement l'adresse de ton serveur et la clé de l'API Hermes. Ton serveur donne à l'appareil sa propre clé ; la clé de Hermes ne reste pas sur l'appareil. Il faut Orion Sync 0.50.0.

- **Dans Réglages**, la ligne du compte montre l'adresse de ton serveur, et la déconnexion le dit. L'espace du compte n'apparaît pas : il n'y en a pas.
- **Sur iPhone** : ouvrir Réglages ne laisse plus l'écran blanc.
- **Ton serveur** (Orion Sync 0.50.0) : la connexion avec la clé de Hermes (`KEY_SIGNIN`, allumée par défaut, 10 essais par minute), et `WEB_ORIGINS` pour ouvrir ton serveur à ton propre Orion Web.

## 0.2.67 · 12 novembre 2026

Une nouvelle passe de corrections, sur le Mac, l'iPhone et ton serveur. Rien de nouveau à apprendre. Les corrections du serveur demandent Orion Sync 0.49.3.

- **Un message qui échoue revient dans le champ** : si l'envoi n'aboutit pas (un dossier joint, un fichier déplacé entre-temps), ton texte et tes pièces jointes reviennent au lieu de disparaître. Un texte dicté s'ajoute à ton brouillon au lieu de le remplacer.
- **Les réponses reprises au lancement vont au bout** : si l'app a été quittée (ou fermée par iOS) pendant une réponse, les messages que tu avais mis en file partent ensuite, l'agent ne reçoit plus deux fois ta question, et les recherches qu'il avait lancées en arrière-plan reviennent. Une réponse finie pendant la veille du Mac ou de l'iPhone ne passe plus « Interrompu » au réveil, et après une déconnexion une réponse ne reste plus « en cours ».
- **Le fil suit ce qui arrive** : une carte « Autoriser », un « Part dans 10 s… Annuler » ou une image qui finit de charger restent visibles en bas du fil, sans avoir à descendre.
- **Échap fait ce que tu attends** : dans un champ, il ne quitte plus la page (ni ce que tu y écrivais) ; quand un menu ou une fenêtre est ouvert, il ne ferme plus la question à côté.
- **Sur le Mac** : cliquer une notification rouvre la fenêtre si tu l'avais fermée. « Fermer le fil » ramène toujours à la conversation de départ.
- **Sur iPhone** : un agent ou un groupe que tu viens de créer ouvre sa conversation, plus la dernière page vue. Deux téléchargements à la fois ne s'effacent plus l'un l'autre. Hors réseau à l'étranger, un message attend 12 heures comme ailleurs avant d'abandonner. L'app garde moins de photos en mémoire.
- **Formulaires, routines et vues** : un champ nombre se vide pour taper « 30 » (il ne devient plus « 130 ») ; un formulaire envoyé en grand se fige aussi dans le fil ; une correction dans l'import de mémoire, une retouche de brouillon de mail ou une note de fiche n'est plus perdue quand tu touches un bouton juste après ; un double toucher sur « Ajouter à mon agenda » ne crée plus deux rendez-vous ; un événement « toute la journée » s'affiche sans « 1 h » ; la nouvelle version d'un document s'affiche ; « demain » et « hier » restent justes au changement d'heure ; une routine « Quand un message arrive » ne part plus pour un message reçu avant qu'elle existe.
- **Tes secrets mieux gardés** : une carte bancaire suivie de sa date ou de son code, ou un IBAN suivi d'un nombre, sont bien retirés d'une équipe exportée. Un souvenir secret que tu as retiré ne repart plus dans les consignes de tes agents. Un fichier de mémoire des agents abîmé est mis de côté au lieu de repartir de zéro.
- **Ton serveur plus solide** (Orion Sync 0.49.3) : un mail contenant un emoji coupé ne bloque plus l'arrivée du courrier ; après un redémarrage, les routines sur une adresse web et le courrier des agents reprennent tout de suite, au lieu de 10 minutes plus tard ; le brief et les attentes lisent tous les nouveaux mails, même au-delà de 25 ; « Envoyer quand même » n'envoie jamais un mail deux fois, et un envoi qui échoue le dit au lieu de rester « en attente » ; la vue Mail affiche les accents des mails des banques et administrations ; « Plus tard » sur un rappel qui vient de sonner le refait bien ; la carte « Programmé » d'une réponse de groupe ne disparaît plus ; un mail piégé ne fige plus la recherche d'un code de connexion ; les tâches de nuit ne peuvent plus utiliser d'outils ; un document au nom long en chinois ou en emoji s'enregistre ; un appareil déconnecté ne reçoit plus les commandes des agents ; deux « Retenir » en même temps ne donnent qu'une leçon.

## 0.2.66 · 11 novembre 2026

Quatre corrections de plus. Pour les deux premières, il faut aussi Orion Sync 0.49.2 sur ton serveur (« Annuler » une attente marche déjà avec un serveur plus ancien).

- **« Annuler » une attente marche** : quand un agent attend quelque chose pour toi (« je te relance lundi », un mail d'Hexa), « Annuler » l'arrête vraiment. Avant, l'annulation échouait sans le dire et l'agent revenait quand même à l'échéance.
- **Le moteur de secours se voit** : quand ton modèle habituel ne répond pas et qu'un moteur de secours prend le relais, la réponse le dit de nouveau.
- **Les gros fichiers d'un agent s'ouvrent sur iPhone** : un fichier qu'un agent te donne (une vidéo, un gros PDF, une archive) se télécharge directement, sans faire fermer l'app. Sur le Mac, il s'écrit au fil de l'eau dans Téléchargements.
- **Ton historique protégé** : si le fichier de tes conversations ou de tes agents est abîmé, Orion garde ce qu'il peut lire et met l'original de côté, au lieu de repartir d'une liste vide. Un disque plein ne fait plus planter l'app : elle réessaie d'enregistrer quelques secondes plus tard.

## 0.2.65 · 11 novembre 2026

Une version de corrections, sur le Mac, l'iPhone et ton serveur. Rien de nouveau à apprendre : ce qui se passait mal se passe bien. Les corrections côté serveur demandent Orion Sync 0.49.1.

- **Une réponse qui ne casse plus l'app** : une fiche ou une vue mal écrite par un agent (un lien illisible, une valeur inattendue) s'affiche en texte au lieu de vider la fenêtre, qui restait vide à chaque ouverture de la conversation.
- **Chaque conversation garde son brouillon** : ce que tu as tapé ou joint pour Léa reste chez Léa quand tu ouvres Marc, au lieu de partir à Marc d'un Entrée. Une conversation s'ouvre toujours tout en bas, et un message vocal commencé dans une conversation n'est plus envoyé dans la suivante.
- **Les réponses finies le restent** : une réponse terminée (ou arrêtée) ne repasse plus « en cours » sur tous tes appareils. Une photo suivie tout de suite d'un message arrive bien à l'agent, sans tour vide en plus. Un feu vert raté à cause du réseau se redonne d'un toucher. Une réponse reprise après la fermeture de l'app lance bien ce qu'elle promettait (« je te relance lundi », une mission).
- **Ton Mac mieux gardé** : des commandes qui avaient l'air de seulement lire (`rg --pre`, `git grep -O`, `sort -o`, `xxd`, un chemin écrit avec `*` ou `..` vers tes messages ou tes clés) demandent maintenant ton feu vert, et « Toujours autoriser » n'est plus proposé pour un programme qui peut tout lancer. Le navigateur de ton Mac refuse aussi les adresses du réseau de la maison écrites autrement (`[::ffff:192.168.1.1]`).
- **Les cartes disent la vérité** : une règle d'envoi proposée par un agent s'affiche d'après ce qu'elle fait vraiment (la vraie adresse), plus d'après ses mots. Une heure venue d'un autre fuseau s'affiche à ton heure. Un double-clic ne donne plus « Me laisser faire » sans confirmation, ni n'autorise la commande suivante sur ton Mac.
- **Routines et vues** : une nouvelle routine « Quand quelque chose arrive » ne se vide plus pendant que tu l'écris ; programmée depuis un fil, elle reste à son agent ; « Une fois » propose bien demain, même après minuit ; la semaine des routines reste juste au changement d'heure. Dans les vues : un rendez-vous qui finit après minuit garde sa place dans l'agenda, une chose retirée d'une liste perd son rappel, un champ nombre compte ce qu'il affiche, un formulaire ne part plus deux fois, et « Annuler » sur un mail ne demande plus rien à l'agent.
- **iPhone** : les fichiers des dossiers partagés se retrouvent (leurs chemins étaient faux), les notifications s'affichent quand le navigateur intégré est ouvert (pendant une connexion Gmail), sans doublon pour un envoi retenu, et un lien mail ou téléphone dans une réponse s'ouvre.
- **Ton serveur plus solide** (Orion Sync 0.49.1) : il ne s'arrête plus quand Postgres redémarre ou qu'un téléchargement est coupé ; un mail piégé ne peut plus le figer ni bloquer la file ; un expéditeur ne peut plus se faire passer pour un autre avec son nom affiché ; les mails arrivés pendant un redémarrage ne sont plus perdus ; un envoi qui attendait ton feu vert pendant un redémarrage reste « Envoyer quand même » ; une attente ou le compte rendu d'une mission n'est plus oublié ; un appareil déconnecté ne reçoit plus les commandes des agents ; « Ignorer » dans le brief tient.

## 0.2.64 · 11 novembre 2026

Des retouches de l'apparence, sur Mac et sur iPhone. Elles marchent avec n'importe quel serveur.

- **Des aperçus lisibles dans la liste** : sous le nom d'une conversation, la dernière réponse s'affiche en texte simple, sans les `**` du gras, les # des titres ni l'adresse des liens.
- **Des tableaux qui tiennent dans la réponse** : une case longue passe à la ligne entre deux mots au lieu d'être coupée au bord ; un tableau trop large pour l'écran défile toujours de côté. Le nom d'une colonne de nombres s'aligne à droite, au-dessus de ses chiffres.
- **L'orange est à toi** : un agent orange devient turquoise (« Comète »), pour ne plus se confondre avec tes messages. Ses autres réglages ne changent pas.
- **Des champs bien alignés** : dans la fiche d'un agent, les Réglages et quelques fenêtres, un champ tombait quelques pixels plus bas que le texte ou le bouton à côté de lui ; il est maintenant à sa place.
- **Pas d'éclair au lancement** : la fenêtre s'ouvre directement sur le papier (ou sur le ciel du soir), sans flash blanc ou d'une autre teinte sur iPhone ni sur Mac.

## 0.2.63 · 9 novembre 2026

Deux nouveautés pour répondre sans faire travailler tes agents. Elles marchent avec n'importe quel serveur ; pour qu'un « ok » reçoive 👍, et pour les groupes menés par ton serveur, il faut Orion Sync 0.49.0.

- **Les réactions** : sous une réponse d'un agent, le bouton « Réagir » (au survol, à côté de Copier), le clic droit sur Mac ou l'appui long sur iPhone proposent 👍 ❤️ 😂 😮 🙏 👎. Ta réaction s'affiche en orange sous la réponse ; touche-la pour la retirer. L'agent ne travaille pas pour ça : il l'apprend avec ton message suivant.
- **Un merci ne relance plus l'agent** : après une réponse finie, « merci », « merci beaucoup » ou 🙏 reçoit le ❤️ de l'agent qui vient de répondre, au lieu d'une nouvelle réponse ; il le lit avec ton message suivant. Un « ok » ou un « parfait » reçoit 👍 seulement quand ton serveur est sûr que rien n'était attendu ; sinon, l'agent répond comme avant. Il répond toujours quand il venait de te poser une question ou d'attendre ton feu vert, et « Lui faire répondre », à côté de sa réaction, lui fait écrire une vraie réponse. Dans un groupe, un merci ne lance pas de tour, et quand personne n'a besoin de répondre, Orion pose 👍.

## 0.2.62 · 9 novembre 2026

Une nouveauté. Elle demande Orion Sync 0.48.0 sur ton serveur ; avec un serveur plus ancien, elle ne s'affiche pas et le reste marche comme avant.

- **Une adresse mail pour chaque agent** : dans la fiche d'un agent (Orion compris), l'onglet **Courrier** propose « Créer son adresse », par exemple lea.exemple@orionspace.app. L'agent s'en sert pour s'inscrire sur un site : il reçoit lui-même le code ou le lien de confirmation et finit l'inscription en quelques secondes, sans passer par ta boîte ni par « Prendre la main ». Les devis, factures et confirmations arrivent dans **Courrier de Léa** (depuis sa fiche, le menu de la conversation avec elle, ou Réglages, « Le courrier de tes agents ») : « Copier le code », « Lire », « Ranger » une pièce jointe dans Documents, « Épingler », « Supprimer » avec « Annuler ». Une étiquette avant le @ (lea.exemple+devis@…) classe tout seul. Un mail dont l'expéditeur n'est pas vérifié ne donne ni code ni lien. Tu peux bloquer un expéditeur, et « Couper l'adresse » arrête tout ; une adresse n'est jamais donnée à quelqu'un d'autre. Les mails sont gardés sur ton serveur 90 jours, sauf ceux que tu épingles. Pour l'instant, l'agent reçoit seulement : rien ne part de cette adresse.

## 0.2.61 · 9 novembre 2026

Sept nouveautés. La plupart demandent Orion Sync 0.47.0 sur ton serveur ; avec un serveur plus ancien, elles ne s'affichent pas et le reste marche comme avant.

- **Lire un mail en entier dans la vue** : dans une vue Mail, « Lire en entier » ouvre tout le fil sous le mail, sans faire travailler Orion : qui a écrit, quand, le texte (les liens s'ouvrent dans ton navigateur, le texte cité se déplie) et les pièces jointes. « Archiver » et le nouveau « Marquer comme lu » se font tout de suite dans Gmail, avec « Annuler » quelques secondes sous le mail. Chaque geste a sa ligne dans « Ce que tes agents ont fait ». Il faut une boîte Gmail connectée ; sinon, Orion s'en charge comme avant.
- **Ton agenda autour des créneaux proposés** : quand Orion te propose des créneaux dans une vue Agenda, tes rendez-vous déjà pris dans Google Agenda s'affichent autour, et un créneau qui tombe sur l'un d'eux passe en orange (« Tu as déjà « Dentiste », 9 h 30 – 10 h 30. »).
- **Annuler ce qu'un agent vient de changer** dans une liste ou une vue : à côté de « Liste mise à jour » sous sa réponse, sous la vue, ou dans son menu « … ». C'est annulé sur tous tes appareils, et ce que tu as retouché depuis reste comme tu l'as laissé. Ce qu'il vient d'ajouter ou de cocher est surligné avec son nom (« Ajouté par Orion »), le temps que tu le voies.
- **Me le rappeler** sur une chose d'une liste : à son échéance, dans 1 h, ce soir ou demain matin. Le rappel arrive dans la conversation, et part tout seul quand tu coches la chose.
- **Le cerveau se remplit avec tes mails** : allume « Remplir le cerveau avec mes mails » dans la page Cerveau ou dans Réglages (il faut le brief du matin). Chaque nuit, Orion relit tes mails importants du jour et ceux que tu as envoyés, puis note sur la page de chacun les rendez-vous, montants, échéances et promesses. Le matin, « Cerveau : 3 pages mises à jour cette nuit », avec Voir. Une ligne venue d'un mail s'ouvre dans Gmail d'un clic, et « Rouvrir » remet en attente une promesse marquée faite.
- **La carte « Connecter » au bon moment, et la tâche qui reprend** : quand une application n'est pas connectée ou que son compte a expiré, l'agent montre tout de suite la carte (« Reconnecter Gmail (Perso) ») au lieu de réessayer. Si tu quittes Orion pendant que tu te connectes, ton serveur relance l'agent une fois le compte connecté, jamais deux fois, et « Annuler » l'arrête aussi.
- **Tes adresses dans le coffre** : dans Réglages, « Coffre », une partie « Adresses » pour ranger une adresse de livraison liée à un site, la modifier ou la retirer. Quand un agent remplit une commande, une carte « Adresse pour … » te la demande, puis il la remplit seul sur ce site. Un agent ne te demande plus de clé d'accès : ton coffre ne sait pas encore les garder, et la carte le dit. Un site sans cadenas est dit clairement au lieu de « Ça n'a pas marché ».

## 0.2.60 · 8 novembre 2026

- **Une mise en ligne qui échoue dit pourquoi** : dans « Projets », la carte d'une mise en ligne qui n'a pas abouti dit la raison en mots quand elle la reconnaît (« Le serveur n'a pas pu se connecter à GitHub pour récupérer le code. », des fichiers changés à la main sur le serveur, un disque plein…), et ouvre l'étape en échec avec ce qu'elle a écrit. Elle dit aussi « lancée par toi » ou « par l'agent Dev ».

## 0.2.59 · 8 novembre 2026

Une nouveauté pour ceux qui ont des projets de code sur leur serveur. Elle demande Orion Sync 0.46.0 et un serveur préparé pour elle ; sinon, rien ne change.

- **Ton agent Dev** : un agent qui code sur les projets de ton serveur. Dans le menu, « Projets » montre chaque projet : ses sites en ligne avec leur état en mots (« En ligne », « En erreur · 12 redémarrages »), « Journal », « Redémarrer », « Arrêter », « Démarrer » et « Mettre en ligne » ; et la copie de travail où code l'agent, avec ses changements. « Crée ton agent Dev » l'ajoute d'un appui. Quand il a changé du code, la carte « Changements » sous sa réponse montre chaque fichier et ses lignes ajoutées et retirées, avec « Annuler ce fichier », « Committer » et « Pousser ». Il travaille dans sa propre copie, sur un compte à part de ton serveur : il ne voit ni tes mots de passe ni tes autres fichiers, et il ne touche à un site en ligne qu'après ton accord, sur une carte.

## 0.2.58 · 8 novembre 2026

Six nouveautés. La plupart demandent Orion Sync 0.45.0 sur ton serveur ; avec un serveur plus ancien, elles ne s'affichent pas et le reste marche comme avant.

- **Quoi de neuf** : après chaque mise à jour, Orion te montre une fois ce qui a changé, sur ton Mac comme sur ton iPhone. Réglages, « Quoi de neuf », montre toutes les versions.
- **Ce que ton agent attend** : au-dessus du champ de saisie, une pastille « J'attends : la réponse d'Hexa » (ou « 2 attentes en cours ») tant qu'un agent attend quelque chose dans la conversation. Touche-la pour voir ce qui est attendu, de qui et jusqu'à quand, avec « Voir le message » et « Arrêter ». Dans un groupe, ton serveur garde maintenant les attentes de chaque agent et le relance dans le groupe quand la réponse arrive.
- **Un rappel, réglé d'un geste** : sous un rappel qui arrive, « Fait » et « Plus tard » (dans 15 min, dans 1 h, ce soir, demain matin). Sur l'iPhone, la notification a les mêmes boutons (« Fait », « Dans 1 h », « Demain matin »), même écran verrouillé, sans ouvrir l'app ; sur le Mac, sous « Options ». Ce que tu en fais se voit sur tous tes appareils.
- **Quand un agent a besoin de toi pendant une mission** : sa question remonte sur la carte « Mission confiée à Marc », avec « Répondre ». La mission l'attend jusqu'à 24 heures, puis il reprend avec ta réponse. La page « En cours » montre les missions de tous tes agents, avec « Arrêter ». Un agent peut aussi confier une mission depuis un groupe.
- **Apprendre ceci** : sous une réponse où l'agent a fait plusieurs étapes, « Apprendre ceci » (au survol, au clic droit, à l'appui long) lui demande d'en faire un savoir-faire, qu'il te propose en carte. La page Savoir-faire signale « Mise à jour disponible » quand un savoir-faire d'un catalogue a changé, et vérifie la nouvelle version avant de l'installer. Les titres traduits te tutoient.
- **Les codes de connexion, aussi par mail** : quand ton agent se connecte à un site depuis ton Mac et que le code n'arrive pas par SMS, ton Mac le cherche aussi dans tes mails Gmail, ou ouvre le lien de connexion s'il vient bien du site. Le code n'est jamais montré à l'agent. Réglages, « Codes de connexion » : « Aussi dans tes mails », « Ne jamais lire les codes de… » pour les sites que tu exclus, 10 codes par heure au plus, et une notification « Code tapé pour leboncoin.fr ».

## 0.2.57 · 7 novembre 2026

Cinq nouveautés. Les brouillons du brief et le renvoi automatique dans les groupes demandent Orion Sync 0.44.0 sur ton serveur ; avec un serveur plus ancien, ils ne s'affichent pas et le reste marche comme avant.

- **Les fils parallèles** : « Continuer dans un fil » sur un message (clic droit sur Mac, appui long sur iPhone), ou « Nouveau fil » dans le menu de la conversation, ouvre une conversation à côté avec le même agent. Elle part de ce qui s'est dit jusque-là et répond pendant que l'autre travaille. Le fil se range sous son agent, avec « Fil de … · Revenir », et peut se rapporter dans la conversation puis se fermer. Trois fils au plus par conversation ; la conversation d'origine ne change pas.
- **Les brouillons du brief** : Réglages, « Prépare les brouillons tout seul ». Sous un mail important qui attend ta réponse, « Brouillon prêt » : tu le modifies, puis « Répondre avec ce brouillon », ou tu le jettes. 3 par jour au plus ; rien ne part tout seul, rien ne s'écrit dans Gmail.
- **Quand le moteur de ton agent sature** : la réponse n'est plus perdue. « Je renvoie ton message tout seul dès qu'il peut répondre », avec l'heure du prochain essai, « Réessayer maintenant » et « Annuler ». Orion réessaie pendant 6 h au plus, depuis l'appareil qui a mené la réponse (ton serveur pour un groupe), même après un redémarrage.
- **Le navigateur de ton Mac, vu hors d'Orion** : pendant qu'un agent travaille dans ton navigateur, une bande en haut de l'écran (« Léa utilise Dia · leboncoin.fr ») avec « Prendre la main », « Rendre la main » et « Arrêter ». Elle ne prend jamais le clavier et part toute seule. Une icône dans la barre des menus reprend les mêmes gestes, avec « Ouvrir la conversation ».
- **Partager une équipe, et « Configure-moi »** : « Partager l'équipe… » dans les réglages d'un groupe en fait un fichier `.orion.md`, sans mots de passe ni clés, et sans adresses ni numéros sauf si tu choisis « Garder ». « Importer un fichier… » dans la galerie des équipes le relit avant d'installer quoi que ce soit, et rien n'est connecté sans toi. Un agent créé avec seulement un prénom propose « Configure-moi » : il te pose quelques questions, puis propose sa fiche, que tu appliques d'un appui.

## 0.2.56 · 7 novembre 2026

Une nouveauté, sans rien à changer sur ton serveur.

- **Mentionne tes applications** : tape @ dans ton message, et Orion propose aussi tes applications connectées, avec leur logo et tes comptes. « @Replicate édite mes images en ajoutant un lapin » : l'agent passe par Replicate, sans que tu écrives « utilise Replicate ». La mention devient une pastille au logo de l'application ; au survol, elle montre tes comptes. Un compte expiré est marqué « à reconnecter ». Ça marche avec tous tes agents, et dans les groupes.

## 0.2.55 · 7 novembre 2026

Cinq nouveautés. Les trois premières demandent Orion Sync 0.43.0 sur ton serveur ; avec un serveur plus ancien, elles ne s'affichent pas et le reste marche comme avant.

- **Tes rendez-vous préparés** : dans la page Aujourd'hui, un rendez-vous dans moins de 4 heures a sa préparation, repliée : qui vient, qui ne viendra pas, l'invitation, et les derniers mails importants de ces personnes. 10 minutes avant, une notification « Dans 10 min : … », sur le Mac et l'iPhone. Sans IA, une seule fois, même si un rendez-vous est déplacé ou annulé entre-temps.
- **Appris cette nuit** : la nuit, Orion relit tes conversations récentes, retient ce qui revient dans au moins deux d'entre elles et corrige ce qui a changé (« tu habites à Lyon, avant : Paris »). Le matin, la page Aujourd'hui te le montre, replié, avec « Retirer » et « Annuler », qui défont tout de suite. Réglages, « Apprendre de mes conversations, la nuit », pour le couper.
- **Les pauses dans les groupes** : « stop @Léa » met Léa en pause, et un bandeau « Léa est en pause · Reprendre » le dit en haut du groupe. « Arrêter Léa » se fait aussi d'un geste sur sa réponse en cours. Les réponses qui lui sont adressées pendant sa pause l'attendent, et elle y répond à son retour. La pause tient même si ton serveur redémarre.
- **Écrire sans réseau** : un message qui ne peut pas partir attend, « Envoi dès que tu as du réseau · Modifier · Annuler », puis part tout seul au retour du réseau, une seule fois et dans l'ordre, même si Orion a été fermé entre-temps. Quand la connexion à ton serveur se tait, une bande « Connexion à ton serveur perdue. Je réessaie… » le dit, et la synchro se rouvre d'elle-même.
- **Tes agents te lisent leurs réponses** : dans la fiche d'un agent, « Lire ses réponses à voix haute » lit chaque réponse pendant qu'elle s'écrit, et « Sa voix » lui donne une voix à lui, la même sur ton Mac et ton iPhone. Réglages, « Voix », règle la vitesse. Tout se passe sur ton appareil, sans réseau.

## 0.2.54 · 7 novembre 2026

Une nouveauté. Elle demande Orion Sync 0.42.0 sur ton serveur ; avec un serveur plus ancien, rien ne change.

- **Tes agents changent ton agenda, tes rappels et tes contacts, avec ton accord** : « rappelle-moi d'appeler la CAF demain à 9 h », « décale le dentiste d'une heure », « coche le pain », « ajoute Paul Martin à mes contacts ». Ils ajoutent, modifient, cochent ou suppriment sur ton Mac ou ton iPhone, là où tu leur as permis de lire (Réglages, « Ce que tes agents peuvent lire »). Selon le niveau de confiance de l'agent, une carte te montre d'abord ce qui va changer (« Léa veut ajouter un rappel · Rappels de ton iPhone ») et tu choisis « Une fois », « Toujours » ou « Refuser » ; sinon, une ligne « Autorisé seul » le dit sous la réponse. Une tâche planifiée qui tourne sans toi demande toujours. Pour un événement qui se répète, seule la fois choisie change.

## 0.2.53 · 6 novembre 2026

Cinq nouveautés. Elles demandent Orion Sync 0.41.0 sur ton serveur ; avec un serveur plus ancien, rien ne change.

- **Ce que chaque agent peut faire sans te demander** : « Me demander avant d'agir », « Lire sans demander » (le réglage de départ), « Me demander seulement pour les envois » ou « Me laisser faire », dans sa fiche (onglet Confiance) ou pour une seule conversation (la pastille en haut). Quand le niveau ne suffit pas, une carte : « Une fois », « Pour cette conversation » ou « Toujours ». Dans Réglages, « Autorisations » et « Ce que tes agents ont fait », un journal qu'on exporte en tableur. À savoir : dès cette version, une modification dans tes applications (créer un événement, un brouillon) te demande d'abord ton accord.
- **Ce que tu as demandé toi-même part plus vite** : quand un envoi correspond mot pour mot à ce que tu as écrit, il peut partir sans la fenêtre, avec 10 secondes pour l'annuler (à allumer dans Réglages quand ton serveur le propose). La fenêtre « Avant que ça parte » dit maintenant pourquoi elle s'ouvre, et un refus empêche l'agent de réessayer avant ton prochain message.
- **Voir ce que tes agents retiennent, et l'annuler** : sous une réponse, « Retenu », « Oublié » ou « Mis à jour », avec Annuler. Dans la fiche, l'onglet Mémoire montre ce qu'il relit à chaque message, qui a ajouté quoi et quand, ce qui a été oublié, et un historique. Plus rien n'est oublié en silence, et une tâche arrêtée ne retient rien.
- **Le cerveau d'Orion** : une page par personne, entreprise et projet, que tes agents remplissent au fil des conversations et relisent avant de te répondre, avec la date et la source de chaque ligne, ce que tu as promis et ce qu'on te doit (« Fait », aussi dans le brief du matin). « Cerveau » dans le menu, et sous la réponse « Cerveau · Claire Martin : 2 notes », avec Voir et Annuler.
- **Des routines qui partent quand quelque chose arrive** : « chaque fois que l'école m'écrit, résume-le-moi ». Un mail, un message sur ton Mac ou l'appel d'un autre service (une adresse à copier) lance la routine, avec la carte « À l'écoute », des limites, et une pause toute seule si elle s'emballe.

## 0.2.52 · 6 novembre 2026

Cinq nouveautés

- **Copier une réponse avec sa mise en forme** : collée dans Mail, Gmail, Notes, Pages, Docs ou Notion, une réponse garde ses titres, son gras, ses listes, ses liens et ses tableaux ; dans un SMS ou le Terminal, c'est un texte propre. Plus jamais d'accolades ni d'emplacement de fichier. Clic droit sur un message : « Copier en Markdown ».
- **Des tableaux qu'on lit enfin** : un tableau large défile de côté au lieu de se tasser, s'ouvre en grand (en-tête et première colonne figés, zoom) et se copie d'un bouton pour Numbers, Excel ou Google Sheets.
- **La bibliothèque de chaque agent** : dans sa fiche (et dans celle d'un groupe), tout ce qu'il t'a donné au même endroit : fichiers, images, liens, documents. On cherche, on filtre, on épingle, et « Ouvrir la conversation à cet endroit » ramène au bon message.
- **Parler à Orion d'un geste** : sur iPhone, le bouton Action, « Dis Siri, parle à Orion » ou Raccourcis ouvrent la conversation micro ouvert, et le message part quand tu te tais. Sur Mac, un raccourci clavier global (à allumer dans Réglages, Ce Mac) ou le lien orion://parler.
- **Importer ta mémoire de ChatGPT, Claude ou Grok** : Orion te donne un texte à coller chez ton ancien assistant, trie sa réponse et te laisse tout relire avant d'ajouter quoi que ce soit. Les numéros de carte, IBAN et mots de passe ne partent jamais.
- **Sur iPhone, répondre depuis la notification** : « Autoriser une fois » (avec Face ID) ou « Refuser » quand un agent attend ton feu vert, « Ne pas envoyer » pour un envoi retenu, sans ouvrir Orion. Il faut Orion Sync 0.40.0 sur ton serveur.

## 0.2.51 · 6 novembre 2026

Des agents à jour, des savoir-faire qui se créent

- **Orion ne propose plus d'agents supprimés** : la liste de tes agents passe avant ce qu'il a retenu et avant tes anciennes conversations. Un agent que tu as supprimé ne revient plus dans ses propositions, ni seul ni dans un groupe.
- **Les savoir-faire à longue phrase se créent** : « Créer le savoir-faire » marche même quand la phrase qui dit à quoi il sert est longue, et tes agents la proposent plus courte. Si ton serveur refuse un savoir-faire, Orion le dit, au lieu de « ne répond pas ».
- Demande Orion Sync 0.39.1 sur ton serveur pour les savoir-faire.

## 0.2.50 · 6 novembre 2026

Le premier réflexe

- **Orion cherche d'abord lui-même** : quand tu lui parles d'un courrier, d'un dossier ou d'une démarche, il fouille tes applications connectées (tes mails dans tous tes comptes, pièces jointes comprises, tes fichiers, ton agenda…), tes documents et ce que tu lui as permis de lire sur ton Mac et ton iPhone, avant de te poser la moindre question. Il ne te demande plus de photographier ou de scanner ce qu'il peut trouver ; s'il lui manque une application, il te propose de la connecter.
- **Puis il prend le problème en main** : il lit tout, t'explique en deux ou trois phrases ce qu'on attend de toi et pour quand, et avance seul (le site, le formulaire, les pièces, la réponse) jusqu'à ce qui te demande vraiment : une connexion, un code, un paiement, un envoi. Rien ne part sans ton feu vert, comme avant.
- **Il sait quelles applications tu as connectées**, avec le nom de chaque compte : il va droit au bon endroit.
- Rien à changer sur ton serveur.

## 0.2.49 · 5 novembre 2026

Rien ne se perd

- **Promesses à suivre**, sur la page Aujourd'hui : chaque nuit, Orion relit les réponses de tes agents des deux derniers jours et repère ce qu'ils ont promis sans le noter (« je te relance lundi », « on en reparle à ton retour »). « Le suivre » : l'agent reprendra tout seul à la date dite, ou quand la réponse arrivera par mail. « Non merci » : elle ne revient pas.
- **En cours**, sur la même page : tout ce que tes agents attendent ou reprendront à une date, les plus proches d'abord, avec l'agent et la conversation. Toucher une ligne ouvre la conversation ; la croix arrête l'attente.
- **Tes agents savent ce qui est en cours** : chacun, Orion compris, voit ce que les autres attendent. Demande à Orion où en sont tes affaires.
- **Plus de doublons** : un agent qui repose la même attente la remplace (« Remplacé par une attente plus récente ») au lieu de la doubler. Ses propres promesses, il les note aussi, avec une date.
- Demande Orion Sync 0.39.0 sur ton serveur, avec le brief du matin et le rêve de nuit allumés pour les promesses de la nuit.

## 0.2.48 · 5 novembre 2026

Le carnet d'erreurs de tes agents

- **Quand tu corriges un agent**, il corrige, puis te propose une carte « Leçon à retenir » : la règle qu'il se donne, et ce qu'il avait fait de travers. « Retenir » la range dans son carnet. Rien n'y entre sans ton clic.
- **La nuit**, Orion relit les moments des deux derniers jours où tu as corrigé un agent sans qu'une leçon soit retenue. Il en propose au plus trois sur la page Aujourd'hui : « Oui, retiens-la », « Non merci » ou « Voir l'échange ». Une leçon refusée ne revient pas.
- **Le carnet de chaque agent** est dans sa fiche, onglet « Mémoire » : ses leçons, chacune avec « Oublier ». Au plus 20 par agent.
- **Ce qu'il en fait** : ses leçons partent avec chacune de ses tâches. Une leçon liée à un savoir-faire arrive avec la méthode, pour tous les agents qui s'en servent.
- Demande Orion Sync 0.38.0 sur ton serveur, avec le rêve de nuit allumé pour les leçons de la nuit.

## 0.2.47 · 5 novembre 2026

Les savoir-faire arrivent sur tous tes appareils

- **Correction** : un Mac resté ouvert pendant la mise à jour de ton serveur ne voyait aucun savoir-faire dans la page « Savoir-faire », alors que l'iPhone les avait. Au premier lancement de cette version, Orion relit une fois tout ce que ton serveur garde : les savoir-faire manquants apparaissent, rien d'autre ne change.
- La même chose vaudra pour les prochaines nouveautés : une version qui sait lire quelque chose de nouveau le récupère d'elle-même.
- Rien à régler. Demande Orion Sync 0.37.0 sur ton serveur pour les savoir-faire.

## 0.2.46 · 5 novembre 2026

Les savoir-faire de tes agents

- **Une bibliothèque de savoir-faire** (le menu en bas à gauche, « Savoir-faire ») : les méthodes que tes agents suivent pour une tâche qui revient, comme acheter sur Amazon, résilier un forfait ou chercher des articles scientifiques. Ceux de ton serveur y sont déjà, avec un titre en français.
- **Choisis qui s'en sert** : touche un savoir-faire pour le donner à un ou plusieurs agents, ou coche-les dans la fiche d'un agent, onglet « Savoir-faire ». Chaque agent ne reçoit que les siens, et lit la méthode quand une tâche y correspond.
- **Trouver** : parcours le catalogue officiel (Tous les jours, Technique) et les savoir-faire fournis avec ton serveur, ou cherche dans les catalogues de la communauté. Avant d'installer, un aperçu montre la méthode et ce que la vérification de ton serveur en dit ; ce qui n'est pas sûr ne s'installe pas.
- **Écris les tiens** : « Nouveau », ou demande à un agent « apprends à refaire ça pour la prochaine fois » : il propose une carte « Créer le savoir-faire », et tu choisis qui le reçoit. Rien n'est créé sans ton clic.
- Demande Orion Sync 0.37.0 sur ton serveur.

## 0.2.45 · 5 novembre 2026

Orion se connaît

- **Orion sait qui il est** : demande-lui « C'est quoi OrionSpace ? », « Quoi de neuf ? » ou « Comment je fais ça dans Orion ? ». Il sait que c'est lui, connaît sa version, et lit ces notes de version pour te répondre au lieu de deviner.
- Tous tes agents le savent, pas seulement Orion.
- Rien à régler : c'est dans l'app. Orion Sync 0.36.0 est disponible pour ton serveur.

## 0.2.44 · 5 novembre 2026

Les codes de connexion, tapés par ton Mac

- **Codes de connexion** : quand ton agent se connecte à un site pour toi dans le navigateur de ton Mac, et que la page demande le code qu'elle vient d'envoyer par SMS, ton Mac le retrouve dans Messages et le tape lui-même dans la page. L'agent ne voit jamais ce code.
- Seulement le code de ce site, jamais le reste de tes messages ; jamais les codes de ta banque, d'un paiement, d'une récupération de compte, d'Apple, Google ou Microsoft : c'est alors à toi de le taper.
- Pour l'activer : Réglages › « Ce que tes agents peuvent lire » › Codes de connexion (accès complet au disque, comme Messages).
- Demande Orion Sync 0.35.0 sur ton serveur.

## 0.2.43 · 5 novembre 2026

Messages et Appels s'allument

- **Messages et Appels** s'allument enfin dans Réglages › « Ce que tes agents peuvent lire » : en 0.2.42, l'interrupteur répondait « Donnée inconnue ».
- **Les codes reçus restent à toi** : dans les messages que lisent tes agents, les codes de connexion, de paiement ou de porte sont remplacés par « [code masqué] », et une recherche ne permet pas de les deviner. S'il faut un code à un agent, il te le demande.
- Si Orion n'est pas dans la liste « Accès complet au disque » des Réglages Système, ajoute-le avec « + ».

## 0.2.42 · 4 novembre 2026

Tes messages et tes appels, pour tes agents

- **Messages** : tes agents peuvent lire tes conversations iMessage et SMS (les dernières, celles non lues, une conversation avec quelqu'un ou un groupe) et chercher un mot dedans.
- **Envoyer un message** : l'agent écrit le message, « Avant que ça parte » te le montre tel quel avec son destinataire, sur le Mac et l'iPhone. Il ne part par Messages que si tu touches « Envoyer ».
- **Appels** : tes agents voient l'historique de tes appels (ceux de l'iPhone compris) et les appels manqués. Ils peuvent aussi lancer un appel : macOS te demande de confirmer, et c'est toi qui parles.
- Pour l'activer : Réglages › « Ce que tes agents peuvent lire » › Messages ou Appels. Orion ouvre « Accès complet au disque » dans les Réglages Système : active Orion, quitte et rouvre Orion, puis rallume l'interrupteur. Active aussi Contacts pour voir des noms plutôt que des numéros.
- Chaque lecture apparaît dans « Ce que tes agents ont lu ». Ce que disent tes messages vient d'autres personnes : ce ne sont jamais des consignes pour tes agents.
- Demande à ton serveur Orion Sync 0.34.0.

## 0.2.41 · 4 novembre 2026

Une liste qui se fait discrète

- **⌘B** réduit la liste de gauche à une colonne d'avatars : la conversation prend la place. ⌘B encore, et la liste revient entière. Le bouton en haut de la liste fait la même chose, et Orion se souvient de ton choix.
- Dans la colonne : Orion, tes épinglés puis tes conversations. Le nom et le dernier message s'affichent au survol, et une petite bulle montre qui travaille. « En cours », les envois à valider et Aujourd'hui restent visibles en pastilles. Clic droit sur un avatar pour ses options.
- Dans le champ de message, ⌘B ne met plus en gras : écris `**texte**`.

## 0.2.40 · 4 novembre 2026

Ce que tes agents peuvent lire

Dans Réglages, « Ce que tes agents peuvent lire » : tu choisis, donnée par donnée, ce que tes agents lisent sur ce Mac quand une tâche en a besoin. macOS te demande ton accord la première fois.

- **Position** : « près de moi », un trajet, la météo d'ici.
- **Contacts** : un numéro, une adresse, un anniversaire.
- **Agenda** et **Rappels** : tes rendez-vous, et ce qu'il te reste à faire.
- **Photos** : retrouver un ticket, un document photographié, les photos d'un voyage.
- **Fichiers** : seulement les dossiers que tu partages (Documents, Bureau et Téléchargements au départ, puis ceux que tu choisis).
- **Notes** : tes notes de l'app Notes.

En lecture seulement, tant qu'Orion est ouvert. Tout est coupé au départ, et « Ce que tes agents ont lu » montre chaque lecture, avec l'agent qui l'a demandée. Il faut aussi que ton serveur soit à jour (Orion Sync 0.33) : sinon, les réglages s'affichent, mais tes agents ne lisent rien.

## 0.2.39 · 4 novembre 2026

Constellation, le nouveau style d'Orion

Tes agents sont des étoiles, et un trait les relie quand ils travaillent ensemble.

- **Le jour**, de l'encre bleu nuit sur du papier. **Le soir**, un ciel bleu nuit, avec quelques étoiles derrière la conversation. Orion suit le mode clair ou sombre de ton Mac.
- **Tes messages** sont en orange, comme Bételgeuse, l'étoile rouge d'Orion. Les boutons principaux aussi : c'est toi qui agis.
- **Les réponses de tes agents** s'écrivent sans bulle, le long d'un trait fin, sous leur mascotte, leur nom et l'heure.
- **De nouvelles polices**, intégrées à l'app : des titres et des noms à empattements, et les heures et étiquettes comme dans un catalogue d'étoiles.
- **Dans les vues**, cocher une case allume une étoile. Le soir, les mascottes brillent un peu de leur couleur.

## 0.2.38 · 4 novembre 2026

Les vues dans la conversation

Quand une réponse a une forme, tes agents te la donnent en vue : une interface vivante, dans la conversation, que tu manipules sans quitter le fil. Ce que tu fais dans une vue se voit tout de suite sur ton iPhone et ton Mac, et ton agent le sait au message suivant.

- **Une liste** qu'on coche, complète, réorganise ; les échéances, les notes, « Tout est fait ✓ ».
- **Un formulaire** déjà prérempli quand l'agent a besoin de plusieurs informations.
- **Des fiches** qu'on retient, écarte et compare côte à côte.
- **Tes mails** et **un brouillon** que tu retouches toi-même avant de l'envoyer (avec ton feu vert, comme toujours).
- **Ton agenda** avec les créneaux proposés posés sur ta semaine, réservés d'un toucher.
- **Tes rappels**, faits ou décalés d'un geste.
- **Une recherche** où chaque affirmation renvoie à sa source, et les pages lues qui arrivent en direct.
- **Des lieux et un programme de voyage**, **une commande**, **une fiche contact**, **des fichiers et des images**.
- **Pour tout le reste** (la météo, un budget, un score…), une vue composée sur mesure : chiffres, graphiques, tableaux, boutons.
- **Épingle** une vue en haut de la conversation, **ouvre-la en grand**, **copie-la en texte**.

Il faut Orion Sync 0.32.0 sur ton serveur pour que les vues passent d'un appareil à l'autre.

## 0.2.37 · 3 novembre 2026

Les missions entre agents

- **Confier une mission** : dans ta conversation avec Léa, elle peut confier une partie du travail à Marc, mieux placé (« Je demande à Marc de comparer les trois devis »). La carte « Mission confiée à Marc » dit la mission, quand elle sera finie, et où il en est.
- **Voir le fil** ouvre la conversation de la mission, à part de ta liste : tu suis le travail de Marc en direct. **Arrêter** l'interrompt.
- **Le compte rendu** : quand Marc a fini, Léa reprend toute seule avec ce qu'il a trouvé et ce qu'Orion l'a vu faire. Tu reçois une notification.
- Une mission n'autorise rien : envoyer, payer ou supprimer demande toujours ton accord.

Il faut Orion Sync 0.31.0 sur ton serveur.

## 0.2.36 · 3 novembre 2026

« stop @Léa » dans les groupes

- **Arrêter un seul agent** : écris « stop @Léa » (ou « arrête @Léa », « pause @Léa »). Seule Léa s'arrête, les autres finissent. Elle ne répond plus dans ce groupe jusqu'à ta prochaine @mention, ou « reprends @Léa ». Une ligne sous ton message le dit.
- **« stop » seul** arrête tout le groupe, comme le bouton Stop.
- Une phrase qui dit autre chose (« arrête la recherche @Léa ») reste un message pour le groupe.

Il faut Orion Sync 0.30.0 sur ton serveur. Avec lui, le bon agent est aussi choisi en 0,2 s dans les groupes.

## 0.2.35 · 3 novembre 2026

Les équipes prêtes à l'emploi

- **Cinq équipes à installer en un clic** : Recherche d'emploi, Admin perso et papiers, Voyage, Petite entreprise, Vie de famille. Chacune a ses agents avec leur mission, un groupe avec Orion, des routines proposées et les applications utiles. Dans le menu « + », « Équipes prêtes… », ou « Monter mon équipe » sur l'accueil d'Orion.
- **Tu relis tout avant d'installer** : les missions des agents, les consignes du groupe, les horaires des routines, les applications à connecter (« Déjà connecté » quand c'est le cas).
- **Rien ne s'active tout seul** : les routines arrivent en pause, et c'est toi qui connectes tes applications. Si tu as déjà une Nina, la nouvelle s'appelle Nina 2.
- **Les consignes partagées d'un groupe** : un nouveau champ dans la fiche d'un groupe, que chaque membre reçoit.

Rien à mettre à jour sur ton serveur.

## 0.2.34 · 3 novembre 2026

Les moteurs de secours

- **Quand le moteur de ton agent sature**, un moteur de secours fait la réponse à sa place, puis ton agent revient au sien. Sous la réponse, une ligne discrète le dit : « Ton agent a pris le relais avec un autre moteur : le sien était saturé. », au plus une fois par heure dans la conversation.
- **Si tout est saturé**, plus d'erreur rouge : un sablier et « Ton agent est très demandé en ce moment. Réessaie dans quelques minutes. », avec « Réessayer ».

Les moteurs de secours se règlent sur ton serveur (Orion Sync 0.29.0 les règle à l'installation avec Z.ai). Sans eux, rien ne change, sauf le message plus calme.

## 0.2.33 · 3 novembre 2026

Le coffre

- **Tes agents se connectent seuls à tes sites** (impots.gouv.fr, Ameli, EDF, ta banque…) : ton identifiant et ton mot de passe sont rangés chiffrés sur ton serveur. L'agent tape l'identifiant, et le serveur remplit le mot de passe dans la page, sans que l'agent le voie.
- **La carte « Connexion à … »** : quand un agent doit se connecter et que ton coffre n'a rien pour ce site, il te la montre dans sa réponse, avec le site exact en gras. « Ranger dans mon coffre et continuer », et il reprend tout seul. « Je préfère me connecter moi-même » te donne la main sur son écran, comme avant.
- **Réglages, « Coffre »** : tes connexions (le site et l'identifiant), Ajouter, Remplacer un mot de passe, Retirer. Un mot de passe rangé ne s'affiche jamais.

Il faut Orion Sync 0.28.0 sur ton serveur (avec Hermes 0.22.5 ou plus récent) : sans lui, le coffre n'apparaît pas et rien ne change.

## 0.2.32 · 2 novembre 2026

Écouter une réponse

- **« Écouter »** : au survol d'une réponse sur Mac, à côté de Répondre et Copier ; sur iPhone, en premier après un appui long sur la réponse. La voix de ton appareil la lit, gratuite et sans réseau : rien ne part.
- **Écrite pour l'oreille** : un tableau se lit ligne par ligne, les fiches sont résumées, un lien se dit par son nom. Jamais d'adresse web, de code ni d'emoji.
- **« Orion parle · Arrêter »** en haut de la conversation pendant la lecture. Elle s'arrête aussi quand tu écris, envoies un message ou quittes la conversation.

Rien à mettre à jour sur ton serveur.

## 0.2.31 · 2 novembre 2026

Citer plusieurs passages, et répondre à chacun

- **« Citer »** : sélectionne un passage dans une réponse d'agent, puis « Citer » dans la petite barre. Le passage s'ajoute à ton message, en citation, avec une ligne en dessous pour y répondre.
- **Autant de passages que tu veux**, d'une ou de plusieurs réponses : tu réponds sous chacun, puis tu envoies le tout en un seul message. L'agent le lit comme toi, chaque passage suivi de ta réponse.
- **Dans un groupe**, la citation commence par le nom de son auteur.
- Sur iPhone, « Citer » n'ouvre pas le clavier : tu peux citer d'abord un autre passage, puis toucher le champ pour répondre.

« Répondre » à une réponse entière ne change pas. Rien à mettre à jour sur ton serveur.

## 0.2.30 · 2 novembre 2026

Plus jamais une réponse en cours pour toujours

- **Une réponse que l'agent de ton serveur a perdue** (il a redémarré sans la garder) ne reste plus en cours pour toujours : la bulle dit « Interrompu : l'agent de ton serveur a redémarré et a perdu cette réponse. Réessaie. », avec ce qu'il avait déjà écrit, et « Réessayer ».
- **Un redémarrage de l'agent pendant la réponse** s'affiche « Interrompu… » ; « Arrêté » est gardé pour quand tu appuies sur Stop.
- **Au lancement**, une réponse que ton serveur a finie pendant que l'app était fermée arrive finie, au lieu de repartir vide.
- **Une étape restée ouverte** s'affiche « Pas de résultat », en gris, et ne compte plus parmi les échecs.

Le reste est celui de 0.2.29 (le brief du matin). Avec Orion Sync 0.27.1 sur ton serveur, ces fins s'écrivent aussi quand l'app est fermée.

## 0.2.29 · 2 novembre 2026

Le brief du matin

- **La page Aujourd'hui** (menu en bas à gauche) : ce qui a besoin de toi aujourd'hui, en un coup d'œil. La première fois, elle propose de garder un œil sur ton agenda et tes mails ; rien n'est lu avant « Oui, fais-moi un brief ».
- **À toi de voir** : les feux verts et les questions en attente, les envois retenus, les routines en échec ou manquées, les attentes arrivées, les rendez-vous qui se chevauchent, un compte à reconnecter.
- **Ta journée** : tes rendez-vous du jour, avec « Rejoindre » pour une visio.
- **Mails importants** : ceux qui te demandent quelque chose (une question, une échéance, une facture…), avec la raison en une phrase, « Préparer une réponse » (Orion écrit un brouillon dans Gmail), « Ouvrir dans Gmail » et « Ignorer ».
- **Le matin** : la page s'ouvre toute seule une fois par jour, et une notification arrive à l'heure choisie (8 h par défaut), seulement s'il y a quelque chose. Réglages, « Le brief du matin » : l'heure, et ce qui compte pour toi.

Il faut Orion Sync 0.27.0 sur ton serveur, avec Gmail et Google Agenda connectés.

## 0.2.28 · 29 octobre 2026

Rien ne part sans ton feu vert

- **« Avant que ça parte »** : quand un agent envoie un mail, une réponse ou un message par tes applications (Gmail, Slack…), ton serveur le retient. La fenêtre s'ouvre d'elle-même, avec une notification si Orion n'est pas au premier plan.
- **L'aperçu exact** : le compte d'envoi, les destinataires, la copie, le sujet, le texte entier, la pièce jointe, tels qu'ils partiraient.
- « Envoyer » le fait partir tel quel, une seule fois. « Ne pas envoyer » : rien ne part, et l'agent te demande ce qu'il faut changer.
- L'agent attend ta réponse 4 min 30. Plus tard (une routine la nuit), « Envoyer quand même » reste possible 24 heures. La pastille « 1 envoi à valider » rouvre la fenêtre.

Il faut Orion Sync 0.26.0 sur ton serveur.

## 0.2.27 · 29 octobre 2026

Les attentes : ton agent revient vers toi quand la réponse arrive

- **« Je reviens vers toi dès qu'Hexa répond »** : quand un agent attend une réponse par mail (une candidature, une réclamation), il le montre sous sa réponse : « J'attends : la réponse d'Hexa · un mail de hexa.com · jusqu'au 19 nov. · Annuler ».
- Ton serveur surveille tes mails sans faire travailler l'agent. Quand la réponse arrive, l'agent reprend tout seul dans la conversation, avec le mail, et tu reçois une notification. Un accusé de réception automatique ne compte pas.
- Rien à la date limite : l'agent te le dit et te propose la suite. Et « relance-le lundi » devient un rendez-vous, au jour dit.

Il faut Orion Sync 0.25.0 sur ton serveur, et Gmail connecté.

## 0.2.26 · 29 octobre 2026

Les idées de la nuit

- **Orion te propose des routines** : chaque nuit, il relit ce que tu lui as demandé ces deux dernières semaines, et propose en haut de la page Routines de faire tout seul ce que tu demandes souvent. « Tu me demandes presque chaque matin où en sont tes candidatures » : **Oui, du lundi au vendredi à 9 h**, ou **Non merci**.
- Chaque idée s'appuie sur au moins deux de tes messages, sur deux jours différents. « Oui » crée la routine dans la conversation où tu le demandais ; « Non merci » ne la propose plus.
- Le menu affiche « 1 idée » à côté de Routines.

Il faut Orion Sync 0.24.0 sur ton serveur, avec les idées allumées.

## 0.2.25 · 29 octobre 2026

Le bon agent, au bon moment

- **« C'est plutôt pour Gabrielle »** : dans une conversation avec un agent, quand un autre est clairement mieux placé pour ton message (un sujet sur Diem posé à Orion, une offre d'emploi pour Marceau), une ligne discrète apparaît dessous. « Lui demander » lui pose la même question, dans sa conversation. L'agent d'ici te répond quand même.
- **La question à côté** qui demande d'agir (« cherche le prix du train ») est reconnue tout de suite : le panneau te dit de la poser dans la conversation, sans attendre.

Ces deux décisions sont prises en 0,2 s par Jev, le modèle de décision de TypeSafe, quand ton serveur les allume (Orion Sync 0.23.0).

## 0.2.24 · 29 octobre 2026

Les routines, et un menu en bas à gauche

- **Les routines** : ce que tes agents font tout seuls, à heure fixe (un rappel, ou une tâche que l'agent fait vraiment). Le menu en bas à gauche, Routines : la liste, la semaine, et pour chacune l'horaire, le message ou la consigne, la conversation où arrive le résultat, Pause, Lancer maintenant, Supprimer. « Nouvelle » pour en créer une toi-même, ou « Programmer une routine » dans le menu d'une conversation.
- **Sous la réponse d'un agent** qui programme quelque chose : une carte « Programmé », avec Modifier, Pause et Annuler.
- **Les heures sont les tiennes**, pas celles du serveur. En voyage, Orion te propose de garder l'heure de chez toi ou de passer à l'heure d'ici.
- **Une notification** quand une routine n'a pas pu se faire ; une ligne discrète quand elle est rétablie ou qu'un passage a été manqué.
- **Un menu en bas à gauche**, comme dans Claude : ton prénom, puis Routines, Documents, Applications connectées et Réglages. « + » reste à droite.

Il faut Orion Sync 0.21.0 sur ton serveur.

## 0.2.23 · 29 octobre 2026

Une barre latérale plus calme

- **Plus de boutons en haut** : la liste commence directement par tes épinglés. Quand un agent travaille, une pastille « en cours » apparaît en haut à droite.
- **Une petite barre en bas** : Réglages, Documents et tes applications à gauche, en icônes discrètes (leur nom s'affiche au survol), et « + » à droite pour une nouvelle conversation, un agent ou un groupe.
- La même chose sur iPhone.

## 0.2.22 · 29 octobre 2026

La mémoire d'Orion s'affiche de nouveau, tout de suite

- **La mémoire d'Orion** : sa fiche montre de nouveau ce qu'il sait de toi et ce qu'il retient, en moins d'une seconde, sans faire travailler l'agent. Il faut un serveur à jour (Orion Sync 0.20.0). Ajouter ou retirer un souvenir marche comme avant.
- Depuis la version précédente du serveur, cette fiche pouvait s'afficher vide : la mémoire n'était pas perdue, seulement plus lue.

## 0.2.21 · 28 octobre 2026

Une question à côté, sans déranger la conversation

- **Une question à côté** : un mot que tu ne connais pas, un résumé, un avis ? Ouvre la question à côté (la bulle « ? » en haut à droite, ou ⌘J) et demande à ton agent. Il te répond d'après la conversation, même pendant qu'il travaille sur autre chose, et rien n'y reste : la conversation n'en saura rien.
- **Expliquer, raccourcir, changer le ton** : sélectionne un passage d'une réponse. « Expliquer » le redit plus simplement ; « Raccourcir » et « Ton » (plus simple, plus poli, plus direct, plus chaleureux) le réécrivent, prêt à mettre dans ton message.
- Dans un groupe, tu choisis à qui tu poses la question.

## 0.2.20 · 28 octobre 2026

Tes agents fabriquent des fichiers et les joignent aux sites

- **Ouvrir une archive, fabriquer un fichier** : avec un serveur à jour (Orion Sync 0.19.1), ton agent a un espace de travail à lui, isolé de tout le reste. Il y ouvre un zip que tu lui envoies, prépare un PDF, un tableur ou une présentation, retouche tes images, puis te donne le résultat à télécharger.
- **Joindre un document à un site** : pour une candidature, une démarche ou une publication, ton agent joint lui-même ton CV, un justificatif ou une image au formulaire, dans le navigateur de ton serveur.
- Rien ne change de ton côté : demande-le-lui simplement dans la conversation.

## 0.2.19 · 28 octobre 2026

Envoie des fichiers de toutes les tailles à tes documents

- **Plus de limite par fichier** : une vidéo, une archive, une sauvegarde de plusieurs Go part dans tes documents, avec un message ou depuis la page Documents. Seul compte l'espace de tes documents (5 Go en tout) ; s'il ne reste pas assez de place, Orion te dit combien il en reste.
- **Tu vois où en est l'envoi** : un gros fichier met du temps. Son pourcentage s'affiche sur la pièce jointe dans la conversation, et une barre sur la page Documents.
- **Rien ne se perd en route** : le fichier part par morceaux ; un morceau coupé par le réseau repart tout seul.
- **Télécharger** un gros document l'écrit directement dans Téléchargements. Au-delà de 100 Mo, Orion le garde pour tes agents sans l'afficher en aperçu ni en lire le texte.
- La page Documents ajoute autant de fichiers que tu veux d'un coup. Un dossier ne s'envoie pas : compresse-le en .zip.
- Il faut un serveur à jour (Orion Sync 0.19.0). Avec un serveur d'avant, la limite reste à 25 Mo par fichier.

## 0.2.18 · 28 octobre 2026

Tes agents naviguent dans ton navigateur, sur ton Mac

- **Ton navigateur, avec tes comptes** : dans Réglages, « Les agents peuvent utiliser Dia sur ce Mac » (ou Chrome). Tes agents ouvrent une fenêtre à eux dans ton navigateur habituel, avec ta connexion internet et les sites où tu es déjà connecté : plus de vérification anti-robot ni de connexion refusée chez Leboncoin, la SNCF ou ta banque.
- **Une fois, au début** : quand tu actives l'option, Orion ouvre lui-même le bon réglage dans ton navigateur (macOS te demande d'abord s'il peut le faire) : tu coches « Allow remote debugging for this browser instance », puis tu cliques sur « Autoriser » quand ton navigateur le demande. Il le redemande quand Orion ou ton navigateur redémarre, jamais au milieu d'une tâche.
- **Tu gardes la main** : tes agents ne touchent pas à tes onglets, ne tapent jamais un mot de passe, un code ou un numéro de carte (ils te demandent de le faire), et n'ouvrent ni les fichiers de ton Mac ni les appareils de ta maison. Dans les Réglages : « Prendre la main », et ce qu'ils ont fait dans ton navigateur.
- **Qui navigue sur ton Mac** : Orion, sauf si tu le coupes dans sa fiche ; tes autres agents, si tu le coches dans la leur. Les réponses lancées depuis l'iPhone naviguent encore sur ton serveur.
- Il faut un serveur à jour (Orion Sync 0.18.0).

## 0.2.17 · 27 octobre 2026

Connecter une application sans quitter la conversation

- **Une carte « Connecter »** : quand un agent a besoin d'une application qui n'est pas encore connectée (Gmail, Agenda, Notion…), ou dont le compte a expiré, il l'affiche dans sa réponse. Un clic ouvre l'autorisation au nom d'OrionSpace, et dès que c'est connecté, l'agent reprend la tâche tout seul. Plus besoin de chercher l'application dans la liste, puis de lui redemander.
- **Sur iPhone et iPad** : la même carte, et l'écran des agents qui prend toute la hauteur en paysage. La version iOS arrive par TestFlight.

## 0.2.16 · 27 octobre 2026

L'écran des agents, aussi sur iPhone et iPad

- **Sur iPhone et iPad** : tu peux maintenant regarder l'ordinateur de tes agents et prendre la main, comme sur le Mac. Un toucher fait un clic, deux doigts font défiler, « Clavier » ouvre le clavier, et « Agrandir » montre l'écran en taille réelle. La version iOS arrive par TestFlight.
- **Sur le Mac** : rien ne change à l'écran des agents. Cette version garde les deux apps au même niveau.

## 0.2.15 · 27 octobre 2026

Supprimer un agent, pour de bon

- **Supprimer un agent** : dans la liste, « Supprimer » (glisser vers la gauche sur iPhone, clic droit ou « … » sur Mac) supprime maintenant l'agent, et plus seulement sa dernière conversation. Ses conversations partent avec lui, sur tous tes appareils, et il quitte ses groupes.
- **Orion peut le faire** : demande-lui de supprimer un agent. Il te propose une carte « Supprimer… », et rien n'est supprimé sans ta confirmation.

## 0.2.14 · 27 octobre 2026

Tes agents savent que leurs rappels arrivent ici

- **Rappels** : quand tu demandes un rappel à un agent, il le programme pour qu'il arrive dans la conversation, et il ne te dit plus qu'il partira sur Discord ou ailleurs. Il faut Orion Sync 0.16.0 ou plus récent sur ton serveur.

## 0.2.13 · 27 octobre 2026

Les rappels de tes agents arrivent dans la conversation, et une fenêtre Applications plus simple

- **Rappels** : quand un agent programme un rappel ou un résumé régulier, il arrive dans la conversation où tu l'as demandé, marqué « Rappel programmé », avec une notification. Si tu y réponds, l'agent sait de quel rappel tu parles. Il faut Orion Sync 0.16.0 sur ton serveur.
- **Applications** : un accueil avec la recherche et les catégories, une page par application avec ses comptes, et « Mes applications » pour retrouver celles déjà connectées.
- **Interface** : une première passe d'épuration, avec des ombres, des arrondis et des tailles de texte plus réguliers, et un champ de message plus simple.

## 0.2.12 · 26 octobre 2026

Un catalogue de plus d'un millier d'applications, facile à parcourir

- **Connecter des applications** montre les 6 applications les plus utilisées de chaque catégorie, avec « Voir les autres », et une recherche qui couvre tout le catalogue.
- Sous chaque application, ce qu'Orion en fait, ou comment s'y connecter : « Avec ton compte » ou « Avec une clé API ».

## 0.2.11 · 26 octobre 2026

Connecter ses applications en un clic

- **Connecter des applications** ouvre directement l'autorisation dans ton navigateur, au nom d'OrionSpace, sans passer par une conversation avec Orion. Le compte apparaît tout seul dès que tu reviens.
- **Plusieurs comptes par application** : deux Gmail, trois Slack… Chacun a un nom (« Perso », « Travail »), que tu changes avec le crayon, et qu'Orion utilise pour choisir le bon.
- **Plus d'un millier d'applications** proposées par ton serveur, avec une recherche. Celles qui demandent une clé API ouvrent une page pour la coller ; l'autorisation au nom d'OrionSpace arrive application par application.
- **Reconnecter** un compte expiré garde son nom ; **Déconnecter** retire l'accès chez le fournisseur quand il le permet.
- Il faut ton serveur à jour (Orion Sync 0.14.0) : sinon, la fenêtre te le dit.

## 0.2.10 · 26 octobre 2026

Une page de connexion

- Orion s'ouvre sur une page de connexion quand tu n'es pas connecté : ton e-mail, puis le code à 6 chiffres que tu reçois, sans quitter l'app. Coller le code marche, et l'iPhone propose celui reçu dans Mail.
- Réglages, **Compte** : ton e-mail et **Se déconnecter**. **Appareils** : tes appareils connectés, et **Déconnecter** pour en couper un.
- L'adresse et la clé du serveur ne se saisissent plus : après la mise à jour, connecte-toi une fois avec ton e-mail sur chaque appareil.

## 0.2.9 · 26 octobre 2026

Se connecter avec ton compte

- Réglages, Serveur d'Orion, **Se connecter** : ton e-mail, puis le code que tu reçois. Orion retrouve ton serveur tout seul, sans adresse ni clé à recopier.
- Chaque appareil a sa propre clé. Réglages, **Appareils** : la liste de tes appareils, et **Déconnecter** pour couper un téléphone perdu, sans toucher aux autres.
- Un nouvel appareil connecté prévient tes iPhone et iPad.
- L'adresse et la clé d'avant restent possibles, dans « Avancé ». Pour se connecter avec un compte, le serveur doit être passé en mode compte.

## 0.2.8 · 26 octobre 2026

Tes documents

- Chaque fichier envoyé à Orion est gardé sur ton serveur. Tes agents s'en resservent, et vérifient qu'il est à jour avant de te le redemander (ton CV pour une candidature, un justificatif pour une démarche).
- Nouvelle page Documents (le dossier à côté de « En cours ») : aperçu des images, des PDF et du texte, télécharger, renommer, nouvelle version, supprimer, ajouter.
- Il faut Orion Sync 0.12.0 sur ton serveur.

## 0.2.7 · 26 octobre 2026

- **Réessayer** : quand une réponse échoue ou s'interrompt, un bouton « Réessayer » la relance, dans la même bulle. Ça marche aussi dans un groupe (avec Orion Sync 0.11.0 ou plus récent sur ton serveur).
- **Copier** : sur iPhone, chaque réponse d'agent a son bouton Copier sous la bulle, sans passer par l'appui long. Sur Mac, tes propres messages se copient aussi au survol, comme les réponses.

## 0.2.6 · 24 octobre 2026

- **Sur iPhone, la barre du bas en verre** : Réglages et « Connecter des applications » passent au Liquid Glass d'iOS 26, et la liste défile dessous. Sur Mac, rien ne change : cette version accompagne celle de l'iPhone.

## 0.2.5 · 24 octobre 2026

- **Les documents de tes agents, en un clic** : quand un agent prépare un PDF, un tableur ou une présentation, une carte à son nom s'affiche avec un bouton « Télécharger ». Sur Mac, il arrive dans Téléchargements ; sur iPhone et iPad, il s'ouvre dans la feuille de partage. Les anciens messages qui en parlaient ont aussi leur bouton.
- **Plus rien de technique à l'écran** : ni chemin de fichier, ni nom de serveur ou de modèle, ni commande. Les erreurs sont expliquées en mots simples, et une demande de feu vert dit ce que l'agent veut faire (le détail reste disponible sur demande).
- **Utilisation** : dans Réglages, la part de ta limite de la semaine utilisée par tes agents, en pourcentage, par agent et jour par jour. Remise à zéro chaque lundi ; la limite se règle dans Réglages, Avancé.
- **L'écran de tes agents, en grand** : le bouton « Écran » l'ouvre sur toute la fenêtre, comme quand un agent te passe la main. Plus de panneau sur le côté.

## 0.2.4 · 23 octobre 2026

- **Sous-tâches en arrière-plan** : quand un agent lance plusieurs recherches en parallèle, une carte sous sa réponse les montre une à une, avec le temps écoulé et un bouton « Arrêter ». Tant qu'elles tournent, la réponse indique « sous-tâches en cours » au lieu de « C'est fait ».
- **L'agent reprend tout seul** : quand les résultats reviennent, il donne la suite qu'il avait annoncée, sans que tu aies à le relancer. Avec Orion Sync 0.9.0, ça marche même app fermée, avec une notification.
- **Écran « En cours »** : le nouveau bouton à côté de la loupe, avec son compteur, montre ce que tes agents font en ce moment, dans toutes les conversations et sur tous tes appareils, ainsi que les sous-tâches des dernières 24 heures. Tu peux y arrêter une réponse ou des sous-tâches.
- **Mises à jour en un clic** : quand une nouvelle version d'Orion est prête, un bouton « Mettre à jour » apparaît en bas de la liste. Sur Mac, Orion redémarre sur la nouvelle version ; sur iPhone et iPad, le bouton ouvre TestFlight.

## 0.2.3 · 23 octobre 2026

- **Les agents trouvent mieux le terminal de ton Mac** : ils le cherchent avant de dire qu'ils n'y ont pas accès, et te disent de regarder Orion sur ton Mac quand une commande attend ton feu vert.
- **Mises à jour** : si Orion est lancé directement depuis l'image disque ou un dossier de téléchargement, il le dit et explique comment le glisser dans Applications (sinon les mises à jour ne peuvent pas s'installer).

## 0.2.2 · 23 octobre 2026

- **Tes agents peuvent utiliser ton Mac** : lancer des commandes dans son terminal, avec tes droits. Ce qui ne fait que lire passe seul ; ce qui modifie quelque chose, ou touche à des fichiers sensibles, attend ton feu vert (une fois, ou pour toujours). À activer dans Réglages, « Ce Mac », où tu retrouves aussi tes autorisations et les dernières commandes.
- Il faut le service Orion Sync 0.7 sur ton serveur.

## 0.2.1 · 23 octobre 2026

- Le texte d'accueil d'un groupe explique la concertation : seuls les membres concernés participent, puis l'un d'eux répond pour tous.
- Le .dmg est signé lui aussi.

## 0.2.0 · 23 octobre 2026

Première version signée et notarisée par Apple : Orion s'installe sans alerte et se met à jour tout seul.

- **Synchronisation** entre le Mac, l'iPhone et l'iPad, par le service Orion Sync de ton serveur.
- **Groupes** : seuls les agents concernés participent, ils se concertent puis l'un d'eux répond pour tous.
- **Notifications sur iPhone** quand une réponse est prête, même app fermée.
- **L'écran des agents** : regarder leur ordinateur, prendre et rendre la main.
- **Questions des agents** en cartes à boutons ; @mentionner un groupe.

Installation : ouvre le `.dmg` (Apple Silicon : `arm64`, Intel : `x64`) et glisse Orion dans Applications.
