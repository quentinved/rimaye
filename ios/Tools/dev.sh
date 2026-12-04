#!/bin/bash
# Single entry point for building and driving the Versant iPhone app from the command line.
#
# Several projects share this Mac and its one simulator, so builds and simulator use queue
# behind two locks in /tmp/scopa-locks that each project's dev.sh takes: one build at a time.
#
# The Map tab is the web map and the Record tab searches itineraries: in Debug both talk to
# http://127.0.0.1:8787, so start the server first (cd ../server && ./target/release/versant serve).
#
#   ./Tools/dev.sh build                      compile the app for the simulator
#   ./Tools/dev.sh test [swift test args...]  unit tests of Packages/VersantKit, on the Mac (no simulator)
#   ./Tools/dev.sh run [app args...]          build, install, launch
#   ./Tools/dev.sh shot <out.png> [delay] [app args...]
#   ./Tools/dev.sh video <out.mp4> [seconds] [app args...]   record the screen from launch
#   ./Tools/dev.sh uninstall                  remove the app and its data
#   ./Tools/dev.sh package                    Release archive, exported as an App Store .ipa in dist/
#   ./Tools/dev.sh testflight                 the same, uploaded to App Store Connect (key in .asc.env)
#   ./Tools/dev.sh grant                      give the app location access, so no alert covers a screenshot
#   ./Tools/dev.sh walk [m/s] | walk stop     move the simulator's GPS along a mountain path (stop: clear it)
#   ./Tools/dev.sh unstick                    clear a permission alert stuck on the simulator
#   ./Tools/dev.sh status                     who holds the queues
#   ./Tools/dev.sh watch                      compile the Apple Watch app for watchOS
#
# VS_APP=watch points build, run, shot and video at the Apple Watch app, built for the iPhone simulator:
# there it draws its screens inside a watch's rectangle, so a Mac with no watch simulator can show them
# (VS_APP=watch ./Tools/dev.sh shot out.png 6 -demoRecord; its flags are in Watch/WatchApp.swift).
#
# App args: -open c2c/route/45139 (an itinerary), -server <url>, -tab map|record|activities, -demo,
# -demoRecord, -activity 0... The full list is in Versant/LaunchOptions.swift.
# VS_DEVICE=<udid> targets another simulator; dev.sh shuts the others down first so there is
# only ever one simulator up.
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCHEME=Versant
BUNDLE_ID=com.quentinvedrenne.versant
PLATFORM='iOS Simulator'
if [ "${VS_APP:-}" = watch ]; then
  SCHEME=VersantWatch
  BUNDLE_ID=com.quentinvedrenne.versant.watchkitapp
fi
# The pinned phone; VS_DEVICE points a command at another one. A Mac without it uses its first iPhone.
DEVICE=${VS_DEVICE:-DAC7D539-91EB-424E-9F44-A3017F1A0F04}   # iPhone 16 Pro, iOS 18.2
DERIVED="$HOME/Library/Developer/Xcode/DerivedData/Versant-shared-cli"
LOCK_DIR=/tmp/scopa-locks          # the same path in every project on this Mac, on purpose
BUILD_LOCK="$LOCK_DIR/build"
SIM_LOCK="$LOCK_DIR/sim"
LOCK_TIMEOUT=${VS_LOCK_TIMEOUT:-1800}
# VS_CONFIG=Release runs the optimised build.
CONFIG=${VS_CONFIG:-Debug}

log() { printf '[dev] %s\n' "$*" >&2; }

# Atomic mkdir lock. A holder that died without cleaning up is reaped by its pid.
acquire() {
  local lock="$1" label="$2" waited=0 owner note
  mkdir -p "$LOCK_DIR"
  while ! mkdir "$lock" 2>/dev/null; do
    owner=$(cat "$lock/pid" 2>/dev/null || true)
    if [ -z "$owner" ] || ! kill -0 "$owner" 2>/dev/null; then
      log "reaping stale $label lock (pid ${owner:-?} gone)"
      rm -rf "$lock"
      continue
    fi
    if [ "$waited" -ge "$LOCK_TIMEOUT" ]; then
      note=$(cat "$lock/what" 2>/dev/null || echo "?")
      log "gave up after ${LOCK_TIMEOUT}s; $label held by pid $owner ($note)"
      exit 75
    fi
    if [ "$((waited % 30))" -eq 0 ]; then
      note=$(cat "$lock/what" 2>/dev/null || echo "?")
      log "waiting for $label lock, held by pid $owner ($note)${waited:+ ${waited}s}"
    fi
    sleep 2
    waited=$((waited + 2))
  done
  echo $$ > "$lock/pid"
  printf '%s' "${3:-$label}" > "$lock/what"
  HELD="${HELD:-} $lock"
  trap release_all EXIT INT TERM
}

release_all() {
  local lock
  for lock in ${HELD:-}; do rm -rf "$lock"; done
  HELD=
}

do_build() {
  acquire "$BUILD_LOCK" build "versant ${VS_TASK:-build} @ $(date +%H:%M)"
  log "building into $DERIVED"
  cd "$PROJECT_DIR"
  xcodebuild build \
    -project Versant.xcodeproj \
    -scheme "$SCHEME" \
    -configuration "$CONFIG" \
    -destination "generic/platform=$PLATFORM" \
    -derivedDataPath "$DERIVED" \
    CODE_SIGNING_ALLOWED=NO \
    "$@"
  rm -rf "$BUILD_LOCK"
  HELD=$(printf '%s' "${HELD:-}" | sed "s#$BUILD_LOCK##")
}

app_path() {
  local app="$DERIVED/Build/Products/$CONFIG-iphonesimulator/$SCHEME.app"
  [ -d "$app" ] || { log "no app at $app - run build first"; exit 1; }
  printf '%s' "$app"
}

pick_device() {
  local list
  [ -z "${VS_DEVICE:-}" ] || return 0
  list=$(xcrun simctl list devices available)
  [[ "$list" == *"$DEVICE"* ]] && return 0
  DEVICE=$(sed -n 's/^ *iPhone.*(\([0-9A-F-]\{36\}\)).*/\1/p' <<< "$list")
  DEVICE=${DEVICE%%$'\n'*}
  [ -n "$DEVICE" ] || { log "no iPhone simulator on this Mac"; exit 1; }
  log "the pinned simulator is not on this Mac: using $DEVICE"
}

boot_device() {
  local state other
  pick_device
  for other in $(xcrun simctl list devices booted | sed -n 's/.*(\([0-9A-F-]\{36\}\)).*/\1/p'); do
    if [ "$other" != "$DEVICE" ]; then
      log "shutting down $other to keep one simulator up"
      xcrun simctl shutdown "$other" 2>/dev/null || true
    fi
  done
  state=$(xcrun simctl list devices | awk -v d="$DEVICE" '$0 ~ d {print}' | sed -n 's/.*(\([A-Za-z]*\)) *$/\1/p')
  if [ "$state" != "Booted" ]; then
    log "booting $DEVICE"
    xcrun simctl boot "$DEVICE" 2>/dev/null || true
    xcrun simctl bootstatus "$DEVICE" -b >/dev/null 2>&1 || sleep 15
  fi
}

do_run() {
  do_build
  acquire "$SIM_LOCK" sim "versant ${VS_TASK:-run} @ $(date +%H:%M)"
  boot_device
  log "installing"
  xcrun simctl install "$DEVICE" "$(app_path)"
  log "launching ${*:-(no args)}"
  xcrun simctl terminate "$DEVICE" "$BUNDLE_ID" >/dev/null 2>&1 || true
  xcrun simctl launch "$DEVICE" "$BUNDLE_ID" "$@" >/dev/null
}

do_shot() {
  local out="$1"; shift
  local delay="${1:-8}"
  case "$delay" in ''|*[!0-9]*) delay=8 ;; *) shift ;; esac
  do_run "$@"
  log "waiting ${delay}s for the app to settle"
  sleep "$delay"
  xcrun simctl io "$DEVICE" screenshot --type=png "$out" >/dev/null
  # VS_SHOT_FULL=1 keeps the native size.
  [ -n "${VS_SHOT_FULL:-}" ] || sips -Z 1500 "$out" >/dev/null 2>&1 || true
  log "wrote $out"
}

# Records the simulator's screen from the launch for a few seconds (to look at motion frame
# by frame: ffmpeg -i out.mp4 -vf fps=10 frame-%03d.png).
do_video() {
  local out="$1"; shift
  local seconds="${1:-6}"
  case "$seconds" in ''|*[!0-9]*) seconds=6 ;; *) shift ;; esac
  do_build
  acquire "$SIM_LOCK" sim "versant video @ $(date +%H:%M)"
  boot_device
  xcrun simctl install "$DEVICE" "$(app_path)"
  xcrun simctl terminate "$DEVICE" "$BUNDLE_ID" >/dev/null 2>&1 || true
  rm -f "$out"
  xcrun simctl io "$DEVICE" recordVideo --codec=h264 --force "$out" >/dev/null 2>&1 &
  local recorder=$!
  sleep 1
  log "launching ${*:-(no args)}, recording ${seconds}s"
  xcrun simctl launch "$DEVICE" "$BUNDLE_ID" "$@" >/dev/null
  sleep "$seconds"
  kill -INT "$recorder" 2>/dev/null || true
  wait "$recorder" 2>/dev/null || true
  log "wrote $out"
}

# Removing the app resets its permissions to "not asked yet".
do_uninstall() {
  acquire "$SIM_LOCK" sim "versant uninstall @ $(date +%H:%M)"
  boot_device
  xcrun simctl terminate "$DEVICE" "$BUNDLE_ID" >/dev/null 2>&1 || true
  xcrun simctl uninstall "$DEVICE" "$BUNDLE_ID"
  log "uninstalled $BUNDLE_ID"
}

# The Release archive holds the build lock from start to finish, like every other build.
do_package() {
  acquire "$BUILD_LOCK" build "versant archive @ $(date +%H:%M)"
  "$PROJECT_DIR/Tools/package-app.sh" "$@"
}

do_grant() {
  acquire "$SIM_LOCK" sim "versant grant @ $(date +%H:%M)"
  boot_device
  xcrun simctl privacy "$DEVICE" grant location "$BUNDLE_ID"
  log "location granted to $BUNDLE_ID"
}

# The simulator's own GPS, so a recording is fed by CoreLocation as on a phone. The path is the start of
# the Bel Oiseau route above Finhaut. Always `walk stop` afterwards: the simulator is shared.
do_walk() {
  acquire "$SIM_LOCK" sim "versant walk @ $(date +%H:%M)"
  boot_device
  if [ "${1:-}" = stop ]; then
    xcrun simctl location "$DEVICE" clear
    log "simulated location cleared"
  else
    xcrun simctl location "$DEVICE" start --speed="${1:-3}" \
      46.08512,6.97786 46.08584,6.97682 46.08579,6.97572 46.08416,6.97334 46.08338,6.96915 \
      46.08247,6.96689 46.08175,6.96670 46.08098,6.96535 46.08057,6.96490 46.08057,6.96374
    log "walking at ${1:-3} m/s"
  fi
}

# The simulator can keep a permission alert on screen after the app that asked has been
# relaunched or even removed. Restarting SpringBoard clears it; launchd starts it again.
do_unstick() {
  acquire "$SIM_LOCK" sim "versant unstick @ $(date +%H:%M)"
  boot_device
  xcrun simctl spawn "$DEVICE" launchctl stop com.apple.SpringBoard
  sleep 6
  log "restarted SpringBoard"
}

show_status() {
  local lock owner note
  for lock in "$BUILD_LOCK" "$SIM_LOCK"; do
    if [ -d "$lock" ]; then
      owner=$(cat "$lock/pid" 2>/dev/null || echo '?')
      note=$(cat "$lock/what" 2>/dev/null || echo '?')
      if kill -0 "$owner" 2>/dev/null; then
        echo "$(basename "$lock"): HELD by pid $owner ($note)"
      else
        echo "$(basename "$lock"): stale (pid $owner gone), next caller reaps it"
      fi
    else
      echo "$(basename "$lock"): free"
    fi
  done
  echo
  xcrun simctl list devices booted
}

case "${1:-}" in
  build)  shift; do_build "$@" ;;
  # The logic lives in a plain Swift package: no Xcode scheme, no simulator, no lock.
  # xcrun, because the swift on PATH is a swiftly toolchain that does not match Xcode's SDK.
  test)   shift; xcrun swift test --package-path "$PROJECT_DIR/Packages/VersantKit" "$@" ;;
  run)    shift; do_run "$@" ;;
  shot)   shift; [ $# -ge 1 ] || { log "usage: dev.sh shot <out.png> [delay] [app args]"; exit 2; }; do_shot "$@" ;;
  video)  shift; [ $# -ge 1 ] || { log "usage: dev.sh video <out.mp4> [seconds] [app args]"; exit 2; }; do_video "$@" ;;
  uninstall) do_uninstall ;;
  package) do_package ;;
  testflight) do_package --upload ;;
  grant)  do_grant ;;
  walk)   shift; do_walk "$@" ;;
  unstick) do_unstick ;;
  status) show_status ;;
  watch)  shift; SCHEME=VersantWatch; PLATFORM='watchOS Simulator'; do_build "$@" ;;
  device) pick_device; printf '%s\n' "$DEVICE" ;;
  derived) printf '%s\n' "$DERIVED" ;;
  *) sed -n '2,31p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
