#!/usr/bin/env bash
# L'agent Dev : un agent d'Orion qui code sur les projets de l'utilisateur, comme Claude Code, sans rien ouvrir de plus
# aux autres agents (docs/securite.md, apps/sync/README.md « Les projets »). Pour le serveur de son propriétaire
# seulement : jamais chez un client.
#
#   - un compte Unix à part (dev par défaut) : sans sudo, hors des groupes docker, lxd et adm, sans accès aux dossiers
#     des autres comptes ni à ceux des sites en ligne (ACL), avec ses limites (mémoire, processeur, processus) et son
#     réseau (Internet oui ; la machine elle-même et les réseaux privés non, sauf ses ports 4100 à 4199) ;
#   - ses copies des projets, chacune clonée avec une clé de déploiement GitHub à elle (un dépôt par clé) ;
#   - un profil Hermes (dev par défaut) dont le terminal et les fichiers passent par SSH dans ce compte : les autres
#     agents restent dans leur bac à sable (verrou.sh) ;
#   - le script orion-projets, seul chemin d'Orion Sync vers les projets : des clés SSH qui ne savent lancer que lui,
#     sous le compte des sites en ligne (état, démarrer, arrêter, journal, mettre en ligne) et sous le compte dev (état
#     git, changements, annuler, committer, pousser) ;
#   - l'aperçu des copies dans le navigateur de l'écran (http://127.0.0.1:<port>, et rien d'autre de la machine).
#
#   sudo bash projets.sh [--config /etc/orion-projets.json] [--hermes-home DIR] [--cles-github]
#
# La liste des projets (--config) s'écrit à la main, d'après projets/orion-projets.exemple.json. --cles-github ajoute
# les clés de déploiement aux dépôts avec le `gh` déjà connecté du compte des sites en ligne. Sans danger à relancer :
# ce qui existe est gardé, chaque fichier remplacé l'est une fois en *.avant-projets. Hermes et Orion Sync ne sont pas
# redémarrés : la fin dit quoi faire.
set -euo pipefail

CONFIG=/etc/orion-projets.json
HERMES_HOME_OPT=""
GITHUB=0
while [ $# -gt 0 ]; do
  case $1 in
    --config) CONFIG=${2:?}; shift 2 ;;
    --hermes-home) HERMES_HOME_OPT=${2:?}; shift 2 ;;
    --cles-github) GITHUB=1; shift ;;
    *) echo "Option inconnue : $1" >&2; exit 2 ;;
  esac
done
HERE=$(cd "$(dirname "$0")" && pwd)
LIB=/usr/local/lib/orion-projets
SYNC_DIR=/etc/orion-sync
SYNC_ENV=/etc/orion-sync.env
PORTS=4100:4199
GITHUB_ED25519="SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU"

ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*" >&2; }
die() { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }
step() { printf '\n\033[1m%s\033[0m\n' "$*"; }
[ "$(id -u)" = 0 ] || die "à lancer avec sudo."

backup() { [ -e "$1" ] && [ ! -e "$1.avant-projets" ] && cp -p "$1" "$1.avant-projets"; return 0; }

# ---------------------------------------------------------------- La liste des projets

step "La liste des projets"
[ -f "$CONFIG" ] || die "pas de liste des projets ($CONFIG) : écris-la d'après $HERE/projets/orion-projets.exemple.json."
chown root:root "$CONFIG"
chmod 644 "$CONFIG"
eval "$(python3 -I - "$CONFIG" << 'PY'
import json, re, shlex, sys
WORD = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
REPO = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
PATH = re.compile(r"^/[A-Za-z0-9_./-]+$")
def bad(msg):
    print(f"die {shlex.quote(msg)}"); sys.exit(0)
data = json.load(open(sys.argv[1], encoding="utf-8"))
for key in ("profile", "devUser", "prodUser"):
    if not WORD.match(str(data.get(key, ""))): bad(f"« {key} » manque ou n'est pas un nom simple.")
print(f"PROFILE={shlex.quote(data['profile'])} DEV_USER={shlex.quote(data['devUser'])} PROD_USER={shlex.quote(data['prodUser'])}")
ids, repos, devs, prods = [], [], [], []
seen_ports = set()
for p in data.get("projects", []):
    pid = str(p.get("id", ""))
    if not WORD.match(pid): bad(f"identifiant de projet invalide : {pid!r}")
    dev = p.get("dev") or {}
    repo = str(p.get("repo", ""))
    if repo and not REPO.match(repo): bad(f"{pid} : dépôt invalide ({repo!r}, attendu « compte/dépôt »)")
    if not PATH.match(str(dev.get("dir", ""))): bad(f"{pid} : dossier de la copie invalide")
    port = dev.get("port")
    if port is not None:
        if not isinstance(port, int) or not 4100 <= port <= 4199 or port in seen_ports: bad(f"{pid} : port {port!r} (4100 à 4199, un par projet)")
        seen_ports.add(port)
    prod = p.get("prod") or {}
    if prod and not PATH.match(str(prod.get("dir", ""))): bad(f"{pid} : dossier en ligne invalide")
    for name in prod.get("processes", []) or []:
        if not WORD.match(str(name)): bad(f"{pid} : processus invalide {name!r}")
    ids.append(pid); repos.append(repo); devs.append(dev["dir"]); prods.append(str(prod.get("dir", "")))
for name, values in (("P_ID", ids), ("P_REPO", repos), ("P_DEV", devs), ("P_PROD", prods)):
    print(f"{name}=({' '.join(shlex.quote(v) for v in values)})")
PY
)"
ok "${#P_ID[@]} projet(s) : ${P_ID[*]:-aucun} ; compte $DEV_USER, profil $PROFILE, sites en ligne sous $PROD_USER"
id -u "$PROD_USER" > /dev/null 2>&1 || die "le compte des sites en ligne ($PROD_USER) n'existe pas."
SSH_PORT=$(sshd -T 2> /dev/null | awk '/^port / && !p {p = $2} END {print p}' || true)
SSH_PORT=${SSH_PORT:-22}
command -v pm2 > /dev/null || warn "PM2 est introuvable : l'état des sites ne marchera pas."

# ---------------------------------------------------------------- Hermes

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
HPY="$HH/hermes-agent/venv/bin/python"
[ -x "$HPY" ] || HPY=python3

# ---------------------------------------------------------------- Le compte dev

step "Le compte $DEV_USER"
if ! id -u "$DEV_USER" > /dev/null 2>&1; then
  useradd -m -s /bin/bash -c "Orion Dev" "$DEV_USER"
  ok "compte créé"
fi
passwd -l "$DEV_USER" > /dev/null 2>&1 || true
for group in sudo admin wheel docker lxd adm systemd-journal; do
  if [[ " $(id -nG "$DEV_USER") " == *" $group "* ]]; then gpasswd -d "$DEV_USER" "$group" > /dev/null; warn "retiré du groupe $group"; fi
done
DEV_HOME=$(getent passwd "$DEV_USER" | cut -d: -f6)
DEV_UID=$(id -u "$DEV_USER")
DEV_GROUP=$(id -gn "$DEV_USER")
chmod 750 "$DEV_HOME"
install -d -o "$DEV_USER" -g "$DEV_GROUP" -m 750 "$DEV_HOME/projets"
as_dev() { runuser -u "$DEV_USER" -- env HOME="$DEV_HOME" USER="$DEV_USER" PATH=/usr/local/bin:/usr/bin:/bin "$@"; }
ok "$DEV_USER (uid $DEV_UID) : pas de mot de passe, pas de sudo, copies dans $DEV_HOME/projets"

# ---------------------------------------------------------------- Ce que dev ne voit pas

step "Ce que $DEV_USER ne voit pas"
command -v setfacl > /dev/null || { DEBIAN_FRONTEND=noninteractive apt-get install -y -q acl > /dev/null && ok "acl installé"; }
hidden=()
for home in /home/*; do [ -d "$home" ] && [ "$home" != "$DEV_HOME" ] && hidden+=("$home"); done
for dir in "${P_PROD[@]}" /srv/orion-documents /srv/orion-travail /opt/orion-sync "$SYNC_DIR" "$HH"; do
  [ -n "$dir" ] && [ -e "$dir" ] && hidden+=("$dir")
done
for path in "${hidden[@]}"; do setfacl -m "u:$DEV_USER:---" "$path"; done
ok "fermés à $DEV_USER : ${hidden[*]}"

# ---------------------------------------------------------------- Les limites

step "Les limites de $DEV_USER"
SLICE="user-$DEV_UID.slice"
install -d "/etc/systemd/system/$SLICE.d"
cat > "/etc/systemd/system/$SLICE.d/50-orion-dev.conf" << 'EOF'
# projets.sh : l'agent Dev ne doit jamais faire tomber la machine (builds, copies qui tournent, sous-agents).
[Slice]
MemoryHigh=3G
MemoryMax=4G
MemorySwapMax=512M
CPUQuota=300%
TasksMax=4096
EOF
systemctl daemon-reload
if systemctl is-active --quiet "$SLICE"; then
  systemctl set-property --runtime "$SLICE" MemoryHigh=3G MemoryMax=4G MemorySwapMax=512M CPUQuota=300% TasksMax=4096
fi
ok "4 Go de mémoire, 3 processeurs, 4 096 processus au plus"

# ---------------------------------------------------------------- Le réseau

step "Le réseau de $DEV_USER"
install -d -m 755 "$LIB"
install -m 755 "$HERE/projets/orion-dev-reseau" "$LIB/orion-dev-reseau"
cat > /etc/systemd/system/orion-dev-reseau.service << EOF
[Unit]
Description=Orion : le réseau du compte $DEV_USER (projets.sh)
After=network-pre.target ufw.service docker.service
Wants=network-pre.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$LIB/orion-dev-reseau $DEV_USER $PORTS

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --quiet orion-dev-reseau.service
systemctl restart orion-dev-reseau.service
if as_dev curl -s -m 3 -o /dev/null http://169.254.169.254/; then die "$DEV_USER joint encore l'adresse des métadonnées."; fi
if as_dev curl -s -m 3 -o /dev/null "http://127.0.0.1:$SSH_PORT/"; then die "$DEV_USER joint encore la machine elle-même."; fi
as_dev curl -s -m 10 -o /dev/null https://github.com || warn "$DEV_USER ne joint pas GitHub : à vérifier."
ok "Internet oui ; ni la machine (sauf ses ports $PORTS et le DNS), ni les métadonnées, ni les réseaux privés"

# ---------------------------------------------------------------- Le script des projets

step "Le script des projets"
install -m 755 "$HERE/projets/orion-projets" "$LIB/orion-projets"
install -m 755 "$HERE/projets/apercu-chrome" "$LIB/apercu-chrome"
ok "$LIB/orion-projets"

# Une clé dans authorized_keys, repérée par son commentaire (remplacée si elle existe).
authorize() {
  local user=$1 options=$2 pub=$3 tag=$4 home file group
  home=$(getent passwd "$user" | cut -d: -f6)
  group=$(id -gn "$user")
  file="$home/.ssh/authorized_keys"
  install -d -m 700 -o "$user" -g "$group" "$home/.ssh"
  [ -f "$file" ] || install -m 600 -o "$user" -g "$group" /dev/null "$file"
  backup "$file"
  { grep -v " $tag\$" "$file" || true; printf '%s %s %s\n' "$options" "$(cut -d' ' -f1,2 "$pub")" "$tag"; } > "$file.tmp"
  chown "$user:$group" "$file.tmp"
  chmod 600 "$file.tmp"
  mv "$file.tmp" "$file"
}

step "Les clés d'Orion Sync"
SYNC_USER=$(systemctl show -p User --value orion-sync 2> /dev/null || true)
SYNC_USER=${SYNC_USER:-orion-sync}
id -u "$SYNC_USER" > /dev/null 2>&1 || die "le compte d'Orion Sync ($SYNC_USER) n'existe pas."
install -d -m 750 -o root -g "$(id -gn "$SYNC_USER")" "$SYNC_DIR"
for who in prod dev; do
  key="$SYNC_DIR/projets-$who"
  [ -f "$key" ] || ssh-keygen -q -t ed25519 -N "" -C "orion-sync-projets-$who" -f "$key"
  chown "$SYNC_USER:$(id -gn "$SYNC_USER")" "$key" "$key.pub"
  chmod 600 "$key"
  chmod 644 "$key.pub"
done
ssh-keyscan -p "$SSH_PORT" -t ed25519 127.0.0.1 2> /dev/null > "$SYNC_DIR/projets_known_hosts.tmp"
[ -s "$SYNC_DIR/projets_known_hosts.tmp" ] || die "ssh-keyscan n'a rien rendu sur le port $SSH_PORT."
chmod 644 "$SYNC_DIR/projets_known_hosts.tmp"
mv "$SYNC_DIR/projets_known_hosts.tmp" "$SYNC_DIR/projets_known_hosts"
authorize "$PROD_USER" "from=\"127.0.0.1,::1\",command=\"$LIB/orion-projets prod\",restrict" "$SYNC_DIR/projets-prod.pub" orion-sync-projets-prod
authorize "$DEV_USER" "from=\"127.0.0.1,::1\",command=\"$LIB/orion-projets dev\",restrict" "$SYNC_DIR/projets-dev.pub" orion-sync-projets-dev
check=$(runuser -u "$SYNC_USER" -- ssh -i "$SYNC_DIR/projets-prod" -p "$SSH_PORT" -o UserKnownHostsFile="$SYNC_DIR/projets_known_hosts" \
  -o StrictHostKeyChecking=yes -o BatchMode=yes "$PROD_USER@127.0.0.1" etat 2> /dev/null || true)
case $check in '{"ok": true'*) ok "Orion Sync lit l'état des sites en ligne" ;; *) warn "Orion Sync ne lit pas l'état des sites : $check" ;; esac

# ---------------------------------------------------------------- Git et GitHub

step "Git et GitHub pour $DEV_USER"
git_name=$(runuser -u "$PROD_USER" -- git config --global user.name 2> /dev/null || true)
git_email=$(runuser -u "$PROD_USER" -- git config --global user.email 2> /dev/null || true)
as_dev git config --global user.name "${git_name:-Orion Dev}"
[ -n "$git_email" ] && as_dev git config --global user.email "$git_email"
as_dev git config --global init.defaultBranch main
as_dev git config --global push.autoSetupRemote true
as_dev git config --global pull.ff only
install -d -m 700 -o "$DEV_USER" -g "$DEV_GROUP" "$DEV_HOME/.ssh"
known="$DEV_HOME/.ssh/known_hosts"
if ! grep -q "^github.com ssh-ed25519 " "$known" 2> /dev/null; then
  line=$(ssh-keyscan -t ed25519 github.com 2> /dev/null | grep "^github.com ssh-ed25519 " || true)
  [ -n "$line" ] && [ "$(printf '%s\n' "$line" | ssh-keygen -lf - | awk '{print $2}')" = "$GITHUB_ED25519" ] \
    || die "la clé de github.com ne correspond pas à celle que publie GitHub."
  printf '%s\n' "$line" >> "$known"
fi
chown "$DEV_USER:$DEV_GROUP" "$known"
chmod 644 "$known"
sshconf="$DEV_HOME/.ssh/config"
[ -f "$sshconf" ] || install -m 600 -o "$DEV_USER" -g "$DEV_GROUP" /dev/null "$sshconf"
gh_user=$PROD_USER
for i in "${!P_ID[@]}"; do
  id=${P_ID[$i]} repo=${P_REPO[$i]} dir=${P_DEV[$i]}
  [ -n "$repo" ] || { warn "$id : pas de dépôt, pas de copie"; continue; }
  key="$DEV_HOME/.ssh/github-$id"
  [ -f "$key" ] || as_dev ssh-keygen -q -t ed25519 -N "" -C "orion-dev-$id" -f "$key"
  if ! grep -q "^Host github-$id\$" "$sshconf"; then
    printf '\nHost github-%s\n  HostName github.com\n  User git\n  IdentityFile %s\n  IdentitiesOnly yes\n' "$id" "$key" >> "$sshconf"
  fi
  if [ "$GITHUB" = 1 ]; then
    pub=$(cut -d' ' -f1,2 "$key.pub")
    if runuser -u "$gh_user" -- gh api "repos/$repo/keys" --jq '.[].key' 2> /dev/null | grep -xF "$pub" > /dev/null; then
      ok "$id : clé de déploiement déjà sur $repo"
    elif runuser -u "$gh_user" -- gh api -X POST "repos/$repo/keys" -f title="Orion Dev ($(hostname))" -f key="$pub" -F read_only=false > /dev/null; then
      ok "$id : clé de déploiement ajoutée à $repo (lecture et écriture)"
    else
      warn "$id : la clé n'a pas pu être ajoutée à $repo"
    fi
  fi
  if [ -d "$dir/.git" ]; then
    ok "$id : copie déjà là ($dir)"
  elif as_dev git clone -q "git@github-$id:$repo.git" "$dir" 2> /dev/null; then
    ok "$id : copie clonée dans $dir"
  else
    warn "$id : clonage impossible (la clé $key.pub est-elle sur $repo ? relance avec --cles-github)"
  fi
done

# ---------------------------------------------------------------- Le profil Hermes

step "Le profil Hermes « $PROFILE »"
PDIR="$HH/profiles/$PROFILE"
if [ ! -d "$PDIR" ]; then
  as_hermes hermes profile create "$PROFILE" --no-alias \
    --description "Agent de code : travaille sur les projets de l'utilisateur dans ses copies, teste, build et montre ses changements." \
    < /dev/null > /dev/null
  ok "profil créé"
fi
[ -f "$PDIR/config.yaml" ] || die "le profil $PROFILE n'a pas de config.yaml ($PDIR)."
backup "$PDIR/config.yaml"
backup "$PDIR/.env"
penv="$PDIR/.env"
[ -f "$penv" ] || install -m 600 -o "$HUSER" -g "$(id -gn "$HUSER")" /dev/null "$penv"
set_penv() {
  local line="$1=$2"
  grep -qxF "$line" "$penv" && return 0
  if grep -q "^$1=" "$penv"; then sed -i "s|^$1=.*|$line|" "$penv"; else printf '%s\n' "$line" >> "$penv"; fi
}
# Les clés du modèle de l'agent par défaut, et rien d'autre de son .env.
for var in GLM_API_KEY ZAI_API_KEY Z_AI_API_KEY OPENROUTER_API_KEY ANTHROPIC_API_KEY OPENAI_API_KEY NOUS_API_KEY; do
  value=$(grep -m1 "^$var=" "$HH/.env" 2> /dev/null | cut -d= -f2- || true)
  [ -n "$value" ] && set_penv "$var" "$value"
done
set_penv API_SERVER_ENABLED true
grep -q "^API_SERVER_KEY=." "$penv" || set_penv API_SERVER_KEY "$(openssl rand -hex 32)"
chown "$HUSER:$(id -gn "$HUSER")" "$penv"
chmod 600 "$penv"

install -d -m 700 -o "$HUSER" -g "$(id -gn "$HUSER")" "$PDIR/ssh"
[ -f "$PDIR/ssh/id_ed25519" ] || as_hermes ssh-keygen -q -t ed25519 -N "" -C "hermes-profil-$PROFILE" -f "$PDIR/ssh/id_ed25519"
authorize "$DEV_USER" 'from="127.0.0.1,::1",no-agent-forwarding,no-port-forwarding,no-X11-forwarding' "$PDIR/ssh/id_ed25519.pub" "hermes-profil-$PROFILE"
hknown="$HUHOME/.ssh/known_hosts"
grep -q "^\[127.0.0.1\]:$SSH_PORT ssh-ed25519 " "$hknown" 2> /dev/null || { cat "$SYNC_DIR/projets_known_hosts" >> "$hknown"; chown "$HUSER:$(id -gn "$HUSER")" "$hknown"; }

P() { as_hermes hermes -p "$PROFILE" config set "$@" > /dev/null; }
eval "$("$HPY" -I - "$HH/config.yaml" << 'PY'
import shlex, sys, yaml
c = yaml.safe_load(open(sys.argv[1])) or {}
m = c.get("model") or {}
for key in ("default", "provider", "base_url"):
    print(f"MODEL_{key.upper()}={shlex.quote(str(m.get(key) or ''))}")
PY
)"
[ -n "$MODEL_DEFAULT" ] && P model.default "$MODEL_DEFAULT"
[ -n "$MODEL_PROVIDER" ] && P model.provider "$MODEL_PROVIDER"
[ -n "$MODEL_BASE_URL" ] && P model.base_url "$MODEL_BASE_URL"
P terminal.backend ssh
P terminal.ssh_host 127.0.0.1
P terminal.ssh_port "$SSH_PORT"
P terminal.ssh_user "$DEV_USER"
P terminal.ssh_key "$PDIR/ssh/id_ed25519"
P terminal.cwd "$DEV_HOME/projets"
P terminal.timeout 900
P security.allow_private_urls true
P browser.backend off
P bot_desktop.placement gateway
P platform_toolsets.api_server '["terminal","file","todo","clarify","memory","session_search","web","vision","delegation","browser"]'
P agent.disabled_toolsets '["computer_use","code_execution"]'
# Le serveur MCP des projets, avec la clé d'orion-mac (la même pour tous les serveurs MCP d'Orion Sync).
"$HPY" -I - "$HH/config.yaml" "$PDIR/config.yaml" << 'PY'
import sys, yaml
main = yaml.safe_load(open(sys.argv[1])) or {}
path = sys.argv[2]
profile = yaml.safe_load(open(path)) or {}
source = (main.get("mcp_servers") or {}).get("orion-mac") or {}
auth = (source.get("headers") or {}).get("Authorization")
if not auth:
    sys.exit("pas de serveur orion-mac dans la configuration de Hermes : la clé MCP d'Orion Sync est introuvable.")
servers = profile.setdefault("mcp_servers", {}) or {}
servers["orion-projets"] = {"url": "http://127.0.0.1:8650/mcp/projets", "headers": {"Authorization": auth}, "timeout": 960}
profile["mcp_servers"] = servers
with open(path + ".tmp", "w") as f:
    yaml.safe_dump(profile, f, allow_unicode=True, sort_keys=False)
PY
mv "$PDIR/config.yaml.tmp" "$PDIR/config.yaml"
chown "$HUSER:$(id -gn "$HUSER")" "$PDIR/config.yaml"
chmod 600 "$PDIR/config.yaml"
cat > "$PDIR/SOUL.md" << 'EOF'
Tu es Dev, l'agent de code d'OrionSpace (Orion). Tu travailles sur les projets de l'utilisateur comme un développeur
soigneux : tu lis avant d'écrire, tu fais de petits changements, tu lances les tests et le build, et tu dis simplement
ce que tu as fait et pourquoi. Tu ne touches aux sites en ligne qu'avec son accord. Tu tutoies l'utilisateur et tu
réponds en français, sauf s'il écrit dans une autre langue.
EOF
chown "$HUSER:$(id -gn "$HUSER")" "$PDIR/SOUL.md"
ok "terminal et fichiers en SSH dans $DEV_USER@127.0.0.1:$SSH_PORT ($DEV_HOME/projets), modèle ${MODEL_DEFAULT:-par défaut}, outils orion-projets"

# ---------------------------------------------------------------- L'aperçu

step "L'aperçu des copies"
"$LIB/apercu-chrome" | sed 's/^/  /'
ok "le navigateur de l'écran ouvre http://127.0.0.1:<port> des copies (rien d'autre de la machine)"

# ---------------------------------------------------------------- Orion Sync

step "Orion Sync"
if [ -f "$SYNC_ENV" ]; then
  backup "$SYNC_ENV"
  set_sync() {
    local line="$1=$2"
    grep -qxF "$line" "$SYNC_ENV" && return 0
    if grep -q "^$1=" "$SYNC_ENV"; then sed -i "s|^$1=.*|$line|" "$SYNC_ENV"; else printf '%s\n' "$line" >> "$SYNC_ENV"; fi
  }
  set_sync PROJECTS_CONFIG "$CONFIG"
  set_sync PROJECTS_SSH_KEY_PROD "$SYNC_DIR/projets-prod"
  set_sync PROJECTS_SSH_KEY_DEV "$SYNC_DIR/projets-dev"
  set_sync PROJECTS_SSH_PORT "$SSH_PORT"
  set_sync PROJECTS_KNOWN_HOSTS "$SYNC_DIR/projets_known_hosts"
  ok "$SYNC_ENV : PROJECTS_*"
else
  warn "pas de $SYNC_ENV : ajoute PROJECTS_CONFIG, PROJECTS_SSH_KEY_PROD, PROJECTS_SSH_KEY_DEV, PROJECTS_SSH_PORT=$SSH_PORT, PROJECTS_KNOWN_HOSTS à l'environnement d'Orion Sync."
fi

step "Ensuite"
cat << EOF
  1. Recharger Hermes pour qu'il serve le profil : systemctl --user reload hermes-gateway (sous $HUSER).
  2. Redémarrer Orion Sync (0.45.0 ou plus) : sudo systemctl restart orion-sync.
  3. Donner à Orion Sync la clé du profil (API_SERVER_KEY de $penv) : dans l'app, ou PUT /orion/v1/profiles/$PROFILE.
  4. Dans l'app, page Projets : « Crée ton agent Dev ».
  5. Pour que Dev confie le travail à Claude Code : sudo -iu $DEV_USER, puis claude (connexion à ton compte).
EOF
