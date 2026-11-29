#!/usr/bin/env bash
# Builds the server for the Oracle Linux 9 arm64 VM (glibc 2.34) inside an oraclelinux:9 container,
# so the binary runs there. Output: deploy/dist/versant
set -euo pipefail
cd "$(dirname "$0")/.."
docker run --rm --platform linux/arm64 -v "$PWD/server:/src" -v versant-cargo:/root/.cargo -w /src oraclelinux:9 bash -c '
  dnf -y -q install gcc >/dev/null
  [ -x /root/.cargo/bin/cargo ] || curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal >/dev/null
  /root/.cargo/bin/rustup default stable >/dev/null 2>&1   # the cached volume can lose its default toolchain
  CARGO_TARGET_DIR=/src/target-linux /root/.cargo/bin/cargo build --release --locked'
mkdir -p deploy/dist
cp server/target-linux/release/versant deploy/dist/versant
echo "deploy/dist/versant ready"
