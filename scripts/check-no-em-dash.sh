#!/usr/bin/env bash
# House rule: no em-dash (U+2014) in any file of the repository. Scans the files git tracks and
# the new files git does not ignore, so build output (.next/) and node_modules/ never count.
# Exit 1 on any match.
#
# Not scanned, each with its reason:
#   AGENTS.md             its text is written, and written again, by `next dev`
#   supabase/config.toml  written by `supabase init`; the em-dashes are in its own comments
set -u
cd "$(git rev-parse --show-toplevel)" || exit 2
LC_ALL=C git grep --untracked -n -I $'\xe2\x80\x94' -- . ':(exclude)AGENTS.md' ':(exclude)supabase/config.toml'
status=$?
if [ "$status" -eq 0 ]; then
  echo "Em-dash (U+2014) found in the files above; replace each with a hyphen or rephrase." >&2
  exit 1
fi
if [ "$status" -eq 1 ]; then
  exit 0
fi
echo "check-no-em-dash: git grep failed (exit $status)." >&2
exit "$status"
