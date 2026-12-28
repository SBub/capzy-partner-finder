#!/usr/bin/env bash
# Reads the versions of the migrations applied to production into a file, one per line. Read-only:
# two SELECT statements, nothing else. A database that was never migrated has no history table; the
# file is then empty. Used by the job `prod-migration-sync` in .github/workflows/migrations.yml.
#
# Usage: SUPABASE_DB_URL=... read-prod-migrations.sh <output file>
# psql's own messages go to the log; the parts of the URL are masked before this runs.
set -euo pipefail
out="${1:?usage: read-prod-migrations.sh <output file>}"
if [ -z "${SUPABASE_DB_URL:-}" ]; then
  echo "::error::SUPABASE_DB_URL is empty."
  exit 1
fi

run() { psql "$SUPABASE_DB_URL" -X -q -A -t -v ON_ERROR_STOP=1 -c "$1"; }

if ! exists="$(run "select to_regclass('supabase_migrations.schema_migrations') is not null")"; then
  echo "::error::Could not read the production migration history."
  exit 1
fi
if [ "$exists" != "t" ]; then
  echo "Production has no migration history yet."
  : > "$out"
  exit 0
fi
if ! run "select version from supabase_migrations.schema_migrations order by version" > "$out"; then
  echo "::error::Could not read the production migration history."
  exit 1
fi
echo "Production has $(sed '/^$/d' "$out" | wc -l | tr -d ' ') applied migrations."
