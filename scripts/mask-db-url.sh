#!/usr/bin/env bash
# Masks the parts of the production database URL in a GitHub Actions log. GitHub masks the whole
# secret but not its parts, and a connection error can print the host or the user.
#
# Reads the environment variable SUPABASE_DB_URL (.github/workflows/migrations.yml). Prints nothing
# but the mask commands.
set -euo pipefail
url="${SUPABASE_DB_URL:-}"
if [ -z "$url" ]; then
  echo "::error::The SUPABASE_DB_URL secret is empty (pull requests from forks never receive it)."
  exit 1
fi
rest="${url#*://}"
credentials="${rest%@*}"
address="${rest##*@}"
user="${credentials%%:*}"
password="${credentials#*:}"
decoded="$(printf '%b' "${password//%/\\x}")"
for value in "$password" "$decoded" "$user" "${user#*.}" "${address%%[:/?]*}"; do
  if [ -n "$value" ]; then
    # The runner decodes %25 in command values, so a literal % must be escaped.
    echo "::add-mask::${value//%/%25}"
  fi
done
