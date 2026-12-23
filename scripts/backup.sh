#!/usr/bin/env bash
# Backup of the database and the uploaded files into one archive in BACKUP_DIR, keeping the newest BACKUP_KEEP.
# With BACKUP_RECIPIENT it is encrypted; with BACKUP_COPY_TO it is also copied away from this server (.env.example).
#
#   scripts/backup.sh                  # DATABASE_URL, UPLOAD_DIR, BACKUP_DIR and BACKUP_KEEP from .env / environment
#   BACKUP_KEEP=30 scripts/backup.sh
#
# Schedule it nightly: deploy/dms-backup.timer (docs/DEPLOYMENT.md).
# Files are named dms-YYYYMMDD-HHMMSS.tar or .tar.age (UTC), the same as backups made from Settings → Backup.
# Exit code: 0 = complete; 3 = written, but a stored file is missing or changed, or the copy failed (see the output); 1 = no backup.
set -euo pipefail
cd "$(dirname "$0")/.."
exec node_modules/.bin/tsx scripts/backup.ts
