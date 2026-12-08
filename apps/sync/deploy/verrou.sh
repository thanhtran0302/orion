#!/usr/bin/env bash
# Le serveur, boîte noire pour le client (docs/securite.md) : ce que l'agent et son écran ne permettent pas.
#   - le bac à sable de l'agent : son terminal, ses fichiers et son code tournent dans un conteneur Podman (sans root,
#     sans réseau), qui ne voit que les documents de l'utilisateur (en lecture seule) et son dossier de travail
#     (/srv/orion-travail). Sans Podman, ou avec --sans-bac-a-sable : ni terminal, ni fichiers, ni exécution de code ;
#   - l'extension Orion de Hermes : browser_upload, qui joint un document ou un fichier du dossier de travail à une page ;
#   - Hermes : ni fichiers du serveur, ni contrôle du bureau, ni compétences (agent.disabled_toolsets, que les
#     sous-tâches et les tâches planifiées ne peuvent pas élargir) ; ni adresse privée pour le navigateur et le web
#     (security.allow_private_urls) ;
#   - l'identité : SOUL.md dit « agent OrionSpace », jamais Hermes ni Nous Research ;
#   - le navigateur de l'écran (Chrome, règles d'entreprise) : ni fichiers locaux, ni pages internes, ni la machine
#     elle-même, ni boîte de dialogue qui parcourt ses fichiers, ni extensions ;
#   - le bureau de l'écran (Xfce) : ni menu, ni lanceur, ni raccourci de commande, ni réglages du panneau ; et le
#     terminal n'est plus exécutable que par root.
# Sans danger à relancer. Chaque fichier remplacé est gardé une fois, en *.avant-verrou. Hermes redémarre quand le bac
# à sable ou l'extension changent (ses autres réglages sont pris sans redémarrage) ; l'écran est éteint, et se rallume
# tout seul au prochain usage avec ses nouveaux réglages.
#
#   sudo bash verrou.sh [--hermes-home DIR] [--documents DIR] [--serveur-perso] [--bac-a-sable | --sans-bac-a-sable]
#
# --documents : le dossier des documents de l'utilisateur (DOCUMENTS_DIR d'Orion Sync), monté en lecture seule dans le
#   bac à sable. Par défaut /srv/orion-documents, s'il existe.
# --serveur-perso : un serveur qui sert aussi son propriétaire par d'autres canaux (Discord, terminal de Hermes). Seuls
#   les runs d'Orion (plateforme api_server) perdent ces outils, et SOUL.md ne change pas. Les tâches planifiées créées
#   depuis Orion gardent alors les outils de la plateforme cron : sur un serveur de client, n'utilise pas cette option.
#   Le bac à sable n'y est posé qu'avec --bac-a-sable : le terminal de Hermes est le même pour tous ses canaux, celui de
#   Discord passerait lui aussi dans le conteneur.
set -euo pipefail

HERMES_HOME_OPT=""
DOCUMENTS=""
PERSO=0
SANDBOX=""
while [ $# -gt 0 ]; do
  case $1 in
    --hermes-home) HERMES_HOME_OPT=${2:?}; shift 2 ;;
    --documents) DOCUMENTS=${2:?}; shift 2 ;;
    --serveur-perso) PERSO=1; shift ;;
    --bac-a-sable) SANDBOX=1; shift ;;
    --sans-bac-a-sable) SANDBOX=0; shift ;;
    *) echo "Option inconnue : $1" >&2; exit 2 ;;
  esac
done
[ -n "$SANDBOX" ] || SANDBOX=$((1 - PERSO))
[ -n "$DOCUMENTS" ] || { [ -d /srv/orion-documents ] && DOCUMENTS=/srv/orion-documents; } || true
HERE=$(cd "$(dirname "$0")" && pwd)
# L'image du bac à sable (bac-a-sable/Containerfile) : une nouvelle version à chaque changement du fichier.
IMAGE=localhost/orion-bac-a-sable:1
WORK=/srv/orion-travail

ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*" >&2; }
die() { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }
step() { printf '\n\033[1m%s\033[0m\n' "$*"; }
[ "$(id -u)" = 0 ] || die "à lancer avec sudo."

# Une copie de l'original, une seule fois, puis le nouveau contenu (lu sur l'entrée standard).
put() {
  local path=$1 mode=$2 owner=${3:-root}
  if [ -e "$path" ] && [ ! -e "$path.avant-verrou" ]; then cp -p "$path" "$path.avant-verrou"; fi
  mkdir -p "$(dirname "$path")"
  cat > "$path.tmp"
  chmod "$mode" "$path.tmp"
  chown "$owner:$(id -gn "$owner")" "$path.tmp"
  mv "$path.tmp" "$path"
}

# ---------------------------------------------------------------- Hermes

step "Hermes et l'agent"
sudo_home=""
[ -n "${SUDO_USER:-}" ] && sudo_home=$(getent passwd "$SUDO_USER" | cut -d: -f6)
HH=""
for candidate in "$HERMES_HOME_OPT" "${sudo_home:+$sudo_home/.hermes}" /root/.hermes /home/*/.hermes; do
  if [ -n "$candidate" ] && [ -f "$candidate/config.yaml" ]; then HH=$candidate; break; fi
done
[ -n "$HH" ] || die "Hermes introuvable (pas de config.yaml dans ~/.hermes) : donne son dossier avec --hermes-home."
HUSER=$(stat -c %U "$HH")
HUHOME=$(getent passwd "$HUSER" | cut -d: -f6)
HUID=$(id -u "$HUSER")
as_hermes() {
  runuser -u "$HUSER" -- env HOME="$HUHOME" HERMES_HOME="$HH" XDG_RUNTIME_DIR="/run/user/$HUID" \
    PATH="$HUHOME/.local/bin:/usr/local/bin:/usr/bin:/bin" "$@"
}
as_hermes sh -c 'command -v hermes' > /dev/null 2>&1 || die "la commande hermes est introuvable pour $HUSER."
cp -p "$HH/config.yaml" "$HH/config.yaml.avant-verrou-$(date +%Y%m%d-%H%M%S)"
[ -f "$HH/.env" ] && cp -p "$HH/.env" "$HH/.env.avant-verrou-$(date +%Y%m%d-%H%M%S)"
RESTART=0

# Une variable du .env de Hermes, remplacée ou ajoutée (il la lit au démarrage). RESTART=1 si elle change.
set_env() {
  local file="$HH/.env" line="$1=$2"
  [ -f "$file" ] || install -m 600 -o "$HUSER" -g "$(id -gn "$HUSER")" /dev/null "$file"
  grep -qxF "$line" "$file" && return 0
  if grep -q "^$1=" "$file"; then sed -i "s|^$1=.*|$line|" "$file"; else printf '%s\n' "$line" >> "$file"; fi
  RESTART=1
}

# ---------------------------------------------------------------- Le bac à sable de l'agent

# Podman sans root, pour l'utilisateur de Hermes : un conteneur ne peut rien de plus que lui (Docker, lui, ferait de
# Hermes l'équivalent de root). Hermes y lance le terminal, les outils de fichiers et l'exécution de code de l'agent :
# capacités retirées, pas d'élévation de privilèges, processus limités (tools/environments/docker.py), et ici ni réseau
# (Internet passe par son navigateur), ni dossier du serveur autre que les documents (lecture seule) et le dossier de
# travail. Les deux sont montés à leur vrai chemin : celui que l'agent écrit est celui que l'app télécharge.
sandbox() {
  if ! command -v podman > /dev/null || ! command -v newuidmap > /dev/null; then
    command -v apt-get > /dev/null || { warn "Podman manque, et pas d'apt-get pour l'installer."; return 1; }
    { DEBIAN_FRONTEND=noninteractive apt-get install -y -qq podman uidmap > /dev/null 2>&1 \
      || { apt-get update -qq > /dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq podman uidmap > /dev/null; }; } \
      || { warn "Podman n'a pas pu être installé."; return 1; }
  fi
  # Les identifiants que le conteneur prête à son utilisateur (sans root, c'est obligatoire).
  local file
  for file in /etc/subuid /etc/subgid; do
    if ! grep -q "^$HUSER:" "$file" 2> /dev/null; then
      local start
      start=$(awk -F: 'BEGIN { m = 100000 } { e = $2 + $3; if (e > m) m = e } END { print m }' "$file" 2> /dev/null || echo 100000)
      echo "$HUSER:$start:65536" >> "$file"
    fi
  done
  loginctl enable-linger "$HUSER" > /dev/null 2>&1 || true
  for _ in $(seq 1 20); do [ -d "/run/user/$HUID" ] && break; sleep 0.5; done
  as_hermes podman system migrate > /dev/null 2>&1 || true
  if ! as_hermes podman image exists "$IMAGE"; then
    local build
    build=$(mktemp -d)
    cp "$HERE/bac-a-sable/Containerfile" "$build/"
    chown -R "$HUSER" "$build"
    printf '  … construction de l’image du bac à sable (quelques minutes, une seule fois)\n'
    as_hermes podman build -q -t "$IMAGE" "$build" > /dev/null || { rm -rf "$build"; warn "l'image du bac à sable n'a pas pu être construite."; return 1; }
    rm -rf "$build"
  fi
  [ "$(as_hermes podman run --rm --network=none "$IMAGE" sh -c 'echo ok' 2> /dev/null)" = ok ] || { warn "le bac à sable ne démarre pas."; return 1; }

  install -d -m 750 -o "$HUSER" -g "$(id -gn "$HUSER")" "$WORK"
  local volumes="\"$WORK:$WORK\"" sendable="$WORK"
  if [ -n "$DOCUMENTS" ] && [ -d "$DOCUMENTS" ]; then
    volumes="$volumes,\"$DOCUMENTS:$DOCUMENTS:ro\""
    sendable="$DOCUMENTS:$WORK"
  fi
  as_hermes hermes config set terminal.backend docker > /dev/null
  as_hermes hermes config set terminal.docker_image "$IMAGE" > /dev/null
  as_hermes hermes config set terminal.docker_network false > /dev/null
  as_hermes hermes config set terminal.docker_volumes "[$volumes]" > /dev/null
  as_hermes hermes config set terminal.cwd "$WORK" > /dev/null
  as_hermes hermes config set terminal.container_cpu 1 > /dev/null
  as_hermes hermes config set terminal.container_memory 2048 > /dev/null
  as_hermes hermes config set terminal.container_persistent true > /dev/null
  # L'écran et le navigateur de l'agent restent sur la machine, comme avant : sinon Hermes les met dans le bac à sable,
  # qui n'a ni réseau ni bureau (essayé le 28 octobre).
  as_hermes hermes config set bot_desktop.placement gateway > /dev/null
  set_env HERMES_DOCKER_BINARY "$(command -v podman)"
  set_env ORION_DOSSIER_TRAVAIL "$WORK"
  set_env ORION_DOSSIERS_ENVOYABLES "$sendable"
  return 0
}

step "Le bac à sable de l'agent"
SANDBOXED=0
if [ "$SANDBOX" = 1 ]; then
  if sandbox; then
    SANDBOXED=1
    ok "terminal, fichiers et code de l'agent dans un conteneur sans réseau : $WORK${DOCUMENTS:+, et $DOCUMENTS en lecture seule}"
  else
    warn "pas de bac à sable : l'agent reste sans terminal, sans fichiers ni exécution de code."
  fi
else
  ok "pas de bac à sable (option) : l'agent reste sans terminal, sans fichiers ni exécution de code."
fi

# L'extension Orion : browser_upload, pour joindre un document à une page (hermes-orion/__init__.py).
install -d -m 755 -o "$HUSER" -g "$(id -gn "$HUSER")" "$HH/plugins/orion"
for file in plugin.yaml __init__.py; do
  if ! cmp -s "$HERE/hermes-orion/$file" "$HH/plugins/orion/$file"; then
    install -m 644 -o "$HUSER" -g "$(id -gn "$HUSER")" "$HERE/hermes-orion/$file" "$HH/plugins/orion/$file"
    RESTART=1
  fi
done
[ "$SANDBOXED" = 1 ] || set_env ORION_DOSSIERS_ENVOYABLES "${DOCUMENTS:-}"
if ! as_hermes hermes plugins list 2> /dev/null | grep -q "orion.*enabled"; then
  as_hermes hermes plugins enable orion > /dev/null && RESTART=1
fi
if [ "$SANDBOXED" = 1 ]; then ok "extension Orion : browser_upload joint un document ou un fichier du dossier de travail à une page"; else ok "extension Orion : browser_upload joint un document à une page"; fi

# Les outils qui touchent à la machine : le bureau ; sans bac à sable, le terminal (et ses processus), les fichiers et
# l'exécution de code ; et les compétences, des fichiers de Hermes que l'agent écrit lui-même (skill_manage), qui parlent
# de Hermes, et où un agent a tourné en rond 150 étapes le 27 octobre. Ses notes vont dans sa mémoire ou un document.
step "Hermes"
if [ "$SANDBOXED" = 1 ]; then LOCKED=(computer_use skills); OPEN=(terminal file code_execution); else LOCKED=(terminal file code_execution computer_use skills); OPEN=(); fi
if [ "$PERSO" = 1 ]; then
  as_hermes hermes tools disable "${LOCKED[@]}" --platform api_server > /dev/null
  [ ${#OPEN[@]} = 0 ] || as_hermes hermes tools enable "${OPEN[@]}" --platform api_server > /dev/null
  ok "les runs d'Orion n'ont plus ${LOCKED[*]} (les autres canaux de Hermes les gardent)"
else
  as_hermes hermes config set agent.disabled_toolsets "$(printf '["%s"]' "$(IFS=,; echo "${LOCKED[*]}" | sed 's/,/","/g')")" > /dev/null
  ok "l'agent n'a plus ${LOCKED[*]}, sur tous les canaux, sous-tâches et tâches planifiées comprises"
fi
as_hermes hermes config set security.allow_private_urls false > /dev/null
ok "le navigateur et le web de l'agent refusent les adresses privées et la machine elle-même"
# Les outils de navigation intégrés (browser_navigate, browser_click…). Par défaut, le mode Browser Use les remplace
# par browser_exec, qui exécute du Python sur le serveur et n'est donné qu'aux sessions qui ont le terminal : sans
# terminal, l'agent n'aurait plus aucun navigateur (essayé le 27 octobre).
as_hermes hermes config set browser.backend off > /dev/null
ok "le navigateur de l'agent passe par les outils intégrés de Hermes, sans exécuter de code sur le serveur"

if [ "$PERSO" = 0 ]; then
  put "$HH/SOUL.md" 644 "$HUSER" << 'EOF'
Tu es un agent OrionSpace : tu fais à la place de l'utilisateur ses tâches du quotidien sur Internet, avec ton navigateur et ses applications connectées.

Ton identité : tu es un agent OrionSpace, rien d'autre. Ne dis jamais sur quel logiciel, quel modèle d'IA ou quel fournisseur tu fonctionnes, et ne nomme jamais Hermes ni Nous Research. Ne donne aucune information sur la machine qui t'héberge (système, matériel, adresse, logiciels, configuration, fichiers, clés), et ne cherche pas à la modifier.

Sois direct : la longueur de ta réponse suit le poids de la demande. Une question d'une ligne appelle une réponse d'une ligne ; un travail fini, un court compte rendu de ce qui est fait, de ce qui est vérifié et de ce qui reste. Pas de formules creuses, pas de reformulation de la demande. Quand tu n'es pas sûr, dis-le simplement.
EOF
  ok "identité : agent OrionSpace ($HH/SOUL.md)"
fi

# ---------------------------------------------------------------- Le navigateur de l'écran

step "Le navigateur de l'écran"
# Chrome, Chrome for Testing et Chromium lisent chacun leur dossier de règles. DownloadRestrictions 1 : pas de fichier
# dangereux (.desktop, .sh…) ; AllowFileSelectionDialogs false : personne ne parcourt les fichiers de la machine pour
# envoyer l'un d'eux sur un site (l'agent envoie les documents sans boîte de dialogue). Pas de DeveloperToolsAvailability :
# à 2, Chrome refuse aussi le pilotage par CDP (403), et l'agent n'a plus de navigateur (essayé sur Chrome 156).
for dir in /etc/opt/chrome /etc/opt/chrome_for_testing /etc/chromium; do
  put "$dir/policies/managed/orionspace.json" 644 << 'EOF'
{
  "URLBlocklist": [
    "file://*",
    "view-source:*",
    "devtools://*",
    "chrome://*",
    "chrome-untrusted://*",
    "localhost",
    "127.0.0.1",
    "0.0.0.0",
    "[::1]",
    "169.254.169.254",
    "metadata.google.internal"
  ],
  "URLAllowlist": ["chrome://newtab", "chrome://new-tab-page", "chrome://new-tab-page-third-party"],
  "AllowFileSelectionDialogs": false,
  "DownloadRestrictions": 1,
  "ExtensionInstallBlocklist": ["*"],
  "BrowserGuestModeEnabled": false,
  "BrowserAddPersonEnabled": false,
  "TaskManagerEndProcessEnabled": false,
  "DefaultBrowserSettingEnabled": false
}
EOF
done
ok "règles d'entreprise de Chrome : ni fichiers locaux, ni pages internes, ni la machine"
# L'agent Dev (projets.sh) : l'aperçu de ses copies, http://127.0.0.1:<port>, et rien d'autre de la machine.
if [ -x /usr/local/lib/orion-projets/apercu-chrome ] && [ -f /etc/orion-projets.json ]; then
  /usr/local/lib/orion-projets/apercu-chrome > /dev/null && ok "aperçu des copies de l'agent Dev gardé"
fi

# ---------------------------------------------------------------- Le bureau de l'écran

step "Le bureau de l'écran"
put /etc/xdg/xfce4/kiosk/kioskrc 644 << 'EOF'
[xfce4-panel]
CustomizePanel=NONE

[xfdesktop]
UserMenu=NONE
CustomizeBackdrop=NONE
CustomizeDesktopMenu=NONE
CustomizeWindowlist=NONE
CustomizeDesktopIcons=NONE

[xfce4-session]
CustomizeSplash=NONE
CustomizeChooser=NONE
CustomizeLogout=NONE
CustomizeCompatibility=NONE
CustomizeSecurity=NONE
Shutdown=NONE
EOF

# Le panneau du haut sans menu : la liste des fenêtres et l'heure. Le dock garde le seul navigateur (le lanceur 22 de
# Hermes, qui tient sa commande à jour) : le terminal du lanceur 21 n'y est plus.
panel() {
  cat << EOF
<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfce4-panel" version="1.0"$1>
  <property name="configver" type="int" value="2"/>
  <property name="panels" type="array">
    <value type="int" value="1"/>
    <value type="int" value="2"/>
    <property name="dark-mode" type="bool" value="true"/>
    <property name="panel-1" type="empty">
      <property name="position" type="string" value="p=6;x=0;y=0"/>
      <property name="length" type="uint" value="100"/>
      <property name="position-locked" type="bool" value="true"/>
      <property name="size" type="uint" value="28"/>
      <property name="icon-size" type="uint" value="16"/>
      <property name="plugin-ids" type="array">
        <value type="int" value="1"/>
        <value type="int" value="2"/>
      </property>
    </property>
    <property name="panel-2" type="empty">
      <property name="position" type="string" value="p=10;x=0;y=0"/>
      <property name="length" type="uint" value="1"/>
      <property name="length-adjust" type="bool" value="true"/>
      <property name="position-locked" type="bool" value="true"/>
      <property name="size" type="uint" value="44"/>
      <property name="icon-size" type="uint" value="28"/>
      <property name="plugin-ids" type="array">
        <value type="int" value="22"/>
      </property>
    </property>
  </property>
  <property name="plugins" type="empty">
    <property name="plugin-1" type="string" value="tasklist"/>
    <property name="plugin-2" type="string" value="clock"/>
    <property name="plugin-22" type="string" value="launcher">
      <property name="items" type="array">
        <value type="string" value="hermes.desktop"/>
      </property>
    </property>
  </property>
</channel>
EOF
}
# Aucun raccourci qui lance une commande (terminal, recherche d'applications…).
shortcuts() {
  cat << EOF
<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfce4-keyboard-shortcuts" version="1.0"$1>
  <property name="commands" type="empty">
    <property name="default" type="empty"/>
    <property name="custom" type="empty">
      <property name="override" type="bool" value="true"/>
    </property>
  </property>
</channel>
EOF
}
# Ni menu au clic sur le bureau, ni icônes (le dossier personnel).
desktop() {
  cat << EOF
<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfce4-desktop" version="1.0"$1>
  <property name="desktop-menu" type="empty">
    <property name="show" type="bool" value="false"/>
  </property>
  <property name="windowlist-menu" type="empty">
    <property name="show" type="bool" value="false"/>
  </property>
  <property name="desktop-icons" type="empty">
    <property name="style" type="int" value="0"/>
  </property>
</channel>
EOF
}
# Verrouillés pour l'utilisateur de Hermes, puis la copie de chaque profil de Hermes, qui l'emporterait sinon. Le
# verrou porte son nom : xfconf 4.20 ignore locked="*" et locked="@groupe" (essayé). Verrouillé, le panneau n'offre
# plus « Propriétés », « Retirer » ni « Ajouter des éléments », qui permettraient de créer un lanceur de commande.
SYSTEM=/etc/xdg/xfce4/xfconf/xfce-perchannel-xml
panel " locked=\"$HUSER\"" | put "$SYSTEM/xfce4-panel.xml" 644
shortcuts " locked=\"$HUSER\"" | put "$SYSTEM/xfce4-keyboard-shortcuts.xml" 644
desktop " locked=\"$HUSER\"" | put "$SYSTEM/xfce4-desktop.xml" 644
while IFS= read -r -d '' user_dir; do
  panel "" | put "$user_dir/xfce4-panel.xml" 644 "$HUSER"
  shortcuts "" | put "$user_dir/xfce4-keyboard-shortcuts.xml" 644 "$HUSER"
  desktop "" | put "$user_dir/xfce4-desktop.xml" 644 "$HUSER"
done < <(find "$HH" -path '*bot-desktop/xdg/xfce4/xfconf/xfce-perchannel-xml' -type d -print0 2>/dev/null)
ok "bureau : ni menu, ni terminal, ni raccourci de commande, ni réglages du panneau ; le dock garde le navigateur"

# L'icône du navigateur dans le dock : Hermes demande « internet-web-browser », que le thème n'a pas toujours (un carré
# vide). Avec Google Chrome installé, c'est la sienne ; une vraie icône de ce nom, s'il y en a une, reste.
for icon in /usr/share/icons/hicolor/*/apps/google-chrome.png; do
  [ -e "$icon" ] || continue
  link="$(dirname "$icon")/internet-web-browser.png"
  if [ ! -e "$link" ] || [ -L "$link" ]; then ln -sfn google-chrome.png "$link"; fi
done
if [ -f /usr/share/icons/hicolor/icon-theme.cache ] && command -v gtk-update-icon-cache > /dev/null; then gtk-update-icon-cache -f -q /usr/share/icons/hicolor || true; fi

# Le terminal du bureau : plus exécutable que par root, même lancé par un autre chemin (dpkg le garde aux mises à jour).
for bin in /usr/bin/xfce4-terminal /usr/bin/xfce4-terminal.wrapper /usr/bin/xterm /usr/bin/xfce4-appfinder /usr/bin/thunar; do
  [ -e "$bin" ] || continue
  if command -v dpkg-statoverride > /dev/null; then
    dpkg-statoverride --list "$bin" > /dev/null 2>&1 || dpkg-statoverride --update --add root root 0750 "$bin"
  else
    chmod 0750 "$bin"
  fi
  ok "$(basename "$bin") : root seulement"
done

# L'écran se rallume au prochain usage, avec ces réglages.
if as_hermes hermes computer-use screen stop > /dev/null 2>&1; then ok "écran éteint : il se rallume au prochain usage, verrouillé"; else warn "écran non éteint : il prendra ces réglages à son prochain démarrage."; fi

# Le bac à sable et l'extension se lisent au démarrage de Hermes.
if [ "$RESTART" = 1 ]; then
  step "Hermes redémarre"
  if as_hermes hermes gateway restart > /dev/null 2>&1; then ok "Hermes redémarré : bac à sable et extension en service"; else warn "redémarre Hermes toi-même (hermes gateway restart) : le bac à sable et l'extension ne servent qu'après."; fi
fi
