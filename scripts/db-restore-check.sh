#!/usr/bin/env bash
# Proves a backup restores: loads <dump> into an EMPTY scratch database and compares every table's row
# count with the live database. Never point <scratch-url> at the live database.
# Usage: scripts/db-restore-check.sh backups/trade-rush-<time>.dump postgresql://user:pass@host:5432/scratch
set -euo pipefail
cd "$(dirname "$0")/.."
dump="${1:?Usage: db-restore-check.sh <dump> <scratch-url>}"
scratch="${2:?Usage: db-restore-check.sh <dump> <scratch-url>}"

live="${DIRECT_URL:-${DATABASE_URL:-}}"
if [ -z "$live" ] && [ -f apps/server/.env ]; then
  live="$(grep -E '^DIRECT_URL=' apps/server/.env | head -n1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' || true)"
fi
[ -n "$live" ] || { echo "No DIRECT_URL or DATABASE_URL set." >&2; exit 1; }
live="${live%%\?*}"
scratch="${scratch%%\?*}"
[ "$live" != "$scratch" ] || { echo "The scratch database is the live one. Refusing." >&2; exit 1; }

existing="$(psql "$scratch" -tAc "select count(*) from information_schema.tables where table_schema = 'public'")"
[ "$existing" = "0" ] || { echo "The scratch database is not empty ($existing tables). Refusing." >&2; exit 1; }

pg_restore --no-owner --exit-on-error --dbname "$scratch" "$dump"

status=0
for table in User Entity Stock Position Order Trade EventLog Round MarketState; do
  a="$(psql "$live" -tAc "select count(*) from \"public\".\"$table\"")"
  b="$(psql "$scratch" -tAc "select count(*) from \"public\".\"$table\"")"
  if [ "$a" = "$b" ]; then echo "ok    $table: $b rows"; else echo "DIFF  $table: live $a, restored $b"; status=1; fi
done
[ "$status" = 0 ] && echo "Restore matches the live database." || echo "Restore differs. Rows written since the backup explain a small difference only before the event." >&2
exit "$status"
