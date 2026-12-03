#!/usr/bin/env bash
# Runs on a macOS runner after "expo prebuild" and "pod install".
# Usage: scripts/ci-build-ios.sh device|simulator
# Output: out/ (ipa, zipped simulator app, logs)
set -euo pipefail

MODE="${1:?device or simulator}"
mkdir -p out build
WS="$(ls -d ios/*.xcworkspace | head -1)"
SCHEME="$(basename "$WS" .xcworkspace)"
echo "workspace=$WS scheme=$SCHEME mode=$MODE"
xcodebuild -version

# Round 10: the test host override works only in the CI simulator build. The published .ipa comes from the device build,
# which must carry the committed "false" text of src/native/igTestBuild.ts.
FLAG=src/native/igTestBuild.ts
MARK=ci-simulator-only-build
if [ "$MODE" = "device" ]; then
  grep -q "IG_TEST_BUILD: boolean = false" "$FLAG" || { echo "device build: $FLAG is not the committed false text"; exit 1; }
else
  printf "// Written by scripts/ci-build-ios.sh for the CI simulator build only.
export const IG_TEST_BUILD: boolean = true;
export const IG_TEST_MARK: string = '%s';
" "$MARK" > "$FLAG"
fi

if [ "$MODE" = "device" ]; then
  xcodebuild -workspace "$WS" -scheme "$SCHEME" -configuration Release \
    -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath build/device \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
    DEVELOPMENT_TEAM="" build > out/xcodebuild-device.log 2>&1 || { tail -80 out/xcodebuild-device.log; exit 1; }
  tail -5 out/xcodebuild-device.log
  APP="$(ls -d build/device/Build/Products/Release-iphoneos/*.app | head -1)"
  echo "app=$APP"
  # proof: the test marker is NOT in the JavaScript bundle of the app that becomes the .ipa
  N="$(grep -a -c "$MARK" "$APP/main.jsbundle" || true)"
  echo "device build: test marker count in main.jsbundle = $N (must be 0)" | tee out/ig-test-build-proof.txt
  [ "${N:-1}" = "0" ] || { echo "the published build contains the test marker"; exit 1; }
  find "$APP" -maxdepth 3 -name '*.appex' -print | tee out/appex-list.txt

  # An unsigned build has no entitlements in the binaries. Put them back with ldid
  # (a pseudo-signature that only carries the entitlements) so the sideload tool can read the App Group.
  brew install ldid > out/brew-ldid.log 2>&1 || { cat out/brew-ldid.log; exit 1; }
  find ios build/device -name '*.entitlements' -o -name '*.xcent' > out/entitlement-files.txt
  cat out/entitlement-files.txt
  pick_ent() { # $1 = name pattern; prefer the xcent that Xcode made, else the source file
    local f
    f="$(grep -E "$1.*\.xcent$" out/entitlement-files.txt | head -1 || true)"
    [ -z "$f" ] && f="$(grep -E "$1.*\.entitlements$" out/entitlement-files.txt | head -1 || true)"
    echo "$f"
  }
  APP_EXE="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Info.plist")"
  APP_ENT="$(pick_ent "$SCHEME")"
  echo "app entitlements: $APP_ENT"
  for AX in "$APP"/PlugIns/*.appex; do
    AX_EXE="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$AX/Info.plist")"
    AX_NAME="$(basename "$AX" .appex)"
    AX_ENT="$(pick_ent "$AX_NAME")"
    echo "extension $AX_NAME entitlements: $AX_ENT"
    [ -n "$AX_ENT" ] && ldid "-S$AX_ENT" "$AX/$AX_EXE"
  done
  [ -n "$APP_ENT" ] && ldid "-S$APP_ENT" "$APP/$APP_EXE"

  rm -rf out/stage && mkdir -p out/stage/Payload
  cp -R "$APP" out/stage/Payload/
  (cd out/stage && zip -qry ../TEARSHEET-Collector-unsigned.ipa Payload)
  rm -rf out/stage
  ls -l out/TEARSHEET-Collector-unsigned.ipa
else
  xcodebuild -workspace "$WS" -scheme "$SCHEME" -configuration Release \
    -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath build/sim \
    ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=YES CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="-" DEVELOPMENT_TEAM="" \
    build > out/xcodebuild-sim.log 2>&1 || { tail -80 out/xcodebuild-sim.log; exit 1; }
  tail -5 out/xcodebuild-sim.log
  APP="$(ls -d build/sim/Build/Products/Release-iphonesimulator/*.app | head -1)"
  N="$(grep -a -c "$MARK" "$APP/main.jsbundle" || true)"
  echo "simulator build: test marker count in main.jsbundle = $N (must be at least 1)" | tee -a out/ig-test-build-proof.txt
  ditto -c -k --sequesterRsrc --keepParent "$APP" out/TEARSHEET-Collector-simulator.app.zip
  echo "$APP" > out/sim-app-path.txt
fi
