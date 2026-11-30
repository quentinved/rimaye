#!/usr/bin/env bash
# Runs Versant on this machine: the web app rebuilt on every save under web/, and the server that serves it
# with its API on http://127.0.0.1:8787 (VERSANT_ADDR to change it). The page asks /api/... on its own
# address, so the local page always talks to the local server. A change in server/ needs a restart.
set -euo pipefail
cd "$(dirname "$0")/.."

# The server does not read server/.env itself (SKITOUR_KEY lives there when you have one).
if [[ -f server/.env ]]; then
  set -a
  . server/.env
  set +a
fi

node build.ts --watch &
watcher=$!
trap 'kill "$watcher" 2>/dev/null' EXIT
cd server && cargo run --release -- serve
