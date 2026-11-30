#!/usr/bin/env bash
# Gets Versant ready on a new machine: Node, Rust and PostgreSQL (installed with Homebrew on a Mac), the
# database, the npm packages, then a first build of the web app and the server. Safe to run again: it skips
# what is there and never deletes data.
#   scripts/setup.sh                 tools, database, builds
#   scripts/setup.sh --dump FILE     the same, then loads a copy of a Versant database (pg_dump -Fc) into an empty one
#   scripts/setup.sh --sync          the same, then imports Camptocamp itself (~1 h 30)
# Then scripts/local.sh runs it. DATABASE_URL picks another database (default postgres://localhost/versant).
set -euo pipefail

dump='' sync=''
case "${1:-}" in
  --dump) dump=${2:?--dump needs a file made by pg_dump -Fc} ;;
  --sync) sync=1 ;;
  '') ;;
  *)
    echo "usage: $0 [--dump FILE | --sync]" >&2
    exit 2
    ;;
esac
if [[ -n $dump ]]; then
  [[ -f $dump ]] || { echo "no such file: $dump" >&2; exit 1; }
  [[ $dump == /* ]] || dump=$PWD/$dump
fi
cd "$(dirname "$0")/.."

has() { command -v "$1" >/dev/null; }
mac() { [[ $(uname) == Darwin ]]; }
fail() {
  echo "$1" >&2
  exit 1
}

if mac && ! has brew; then fail "Install Homebrew first (https://brew.sh), then run this again."; fi

# Node 22.18 or later runs the TypeScript scripts and tests as they are, with no compile step.
node_ok() {
  has node && node -e 'const [a, b] = process.versions.node.split(".").map(Number);
    process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)'
}
if ! node_ok && mac; then brew install node; fi
node_ok || fail "Node 22.18 or later is needed: https://nodejs.org"

# Rust through rustup, with clippy and rustfmt. Cargo.toml says which version it needs at least.
if [[ -f $HOME/.cargo/env ]]; then . "$HOME/.cargo/env"; fi
if ! has cargo; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile default
  . "$HOME/.cargo/env"
fi

# PostgreSQL 17, what production runs, with the contrib extensions the search uses (pg_trgm, unaccent).
if mac && ! has psql; then brew install postgresql@17; fi
if mac && brew list postgresql@17 >/dev/null 2>&1; then
  PATH="$(brew --prefix postgresql@17)/bin:$PATH"
  pg_isready -q || brew services start postgresql@17
fi
has psql || fail "PostgreSQL 16 or later is needed, with its contrib extensions (pg_trgm, unaccent)."

db_url=${DATABASE_URL:-postgres://localhost/versant}
db_name=${db_url##*/}
db_name=${db_name%%\?*}
for _ in {1..30}; do
  pg_isready -q -d "$db_url" && break
  sleep 1
done
pg_isready -q -d "$db_url" || fail "PostgreSQL does not answer at $db_url: start it, then run this again."
if ! psql "$db_url" -qc '' 2>/dev/null; then
  createdb --maintenance-db "${db_url%/*}/postgres" "$db_name" ||
    fail "Could not create $db_name. On Linux, give yourself a role first: sudo -u postgres createuser --createdb $USER"
  echo "created the database $db_name"
fi

if [[ -n $dump ]]; then
  tables=$(psql "$db_url" -tAc "select count(*) from pg_tables where schemaname = 'public'")
  ((tables == 0)) || fail "$db_name already has tables: --dump loads into an empty database only."
  pg_restore --no-owner --no-acl -d "$db_url" "$dump"
fi

npm ci
npm run build # the types, the web tests, then deploy/dist/web, the folder the server serves
(cd server && cargo build --release)

if [[ -n $sync ]]; then
  (
    cd server
    ./target/release/versant sync c2c-list                # every route and outing, ~1 h
    ./target/release/versant sync c2c-waypoints           # the mountain index search flies to, ~10 min
    ./target/release/versant sync c2c-lines --minutes 30  # the first drawn lines; a page fetches its own
  )
fi

echo
echo "Ready: scripts/local.sh, then open http://127.0.0.1:8787"
filled=$(psql "$db_url" -tAc 'select exists (select 1 from docs)' 2>/dev/null || echo f)
if [[ $filled != t ]]; then
  echo "The map works, but the catalogue and search stay empty until the database has data:"
  echo "  scripts/setup.sh --dump FILE   a copy someone on the project gives you (fast)"
  echo "  scripts/setup.sh --sync        the first import from Camptocamp (~1 h 30)"
fi
