#!/usr/bin/env bash
# CI RUNNER ONLY (.github/workflows/ci.yml, job `db`). Never run it on a developer machine: it
# belongs to the runner that ci-start-supabase.sh prepared.
#
# Exports the running local stack's URL and its server key for the integration tests, under the
# names the app reads (src/lib/db.ts). The key is the one of the runner's throwaway local stack,
# not a secret of any hosted project. The values are written to GITHUB_ENV, never echoed.
set -e

status="$(supabase status -o env)"
read_var() {
  printf '%s\n' "$status" | sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p" | head -n 1
}
api_url="$(read_var API_URL)"
secret_key="$(read_var SECRET_KEY)"
if [ -z "$secret_key" ]; then
  secret_key="$(read_var SERVICE_ROLE_KEY)"
fi
if [ -z "$api_url" ] || [ -z "$secret_key" ]; then
  echo "supabase status -o env is missing API_URL, or both SECRET_KEY and SERVICE_ROLE_KEY"
  exit 1
fi
echo "::add-mask::$secret_key"
{
  echo "SUPABASE_URL=$api_url"
  echo "SUPABASE_SECRET_KEY=$secret_key"
} >> "$GITHUB_ENV"
