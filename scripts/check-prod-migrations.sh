#!/usr/bin/env bash
# Compares the production migration history with the repository. No network and no secret.
# Usage: check-prod-migrations.sh <pull request tree> <master tree> <production versions file>
# The versions file has one applied version per line (read by the workflow from production's
# supabase_migrations.schema_migrations); an empty file means nothing was applied yet.
# - A version only in production fails: production was changed by hand, or the history diverged.
# - A version on master but missing from production fails, unless this pull request changes or
#   removes the earliest missing file (the one that blocks the rest): that is the repair of a failed
#   migrate.
# - A new version in this pull request passes, with a warning when db push would refuse it.
# - Before the first release master has no migrations and production has no history: every file is
#   "new in this pull request" and the check passes.
set -euo pipefail
pr_dir="$1" master_dir="$2" list_file="$3"
migrations="supabase/migrations"
versions() {
  if [ ! -d "$1/$migrations" ]; then return 0; fi
  (cd "$1/$migrations" && ls) | sed -n 's/^\([0-9]\{1,\}\)_.*\.sql$/\1/p' | LC_ALL=C sort -u
}
file_of() { find "$1/$migrations" -maxdepth 1 -name "$2_*.sql" | head -n 1; }
has() { grep -qxF -- "$2" <<<"$1"; }

if [ ! -f "$list_file" ] || grep -qvE '^[0-9]*$' "$list_file"; then
  echo "::error::Unexpected list of production versions; cannot compare."
  exit 1
fi
prod="$(sed '/^$/d' "$list_file" | LC_ALL=C sort -u)"
repo="$(versions "$pr_dir")"
master="$(versions "$master_dir")"
if [ -z "$repo" ]; then
  echo "::error::No migration files found in the pull request; cannot compare."
  exit 1
fi

last_prod="$(tail -n 1 <<<"$prod")"
failed=0 repairing=0 first_missing=1
printf '%-16s %-8s %-8s %s\n' version "in repo" "in prod" note
while IFS= read -r v; do
  in_repo=no in_prod=no note=""
  if has "$repo" "$v"; then in_repo=yes; fi
  if has "$prod" "$v"; then in_prod=yes; fi
  if [ "$in_prod" = yes ] && [ "$in_repo" = no ]; then
    note="FAIL: in production, no file in this pull request"
    failed=1
  elif [ "$in_prod" = no ] && has "$master" "$v"; then
    if [ "$first_missing" = 1 ]; then
      first_missing=0
      pr_file="$(file_of "$pr_dir" "$v")"
      if [ -z "$pr_file" ] || ! cmp -s "$pr_file" "$(file_of "$master_dir" "$v")"; then repairing=1; fi
    fi
    if [ "$repairing" = 1 ]; then
      note="on master, not in production: repaired by this pull request"
    else
      note="FAIL: on master, missing from production"
      failed=1
    fi
  elif [ "$in_prod" = no ]; then
    note="new in this pull request"
    if [[ -n "$last_prod" && "$v" < "$last_prod" ]]; then
      note="$note; OLDER than the last one in production"
      echo "::warning::Migration $v is older than production's last one, so db push will refuse it. Rename it to a newer version before merging."
    fi
  fi
  printf '%-16s %-8s %-8s %s\n' "$v" "$in_repo" "$in_prod" "$note"
done < <(printf '%s\n' "$repo" "$master" "$prod" | sed '/^$/d' | LC_ALL=C sort -u)

if [ "$failed" = 1 ]; then
  echo "::error::Production migrations and the repository differ. See the FAIL rows above."
  exit 1
fi
echo "No unexpected difference between production and the repository."
