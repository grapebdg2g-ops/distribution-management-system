#!/usr/bin/env bash
# Database backup: pg_dump (custom, compressed format) into BACKUP_DIR, keeping the newest BACKUP_KEEP files.
#
#   scripts/backup.sh                  # uses DATABASE_URL from .env / environment
#   BACKUP_KEEP=30 scripts/backup.sh
#
# Schedule nightly, e.g. crontab:  30 2 * * *  cd /path/to/dms && scripts/backup.sh >> backups/backup.log 2>&1
# Files are named dms-YYYYMMDD-HHMMSS.dump (UTC), the same as backups made from Settings → Backup.
set -euo pipefail
cd "$(dirname "$0")/.."

while IFS='=' read -r -d '' key value; do export "$key=$value"; done < <(node scripts/pg-env.mjs)

BACKUP_DIR="${BACKUP_DIR:-./backups}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

file="$BACKUP_DIR/dms-$(date -u +%Y%m%d-%H%M%S).dump"
tmp="$file.partial"
trap 'rm -f "$tmp"' EXIT

pg_dump --format=custom --no-owner --no-privileges --file "$tmp"
pg_restore --list "$tmp" > /dev/null   # proves the archive is readable before it counts as a backup
mv "$tmp" "$file"
chmod 600 "$file"
echo "Backup written: $file ($(du -h "$file" | cut -f1))"

# Retention: keep the newest $BACKUP_KEEP backups (names sort chronologically).
mapfile -t old < <(ls -1 "$BACKUP_DIR" | grep -E '^dms-[0-9]{8}-[0-9]{6}\.dump$' | sort -r | tail -n +"$((BACKUP_KEEP + 1))")
for f in "${old[@]}"; do rm -f -- "$BACKUP_DIR/$f"; echo "Removed old backup: $f"; done
