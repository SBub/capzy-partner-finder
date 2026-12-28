#!/usr/bin/env bash
# The job runner for a developer's machine: Inngest's dev server in Docker, on http://localhost:8288.
# It calls the app that `yarn dev` runs (PORT, 3000 when left out) and does the background work:
# transcript analysis, suggestion checks and the sweeper. The app needs INNGEST_DEV=1.
# It works on the rows of the local database, and with OPENROUTER_API_KEY set it pays for the model.
#
# Docker, because the database needs it anyway; the npm package would download a program at install time.
# Discovery is off, so that it never finds the server of another checkout.
set -euo pipefail

exec docker run --rm --name capzy-worker-dev \
  -p 127.0.0.1:8288:8288 \
  --add-host host.docker.internal:host-gateway \
  inngest/inngest:v1.60.0 \
  inngest dev --no-discovery -u "http://host.docker.internal:${PORT:-3000}/api/inngest"
