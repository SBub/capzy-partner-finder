#!/usr/bin/env bash
# Removes the made-up rows the tests leave in the LOCAL database (see tests/setup/purge.sql for what
# counts as made-up and for the safety checks). Runs as the database owner inside the local Supabase
# container; the app's role cannot do this. Does nothing when the container is not there (in CI the
# database is thrown away after the run).
#
#   yarn test:purge                    remove everything made-up and print the counts per table
#   yarn test:purge --quiet            print only the total
#   yarn test:purge --older-than 20    leave made-up rows younger than 20 minutes (used after a test
#                                      run, so a second test run going on at the same time keeps its rows)
set -u
cd "$(dirname "$0")/.." || exit 2
CONTAINER="${SUPABASE_DB_CONTAINER:-supabase_db_app}"
if ! command -v docker >/dev/null 2>&1 || ! docker inspect "$CONTAINER" >/dev/null 2>&1; then
  echo "test purge: no local database container ($CONTAINER), nothing to do."
  exit 0
fi
QUIET=0; MIN_AGE=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --quiet) QUIET=1 ;;
    --older-than) shift; MIN_AGE="${1:-0}" ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
case "$MIN_AGE" in ''|*[!0-9]*) echo "--older-than needs a whole number of minutes" >&2; exit 2 ;; esac
out="$(docker exec -i "$CONTAINER" psql -U postgres -d postgres -X -q -At -v ON_ERROR_STOP=1 -v min_age_minutes="$MIN_AGE" < tests/setup/purge.sql 2>&1)"
status=$?
if [ "$status" -ne 0 ]; then
  echo "$out" >&2
  echo "test purge: stopped, nothing was removed." >&2
  exit 1
fi
if [ "$QUIET" -eq 1 ]; then
  echo "$out" | grep '^PURGE TOTAL' | sed 's/^PURGE TOTAL/test purge:/'
else
  echo "$out" | grep '^PURGE' | sed 's/^PURGE //'
fi
