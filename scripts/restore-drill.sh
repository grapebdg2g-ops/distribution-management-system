#!/usr/bin/env bash
# Rehearsal of a restore on this server, next to the running application (docs/DEPLOYMENT.md §9). Run as root.
#
#   sudo scripts/restore-drill.sh /var/backups/dms/dms-20261215-023000.tar.age --key /path/to/dms-backup.key
#
# It restores into a new database `dms_drill` and a temporary folder, checks and compares everything, shows how long it took, and
# removes both again. The real database and files are not touched. It stops if a database with that name exists.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $EUID -eq 0 ]] || { echo "Run it as root (sudo)." >&2; exit 1; }
db=dms_drill
pg() { runuser -u postgres -- psql --no-psqlrc -qAt -v ON_ERROR_STOP=1 "$@"; }

# The same two roles on the same server; only the name of the database differs.
urls="$(node --input-type=module -e '
  import { ownerUrl } from "./scripts/owner-env.mjs";
  for (const raw of [ownerUrl(), process.env.DATABASE_URL]) { const u = new URL(raw); u.pathname = "/" + process.argv[1]; console.log(u.toString()); }
  console.log(decodeURIComponent(new URL(ownerUrl()).username));' "$db")"
{ read -r owner_url; read -r app_url; read -r owner; } <<< "$urls"

[[ -z "$(pg -c "SELECT 1 FROM pg_database WHERE datname = '$db'")" ]] || { echo "A database $db exists already. Look at it first; if it is left from a drill, remove it: sudo -u postgres dropdb $db" >&2; exit 1; }
files="$(mktemp -d)"
trap 'rm -rf -- "$files"; pg -c "DROP DATABASE IF EXISTS $db"' EXIT
pg -c "CREATE DATABASE $db OWNER \"$owner\""

start=$SECONDS
DATABASE_OWNER_URL="$owner_url" DATABASE_URL="$app_url" UPLOAD_DIR="$files" scripts/restore.sh "$@" --yes
echo
echo "The rehearsal succeeded: restored, checked and compared in $((SECONDS - start)) seconds. The copy is removed again."
