#!/usr/bin/env bash
# Says whether the secret of .github/workflows/migrations.yml is set. A missing secret is not an
# error: production does not exist yet. One notice says so, `ready=false` goes to GITHUB_OUTPUT and
# the job's later steps skip, so the job passes.
#
# Never receives the secret. The workflow passes HAS_SUPABASE_DB_URL, "true" or "false".
set -euo pipefail

case "${HAS_SUPABASE_DB_URL:-}" in
  true)
    echo "ready=true" >> "$GITHUB_OUTPUT"
    ;;
  false)
    echo "::notice title=Production migrations skipped::Missing secret: SUPABASE_DB_URL. Nothing was read from or applied to production. See docs/ci.md."
    echo "ready=false" >> "$GITHUB_OUTPUT"
    ;;
  *)
    # A line forgotten in the workflow must not turn into a silent skip.
    echo "::error::HAS_SUPABASE_DB_URL must be true or false. Pass it in the workflow step."
    exit 1
    ;;
esac
