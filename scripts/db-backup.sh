#!/usr/bin/env bash
# Saves the whole database to backups/trade-rush-<time>.dump and checks the file can be read back.
# Read-only against the database. Needs pg_dump and pg_restore (PostgreSQL client tools).
set -euo pipefail
cd "$(dirname "$0")/.."

# DIRECT_URL, else DATABASE_URL, from the environment or apps/server/.env.
url="${DIRECT_URL:-${DATABASE_URL:-}}"
if [ -z "$url" ] && [ -f apps/server/.env ]; then
  for name in DIRECT_URL DATABASE_URL; do
    url="$(grep -E "^${name}=" apps/server/.env | head -n1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' || true)"
    [ -n "$url" ] && break
  done
fi
[ -n "$url" ] || { echo "No DIRECT_URL or DATABASE_URL set." >&2; exit 1; }
# pg_dump refuses the extra parameters Prisma accepts (pgbouncer, connection_limit).
url="${url%%\?*}"

mkdir -p backups
file="backups/trade-rush-$(date +%Y%m%d-%H%M%S).dump"
pg_dump --format=custom --no-owner --schema=public --file "$file" "$url"
entries="$(pg_restore --list "$file" | grep -c 'TABLE DATA' || true)"
[ "$entries" -gt 0 ] || { echo "The backup holds no table data: $file" >&2; exit 1; }
echo "Saved $file ($(du -h "$file" | cut -f1), $entries tables with data)"
