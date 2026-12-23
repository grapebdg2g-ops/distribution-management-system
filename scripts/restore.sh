#!/usr/bin/env bash
# Restore a backup made by scripts/backup.sh or Settings → Backup.  REPLACES ALL CURRENT DATA.
#
#   scripts/restore.sh backups/dms-20261215-023000.tar
#   scripts/restore.sh backups/dms-20261215-023000.tar --yes      # no prompt (automation)
#
# A .tar holds database and files; the files are checked against its list and put into UPLOAD_DIR. A .dump (made before
# Phase 6 Step 4) holds the database only. Files in UPLOAD_DIR that the backup does not know stay where they are.
#
# Stop the application first. After restoring, pending migrations are applied (then the seed, as in an upgrade)
# the application's role gets its rights (npm run db:grant) and the ledgers are verified.
# It works with the owner's connection (DATABASE_OWNER_URL in .env.owner).
set -euo pipefail
cd "$(dirname "$0")/.."

file="${1:-}"
if [[ -z "$file" || ! -f "$file" ]]; then
  echo "Usage: scripts/restore.sh <backup-file.tar|.dump> [--yes]" >&2
  exit 1
fi

while IFS='=' read -r -d '' key value; do export "$key=$value"; done < <(node scripts/pg-env.mjs --owner)

backup="$file"
work=""
trap '[[ -z "$work" ]] || rm -rf -- "$work"' EXIT
if [[ "$file" == *.tar ]]; then
  # Only plain files and folders with the expected names; nothing else is unpacked.
  if ! names="$(tar --list --file "$file" 2>/dev/null)" || ! kinds="$(tar --list --verbose --file "$file" | cut -c1)" \
    || grep -qvE '^(SHA256SUMS|database\.dump|files/([A-Za-z0-9_-]+/)*([A-Za-z0-9_-]+\.[a-z]+)?)$' <<< "$names" || grep -qv '^[-d]$' <<< "$kinds"; then
    echo "Not a valid backup archive: $file" >&2; exit 1
  fi
  UPLOAD_DIR="$(node -e 'require("dotenv").config({ quiet: true }); process.stdout.write(process.env.UPLOAD_DIR || "./storage/uploads")')"
  mkdir -p "$UPLOAD_DIR"
  work="$(mktemp -d "$UPLOAD_DIR/.restore-XXXXXX")"
  tar --extract --file "$file" --directory "$work" --no-same-owner
  listed="$(sed -E 's/^[0-9a-f]{64}  //' "$work/SHA256SUMS" | sort)"
  if [[ "$listed" != "$(cd "$work" && find . -type f ! -name SHA256SUMS | sed 's#^\./##' | sort)" ]] || ! (cd "$work" && sha256sum --check --strict --quiet SHA256SUMS) >&2; then
    echo "The backup is damaged: its contents do not match its list. Nothing was changed. Use another backup." >&2; exit 1
  fi
  file="$work/database.dump"
fi

pg_restore --list "$file" > /dev/null || { echo "Not a valid backup archive: $file" >&2; exit 1; }

if [[ "${2:-}" != "--yes" ]]; then
  echo "This will REPLACE ALL DATA in database '$PGDATABASE' on $PGHOST:$PGPORT with $backup."
  read -r -p "Type the database name to continue: " answer
  [[ "$answer" == "$PGDATABASE" ]] || { echo "Cancelled."; exit 1; }
fi

# The files first: their names are random, so they only add to what is there. If the database then fails, it is as before.
if [[ -n "$work" && -d "$work/files" ]]; then
  chmod -R u=rwX,go= "$work/files"
  cp -R "$work/files/." "$UPLOAD_DIR/"
  echo "Files put into $UPLOAD_DIR: $(find "$work/files" -type f | wc -l)"
fi

# One transaction: if anything fails, the database is left exactly as it was.
# The schema is emptied first (inside that transaction), so the restore also works when the database
# holds objects the backup does not know: a newer schema, or an upgrade that stopped half-way.
# (pg_restore --clean drops only the backup's own objects, and newer ones that depend on them block it.)
{
  echo 'DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;'
  pg_restore --no-owner --no-privileges --file - "$file"
} | PGOPTIONS="-c client_min_messages=warning" psql --quiet --no-psqlrc -v ON_ERROR_STOP=1 --single-transaction --dbname "$PGDATABASE" > /dev/null
echo "Restored $backup into $PGDATABASE."

deploy="$(npx prisma migrate deploy 2>&1)" || { echo "$deploy" >&2; exit 1; }
echo "$deploy"
# A backup of an older version also needs what the seed adds for the new one (accounts, permissions, write key):
# the same step as in an upgrade. A backup of this version is left exactly as it was saved.
if [[ "$deploy" != *"No pending migrations"* ]]; then
  echo "The backup is from an older version: running the seed (npm run db:seed)."
  npm run -s db:seed || { echo "Data restored and migrated, but the seed failed (see above). Correct the cause, then run: npm run db:seed && npm run db:verify" >&2; exit 1; }
fi
# The schema was rebuilt, so the application's role has no rights yet.
npx tsx scripts/db-grant.ts || { echo "Data restored, but the application's role has no rights yet (see above). Correct the cause, then run: npm run db:grant && npm run db:verify" >&2; exit 1; }
npx tsx scripts/verify-ledgers.ts
