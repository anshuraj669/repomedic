#!/usr/bin/env bash
# ROLE=web runs the UI/API, ROLE=worker runs the agent worker, ROLE=all runs both (single-container deploys).
set -euo pipefail
case "${ROLE:-all}" in
  web) exec npx next start -p "${PORT:-3000}" ;;
  worker) exec npx tsx src/worker/index.ts ;;
  all)
    npx tsx src/worker/index.ts &
    WORKER=$!
    npx next start -p "${PORT:-3000}" &
    WEB=$!
    trap 'kill $WORKER $WEB 2>/dev/null' TERM INT
    wait -n $WORKER $WEB
    exit 1 ;;
  *) echo "unknown ROLE $ROLE"; exit 1 ;;
esac
