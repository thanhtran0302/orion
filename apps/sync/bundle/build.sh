#!/bin/sh
# Construit le paquet d'installation chez un client (voir README.md, « Installer chez un client ») :
#   dist/orion-sync-<version>.tar.gz   le service, son Dockerfile, compose.yaml, Caddy, nginx, la sauvegarde
#   dist/install-sync.sh               l'installateur, avec la version et l'empreinte de l'archive
# À publier dans orion-releases, sous l'étiquette sync-v<version> (jamais « Latest » : c'est celle de l'app Mac).
set -eu
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
name="orion-sync-$version"
rm -rf dist && mkdir -p "dist/$name/deploy" "dist/$name/bundle"
cp -R Dockerfile .dockerignore package.json src scripts "dist/$name/"
cp deploy/orion-backup.sh deploy/orion-backup.service deploy/orion-backup.timer deploy/verrou.sh "dist/$name/deploy/"
cp -R deploy/bac-a-sable deploy/hermes-orion "dist/$name/deploy/"
cp bundle/compose.yaml bundle/Caddyfile bundle/nginx-orion-sync.conf "dist/$name/bundle/"
# Sans les attributs du Mac (fichiers ._*, provenance), avec un propriétaire neutre.
if [ "$(uname)" = Darwin ]; then
  xattr -cr "dist/$name"
  COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs --uid 0 --gid 0 -czf "dist/$name.tar.gz" -C dist "$name"
else
  tar --owner 0 --group 0 -czf "dist/$name.tar.gz" -C dist "$name"
fi
rm -rf "dist/$name"
sha=$(shasum -a 256 "dist/$name.tar.gz" 2>/dev/null | cut -d' ' -f1 || sha256sum "dist/$name.tar.gz" | cut -d' ' -f1)
sed -e "s/__VERSION__/$version/" -e "s/__SHA256__/$sha/" bundle/install.sh > dist/install-sync.sh
chmod 755 dist/install-sync.sh
echo "dist/$name.tar.gz ($sha)"
echo "dist/install-sync.sh"
