#!/usr/bin/env bash
# Builds a database from nothing out of supabase/migrations and runs the pgTAP suite
# (supabase/tests) on it, WITHOUT touching the working database. `yarn test:pgtap` runs this.
#
# It creates a separate scratch database inside the running local Supabase container, gives it the
# starting point a new Supabase project has for the schema `public`, applies every migration in file
# name order (each file all-or-nothing, stopping at the first error), runs the tests and drops the
# scratch database again. The working database `postgres` is never written to, reset or stopped.
# CI does the same with `supabase db reset` and `supabase test db` on its own throwaway runner.
#
# Usage: scripts/pgtap-scratch.sh [--keep]
#   --keep   leave the scratch database in place afterwards (to look at it or compare schemas)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

container="${SCRATCH_DB_CONTAINER:-supabase_db_app}"
scratch="ci_scratch"
keep=0
if [ "${1:-}" = "--keep" ]; then keep=1; fi

sql() { docker exec -i "$container" psql -U postgres -X -q -v ON_ERROR_STOP=1 "$@"; }

if ! sql -d postgres -At -c "select 1" >/dev/null 2>&1; then
  echo "The local database container \"$container\" is not running. Start it with: supabase start" >&2
  exit 2
fi

drop_scratch() { sql -d postgres -c "drop database if exists $scratch with (force)" >/dev/null; }
drop_scratch
if [ "$keep" = 0 ]; then trap drop_scratch EXIT; fi
sql -d postgres -c "create database $scratch"

# What `supabase start` prepares before the first migration, as far as the schema `public` goes:
# the extensions schema, who may use `public`, and the default grants every new table, function and
# sequence gets. The default grants matter: they are why the migrations must revoke.
sql -d "$scratch" <<'SQL'
create schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;
create extension pgcrypto with schema extensions;
create extension pgtap with schema extensions;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to postgres, anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to postgres, anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to postgres, anon, authenticated, service_role;
alter database ci_scratch set search_path = "$user", public, extensions;
SQL

echo "Migrations, in file name order:"
for file in supabase/migrations/*.sql; do
  echo "  $(basename "$file")"
  sql -d "$scratch" --single-transaction -f - < "$file" >/dev/null
done

failed=0
total=0
echo "pgTAP:"
for file in supabase/tests/*.sql; do
  # ON_ERROR_STOP is off here on purpose: pgTAP reports a failing test as a row, and a broken test
  # file must still reach its ROLLBACK.
  out="$(docker exec -i "$container" psql -U postgres -X -q -A -t -d "$scratch" -f - < "$file" 2>&1)" || true
  ok="$(grep -c '^ok ' <<<"$out" || true)"
  bad="$(grep '^not ok ' <<<"$out" | grep -vc '# TODO' || true)"
  todo="$(grep -c '^not ok .*# TODO' <<<"$out" || true)"
  total=$((total + ok))
  if [ "$bad" != 0 ] || grep -qE '^# Looks like|ERROR:' <<<"$out" || ! grep -q '^1\.\.' <<<"$out"; then
    failed=1
    echo "  FAIL  $(basename "$file")"
    grep -E '^not ok |^# |ERROR:' <<<"$out" | sed 's/^/        /'
  else
    note=""
    if [ "$todo" != 0 ]; then note=", $todo known gaps marked TODO"; fi
    echo "  ok    $(basename "$file") ($ok passed$note)"
  fi
done

if [ "$failed" = 1 ]; then
  echo "pgTAP failed on a database built from the migrations."
  exit 1
fi
echo "All pgTAP files passed ($total checks) on a database built from the migrations."
