#!/usr/bin/env bash
# Backup of the database and the uploaded files into one archive in BACKUP_DIR, keeping the newest BACKUP_KEEP.
#
#   scripts/backup.sh                  # DATABASE_URL, UPLOAD_DIR, BACKUP_DIR and BACKUP_KEEP from .env / environment
#   BACKUP_KEEP=30 scripts/backup.sh
#
# Schedule nightly, e.g. crontab:  30 2 * * *  cd /path/to/dms && scripts/backup.sh >> backups/backup.log 2>&1
# Files are named dms-YYYYMMDD-HHMMSS.tar (UTC), the same as backups made from Settings → Backup.
# Exit code: 0 = complete; 3 = written, but a stored file is missing or changed (named in the output); 1 = no backup.
set -euo pipefail
cd "$(dirname "$0")/.."
exec npx tsx scripts/backup.ts
