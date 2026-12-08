# Empaqueter Orion : plan

**État (23 octobre 2026)** : tout est en place.
- Orion est signée avec le certificat **Developer ID Application: Thanh Tran (ZZFMM59KZH)** et **notarisée** par Apple, le ticket agrafé dans l'app. Le `.dmg` est signé lui aussi (depuis 0.2.1).
- Les versions sont publiées depuis le Mac dans le dépôt public [`thanhtran0302/orion-releases`](https://github.com/thanhtran0302/orion-releases) ; l'app installée s'y met à jour seule (vérifié de 0.2.0 à 0.2.2, à condition qu'elle ait été glissée dans Applications depuis le Finder, voir l'étape 5).
- La CI de release (étape 6) reste possible, mais elle attend ses secrets dans GitHub : on publie pour l'instant depuis le Mac (étape 5).

Objectif : un `.dmg` signé et notarisé par Apple, et des mises à jour automatiques depuis GitHub Releases.

## En bref

| Étape | Outil | Coût |
|---|---|---|
| Construire le `.app` et le `.dmg` | electron-builder | Gratuit (MIT) |
| Signer | Certificat « Developer ID Application » | Apple Developer Program : 99 USD par an |
| Notariser | `notarytool` d'Apple, appelé par electron-builder | Compris dans l'abonnement Apple |
| Mettre à jour | electron-updater + GitHub Releases | Gratuit |
| Construire en CI | GitHub Actions, macOS | Gratuit pour un dépôt public |

Le seul coût fixe est l'abonnement Apple. Vérifie le prix sur <https://developer.apple.com/programs/>.
Compte environ une journée pour tout mettre en place la première fois.

## 1. Construire avec electron-builder (en place)

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm dist
```

Environ une minute. Le résultat va dans `release/` (ignoré par git) :

| Fichier | Contenu |
|---|---|
| `Orion-0.1.0-arm64.dmg` | Apple Silicon, environ 145 Mo |
| `Orion-0.1.0-x64.dmg` | Intel, environ 150 Mo |
| `mac-arm64/Orion.app`, `mac/Orion.app` | Les apps elles-mêmes (le dossier Intel s'appelle `mac`) |

Ce qui est en place :
- `electron-builder` 26.15 en dépendance de développement.
- `electron-builder.yml` : liste blanche `files` (`out/**`, `package.json`, sans `.env` ni `.env.*`), `.dmg` arm64 et Intel. `notarize: false`, et pas de bloc `publish` ni de cible `zip` : ils reviennent aux étapes 3 et 4.
- `appId: io.github.thanhtran0302.orion`, définitif. Il ne doit plus changer après la première version publiée.
- `build/entitlements.mac.plist` : seulement `com.apple.security.cs.allow-jit`. Il ne sert qu'une fois l'app signée avec le runtime renforcé (`hardenedRuntime: true`).
- `package.json` : script `dist`, `description`, `author` (« Thanh Tran »), `license` (« MIT »), `repository` (le dépôt public du code, `thanhtran0302/orion`), et le script `release` (étape 4).
- Dépendances : seul `pdfjs-dist` reste dans `dependencies`, car le processus principal le charge depuis `node_modules`. React, react-markdown, remark-gfm, lucide-react, simple-icons et Sora sont dans `devDependencies` : Vite les intègre déjà au build de l'interface.

Ce qui a été vérifié sur le build du 20 octobre :
- **Pas de `.env` dans l'app.** La liste de `app.asar` ne contient que `out/`, `package.json`, `pdfjs-dist` et `@napi-rs/canvas`. Le jeton du `.env` n'apparaît dans aucun fichier de `Resources`, ni pour arm64 ni pour Intel. À refaire après chaque build :
  ```bash
  npx @electron/asar list release/mac-arm64/Orion.app/Contents/Resources/app.asar | grep -i env
  ```
  La commande ne doit rien afficher.
- **L'app se lance** : l'interface se charge depuis `app.asar`, l'état « Prêt » s'affiche.
- **Les PDF sont lus** : un PDF joint dans l'app empaquetée part bien en texte dans la requête `POST /v1/runs`. Test fait avec un faux serveur Hermes local et un profil isolé, sans toucher à tes données ni à ton serveur.
- pnpm n'a pas posé de problème : pas besoin de `node-linker=hoisted`.

À savoir :
- **`@napi-rs/canvas`** : dépendance optionnelle de pdfjs (environ 27 Mo). Elle ne sert pas à extraire le texte, et pnpm n'installait que la version arm64, inutilisable dans l'app Intel. Elle est exclue (`"!**/node_modules/@napi-rs/**"` dans `files`) : plus de dossier `app.asar.unpacked`.
- **Signature** : sans certificat, electron-builder ne signe pas. L'app garde la signature ad hoc d'Electron, que la modification du paquet rend invalide (`codesign --verify` échoue). Ça marche sur le Mac qui a construit l'app. Sur un autre Mac, une app téléchargée risque d'être déclarée « endommagée ». Voir « Sans abonnement Apple ».
- **Le build écrase `out/`** avec la version de production. Si `pnpm dev` tourne en même temps, relance-le après le build.

Points d'attention pour la suite :
- **Le `.env` ne doit jamais entrer dans l'app.** `loadDevEnv()` ne le lit pas une fois empaquetée, mais sans la liste `files` le fichier serait copié dans `app.asar` avec ton jeton. Ne retire pas cette liste.
- **Icône** : `build/icon.png` (1024 px) suffit. electron-builder en tire le `.icns`.
- Pas de bac à sable App Store : Orion est distribuée hors Mac App Store, avec Developer ID.

## 2. Signer

1. Inscris-toi à l'Apple Developer Program (99 USD par an, compte individuel ou organisation).
2. Crée un certificat **Developer ID Application**. Seul le titulaire du compte peut le faire. Le plus simple : Xcode, Réglages, Comptes, Gérer les certificats.
3. Exporte-le en `.p12` avec un mot de passe, depuis Trousseau d'accès.
4. En local, electron-builder trouve le certificat tout seul dans le Trousseau. En CI, il le lit dans `CSC_LINK` (le `.p12` en base64) et `CSC_KEY_PASSWORD`.

Ensuite, `pnpm dist` sans `CSC_IDENTITY_AUTO_DISCOVERY=false` : electron-builder signe avec le certificat du Trousseau. Le build non signé de l'étape 1 se lance chez toi, mais Gatekeeper le bloquera chez les autres.

## 3. Notariser

Apple vérifie l'app et délivre un ticket. electron-builder envoie l'app, attend la réponse et agrafe le ticket.

Dans `electron-builder.yml`, passe `notarize` à `true`.

Le plus propre : une clé API App Store Connect (Utilisateurs et accès, Intégrations, clé d'équipe avec le rôle « Developer »).

| Variable | Valeur |
|---|---|
| `APPLE_API_KEY` | Chemin du fichier `.p8` |
| `APPLE_API_KEY_ID` | Identifiant de la clé |
| `APPLE_API_ISSUER` | Identifiant de l'émetteur |

Autre option : `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` (mot de passe pour app, créé sur appleid.apple.com) et `APPLE_TEAM_ID`.

Vérifier un build :

```bash
codesign --verify --deep --strict --verbose=2 release/mac-arm64/Orion.app
spctl --assess --type execute --verbose release/mac-arm64/Orion.app
xcrun stapler validate release/Orion-0.1.0-arm64.dmg
```

## 4. Mettre à jour depuis GitHub Releases (en place)

- `src/main/updates.ts` : dans l'app empaquetée seulement, vérifie au lancement puis toutes les 6 heures, télécharge en arrière-plan et installe à la fermeture.
- Réglages, Avancé, « Version d'Orion » : l'état en une phrase, un bouton « Rechercher », puis « Redémarrer » quand la nouvelle version est prête.
- `electron-builder.yml` : cible `zip` (arm64 et Intel) et bloc `publish`, en release brouillon.
- `package.json` : `repository` et le script `release`.

**Pourquoi un dépôt à part.** `OrionSpace` est privé : l'app ne pourrait pas lire ses releases sans embarquer un jeton GitHub, ce qu'il ne faut pas faire. Les binaires partent donc dans un dépôt **public** dédié, `thanhtran0302/orion-releases`, qui ne contient que les releases. Crée-le une fois (vide, public), avant la première publication. Sinon, l'app reçoit un 404 en cherchant une mise à jour : sans conséquence, elle continue normalement.

- electron-builder publie le `.dmg`, le `.zip` et `latest-mac.yml` dans une release GitHub.
- L'app lit `latest-mac.yml`, télécharge le `.zip` et l'installe au prochain lancement.
- Sur macOS, **la mise à jour automatique exige une app signée**.
- Plus tard : une ligne « Mise à jour disponible » dans Réglages, Avancé, à côté de la version.

## 5. Publier une version (depuis le Mac)

Une fois pour toutes, le Mac a :
- le certificat **Developer ID Application** dans le Trousseau (Xcode, Réglages, Comptes, Gérer les certificats, **+**) ;
- le mot de passe de notarisation, rangé par notarytool sous le nom `orion-notary` (un mot de passe pour app créé sur account.apple.com) :

  ```bash
  xcrun notarytool store-credentials "orion-notary" --apple-id "<ton identifiant Apple>" --team-id ZZFMM59KZH
  ```

Pour chaque version :

1. Monte la version dans `package.json` (par exemple `0.2.1`), et écris ses nouveautés en tête de `CHANGELOG.md`, dans une section `## 0.2.1 · <date>` : l'app les montre une fois après la mise à jour (« Quoi de neuf »), sur Mac comme sur iPhone, et `pnpm test` échoue si la section manque.
2. Construis, signe et notarise (une dizaine de minutes : Apple vérifie l'app Apple Silicon puis l'app Intel) :

   ```bash
   APPLE_KEYCHAIN_PROFILE=orion-notary pnpm dist
   ```

3. Vérifie (signature, Gatekeeper, ticket, pas de `.env`) :

   ```bash
   codesign --verify --deep --strict --verbose=2 release/mac-arm64/Orion.app
   spctl --assess --type execute --verbose release/mac-arm64/Orion.app      # « Notarized Developer ID »
   xcrun stapler validate release/mac-arm64/Orion.app
   ```

4. Envoie-la en **brouillon**, relis-la sur GitHub, puis publie-la :

   ```bash
   node scripts/release-notes.mjs > /tmp/notes.md   # la section de CHANGELOG.md
   cd release && gh release create v0.2.1 --repo thanhtran0302/orion-releases --draft --title "Orion 0.2.1" --notes-file /tmp/notes.md \
     Orion-0.2.1-*.dmg Orion-0.2.1-*.zip *.blockmap latest-mac.yml
   gh release edit v0.2.1 --repo thanhtran0302/orion-releases --draft=false --latest
   ```

   Les apps installées la trouvent au lancement, ou toutes les 6 heures (Réglages, Avancé, « Rechercher » pour ne pas attendre), la téléchargent, puis proposent « Redémarrer ».

   **L'app doit avoir été glissée dans Applications depuis le Finder.** Une app téléchargée lancée autrement (copiée dans le Terminal, ouverte depuis le `.dmg` ou Téléchargements) tourne depuis une copie isolée en lecture seule (App Translocation) : la mise à jour se télécharge, mais rien ne change. L'app le dit dans Réglages, Avancé. Vérifier une installation : `plutil -extract CFBundleShortVersionString raw /Applications/Orion.app/Contents/Info.plist`, et le journal de l'installeur, `~/Library/Caches/io.github.thanhtran0302.orion.ShipIt/ShipIt_stderr.log` (« Installation completed successfully »).

Ne lance pas `pnpm dev` en même temps que l'app installée : les deux écrivent dans les mêmes fichiers (`~/Library/Application Support/Orion`). Et le build écrase `out/` : relance `pnpm dev` après.

## 6. CI GitHub Actions (en place)

`.github/workflows/release.yml` (à la racine du dépôt), déclenché par les tags `v*`, sur `macos-latest` :

1. `pnpm install --frozen-lockfile`, puis `pnpm typecheck`.
2. Vérifie que le tag correspond à la version de `package.json`.
3. Écrit la clé `.p8` dans un fichier temporaire, puis lance `pnpm release`.
4. Vérifie qu'aucun `.env` n'est entré dans l'app.

Secrets du dépôt `OrionSpace` :

| Secret | Usage |
|---|---|
| `CSC_LINK`, `CSC_KEY_PASSWORD` | Certificat de signature (`.p12` en base64) |
| `APPLE_API_KEY_P8` (contenu du `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | Notarisation |
| `RELEASES_TOKEN` | Publication dans `orion-releases` : un jeton à grain fin, limité à ce dépôt, avec « Contents: Read and write ». Le `GITHUB_TOKEN` du workflow ne peut pas écrire dans un autre dépôt. |

N'oublie pas de passer `notarize` à `true` dans `electron-builder.yml` en même temps que tu ajoutes les secrets.

## Ce qui change pour toi

- **Le Trousseau** : l'app signée n'est plus le même programme que l'`Electron.app` de développement. macOS te demandera d'autoriser l'accès au jeton chiffré, ou il faudra le saisir à nouveau dans Réglages, Avancé, Serveur.
- **Les données** restent au même endroit (`~/Library/Application Support/Orion/`), car le nom de l'app ne change pas.
- **Le pare-feu macOS** peut demander une fois s'il accepte les connexions entrantes : c'est le récepteur Google sur `127.0.0.1`, pendant l'autorisation.

## Sans abonnement Apple

Possible pour commencer, mais avec de la friction :
- Gatekeeper bloque l'app au premier lancement. Il faut passer par Réglages Système, Confidentialité et sécurité, « Ouvrir quand même ».
- Avec le build actuel, ce sera sans doute pire : sa signature est invalide (voir l'étape 1), et macOS déclare souvent « endommagée » une app téléchargée dans ce cas, sans « Ouvrir quand même ». Contournement : `xattr -dr com.apple.quarantine /Applications/Orion.app`. Pas encore testé sur un autre Mac.
- Piste à tester : une signature ad hoc propre (`identity: "-"` dans la section `mac`). Elle redonnerait le chemin « Ouvrir quand même », mais il faudra peut-être désactiver le runtime renforcé pour que l'app démarre.
- Les mises à jour automatiques ne marchent pas.
- Les notifications macOS ne s'affichent pas : `show()` échoue avec « Notifications are not allowed for this application » (`UNErrorDomain` 1). Testé le 20 octobre 2026 sur une copie d'Electron 44 avec trois signatures : celle d'origine, invalide ; une signature ad hoc propre ; le certificat « Apple Development ». Les trois échouent, même après enregistrement auprès de LaunchServices et un lancement avec `open`. Seul un build Developer ID n'a pas été essayé. En attendant, Orion prévient par le Dock (rebond et badge), et les Réglages disent que macOS bloque les notifications (`src/main/notify.ts`).
- Une alternative : publier seulement le code, et laisser chacun lancer `pnpm dev`, comme aujourd'hui.

## Décisions prises

- Compte Apple individuel : la signature dit « Thanh Tran (ZZFMM59KZH) ».
- Deux builds (`arm64` et `x64`) plutôt qu'un `universal`, deux fois plus lourd.
- Le code ouvert (les apps et Orion Sync, sous MIT) est publié dans le dépôt public `thanhtran0302/orion`, sans l'historique ; ce dépôt reste privé, et les versions sont dans `orion-releases`.
- Publication depuis le Mac : le certificat et le mot de passe de notarisation restent dans son Trousseau.
