#!/usr/bin/env bash
#
# Archives Versant and exports it. Run it through dev.sh, which queues it behind the build lock that every
# project on this Mac shares:
#
#   ./Tools/dev.sh testflight                  # archive, then upload to App Store Connect
#   ./Tools/dev.sh package                     # archive and export an App Store .ipa to dist/
#
# Signing is automatic, through the App Store Connect API key in .asc.env, so no Xcode
# account needs to be signed in. The build number is the date and time (BUILD_NUMBER overrides it): every
# upload needs a higher one, and the clock only goes forward.

set -euo pipefail

cd "$(dirname "$0")/.."

PROJECT="Versant.xcodeproj"
SCHEME="Versant"
CONFIG="Release"
TEAM="${DEVELOPMENT_TEAM:-7WBNUC3KR9}"
DIST="dist"
DERIVED="build/package"
DESTINATION="export"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --upload) DESTINATION="upload"; shift ;;
    *) echo "unknown option: $1" >&2; exit 1 ;;
  esac
done

root=$(pwd)
. Tools/asc-env.sh
[[ -n "${ASC_KEY:-}" && -n "${ASC_KEY_ID:-}" && -n "${ASC_ISSUER_ID:-}" ]] ||
  { echo "set ASC_KEY, ASC_KEY_ID and ASC_ISSUER_ID (see .asc.env)" >&2; exit 1; }
AUTH=(-authenticationKeyPath "$ASC_KEY" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
BUILD="${BUILD_NUMBER:-$(date +%Y%m%d.%H%M)}"

mkdir -p "$DIST"
ARCHIVE="$DERIVED/$SCHEME.xcarchive"
rm -rf "$ARCHIVE"

echo "==> Archiving build $BUILD (team $TEAM)"
LOG="$DERIVED/archive.log"
mkdir -p "$DERIVED"
if ! xcodebuild archive \
  -project "$PROJECT" -scheme "$SCHEME" -configuration "$CONFIG" \
  -destination 'generic/platform=iOS' \
  -archivePath "$ARCHIVE" \
  -derivedDataPath "$DERIVED" \
  -allowProvisioningUpdates "${AUTH[@]}" \
  DEVELOPMENT_TEAM="$TEAM" CURRENT_PROJECT_VERSION="$BUILD" > "$LOG" 2>&1; then
  grep -E 'error:|BUILD FAILED|ARCHIVE FAILED' "$LOG" | sort -u | head -30 >&2
  echo "the archive failed; the whole log is in $LOG" >&2
  exit 1
fi
tail -2 "$LOG"
[[ -d "$ARCHIVE" ]] || { echo "no archive at $ARCHIVE; see $LOG" >&2; exit 1; }

APP="$ARCHIVE/Products/Applications/$SCHEME.app"

# App Store Connect wants every extension (widgets, the watch app) at its app's version and
# build, so a target added without MARKETING_VERSION is caught here rather than after upload.
echo "==> Checking extensions carry the app's version"
APP_VERSION=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP/Info.plist")
APP_BUILD=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$APP/Info.plist")
echo "    $SCHEME.app: $APP_VERSION ($APP_BUILD)"
while IFS= read -r BUNDLE; do
  EXT_VERSION=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$BUNDLE/Info.plist")
  EXT_BUILD=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$BUNDLE/Info.plist")
  echo "    ${BUNDLE#"$APP"/}: $EXT_VERSION ($EXT_BUILD)"
  if [[ "$EXT_VERSION" != "$APP_VERSION" || "$EXT_BUILD" != "$APP_BUILD" ]]; then
    echo "    ^ set MARKETING_VERSION and CURRENT_PROJECT_VERSION on every target, not only the app" >&2
    exit 1
  fi
done < <(find "$APP" \( -name '*.appex' -o -path '*/Watch/*.app' \) -maxdepth 3 -type d)

# A privacy manifest that declares tracking has to name the domains it tracks through, or
# App Store Connect rejects the build with ITMS-91064. Versant tracks nothing.
echo "==> Checking privacy manifests"
while IFS= read -r MANIFEST; do
  TRACKING=$(plutil -extract NSPrivacyTracking raw "$MANIFEST" 2>/dev/null) || TRACKING=false
  echo "    ${MANIFEST#"$APP"/}: tracking $TRACKING"
  if [[ "$TRACKING" == true ]]; then
    echo "    ^ Versant tracks nobody; find what turned it on" >&2
    exit 1
  fi
done < <(find "$APP" -name PrivacyInfo.xcprivacy)


# Xcode's own upload (destination "upload") wants an account signed into Xcode even with the
# key (it fails with "Account credentials have expired"), so the .ipa is exported here and
# altool uploads it with the key.
OPTS="$DERIVED/ExportOptions.plist"
cat > "$OPTS" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>teamID</key><string>$TEAM</string>
  <key>signingStyle</key><string>automatic</string>
  <key>destination</key><string>export</string>
  <key>stripSwiftSymbols</key><true/>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
PLIST

rm -f "$DIST"/*.ipa
echo "==> Exporting .ipa"
xcodebuild -exportArchive \
  -archivePath "$ARCHIVE" \
  -exportPath "$DIST" \
  -exportOptionsPlist "$OPTS" \
  -allowProvisioningUpdates "${AUTH[@]}" > "$DERIVED/export.log" 2>&1 ||
  { tail -8 "$DERIVED/export.log" >&2; echo "the export failed; see $DERIVED/export.log" >&2; exit 1; }
IPA=$(ls "$DIST"/*.ipa | head -1)

if [[ "$DESTINATION" == upload ]]; then
  echo "==> Uploading build $BUILD to App Store Connect (altool, with the key)"
  if ! xcrun altool --upload-app -f "$IPA" -t ios --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID" \
      --p8-file-path "$ASC_KEY" > "$DIST/upload.log" 2>&1; then
    tail -8 "$DIST/upload.log" >&2
    echo "the upload failed; see $DIST/upload.log" >&2
    exit 1
  fi
  tail -3 "$DIST/upload.log"
  echo "$APP_VERSION ($BUILD) uploaded $(date '+%Y-%m-%d %H:%M')" >> "$DIST/uploads.txt"
  echo
  echo "    Uploaded $APP_VERSION ($BUILD). App Store Connect processes it for a few minutes;"
  echo "    testers are added in App Store Connect, TestFlight tab (app id 6839828861)."
else
  ls -lh "$IPA"
fi
