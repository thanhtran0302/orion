#!/bin/sh
# Sauvegarde de la base d'Orion Sync, lancée chaque nuit par orion-backup.timer (voir ../README.md, « Sauvegarder »).
# Installée en /usr/local/sbin/orion-backup. Les sauvegardes restent 14 jours dans /var/backups/orion-sync, lisibles par root seul.
# Postgres dans Docker : PG_CONTAINER donne le nom du conteneur (orion-backup.service). Sinon, le Postgres installé avec apt.
# La date et la taille de la dernière sauvegarde vont dans STATUS_FILE, lisible par tous : Orion Sync l'envoie à l'espace
# client (src/report.ts). Rien d'autre n'en sort.
# Les documents (DOCUMENTS_DIR) : une copie par nuit dans documents-<date>/, en liens physiques vers la veille pour ce
# qui n'a pas changé (rsync --link-dest) : 14 copies ne prennent guère plus de place qu'une.
set -eu

DIR="${BACKUP_DIR:-/var/backups/orion-sync}"
KEEP_DAYS="${KEEP_DAYS:-14}"
STATUS_FILE="${STATUS_FILE:-/var/lib/orion-backup/last.json}"
umask 077
mkdir -p "$DIR"

file="$DIR/orion-$(date +%F-%H%M).dump"
# Une sauvegarde interrompue ne laisse qu'un .part, jamais un .dump incomplet.
trap 'rm -f "$file.part"; [ -z "${copy:-}" ] || rm -rf "$copy.part"' EXIT

if [ -n "${PG_CONTAINER:-}" ]; then
  docker exec "$PG_CONTAINER" pg_dump -U orion -d orion --format=custom > "$file.part"
else
  runuser -u postgres -- pg_dump -d orion --format=custom > "$file.part"
fi
mv "$file.part" "$file"

find "$DIR" -name 'orion-*.dump' -mtime +"$KEEP_DAYS" -delete
echo "Sauvegarde : $file ($(du -h "$file" | cut -f1))"

if [ -n "${DOCUMENTS_DIR:-}" ] && [ -d "$DOCUMENTS_DIR" ]; then
  copy="$DIR/documents-$(date +%F-%H%M)"
  previous=$(find "$DIR" -maxdepth 1 -name 'documents-*' ! -name '*.part' -type d | sort | tail -1)
  # Sans les envois en cours (.envois/) : un fichier à moitié arrivé ne sert à rien, et peut peser des Go.
  rsync -a --delete --exclude=/.envois/ ${previous:+--link-dest="$previous"} "$DOCUMENTS_DIR/" "$copy.part/"
  mv "$copy.part" "$copy"
  # rsync a recopié la date du dossier d'origine : celle de la copie sert à la garder 14 jours.
  touch "$copy"
  find "$DIR" -maxdepth 1 -name 'documents-*' -type d -mtime +"$KEEP_DAYS" -exec rm -rf {} +
  echo "Documents : $copy ($(du -sh "$copy" | cut -f1))"
fi

# Après la base et les documents : la sauvegarde est complète.
mkdir -p "$(dirname "$STATUS_FILE")"
chmod 755 "$(dirname "$STATUS_FILE")"
printf '{"at":%s000,"bytes":%s}\n' "$(date +%s)" "$(wc -c < "$file" | tr -d ' ')" > "$STATUS_FILE.part"
chmod 644 "$STATUS_FILE.part"
mv "$STATUS_FILE.part" "$STATUS_FILE"
