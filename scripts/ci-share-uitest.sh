#!/usr/bin/env bash
# One try to prove the Share sheet in the simulator with XCUITest and the Photos app (not Safari, not Maestro).
# Runs on the macOS runner after scripts/ci-sim-test.sh (the app is installed in the booted simulator).
# The result is informational: this script never fails the job. Output: out/uitest/
set -uo pipefail
mkdir -p out/uitest
UDID="$(xcrun simctl list devices booted | grep -E 'iPhone' | head -1 | sed -E 's/.*\(([0-9A-F-]{36})\).*/\1/')"
echo "uitest simulator=$UDID" | tee out/uitest/log.txt
rm -rf /tmp/uitest-out && mkdir -p /tmp/uitest-out
# Round 9: start from a closed app (the full run leaves a system photo picker open in the app; it hid the selection page)
xcrun simctl terminate "$UDID" net.studioedge.tearsheet.collector > /dev/null 2>&1 || true
sleep 2
xcrun simctl addmedia "$UDID" assets/icon.png 2>&1 | tee -a out/uitest/log.txt || true
ruby scripts/add-ui-tests.rb 2>&1 | tee -a out/uitest/log.txt || { echo "add-ui-tests failed" | tee -a out/uitest/log.txt; exit 0; }
WS="$(ls -d ios/*.xcworkspace | head -1)"
SCHEME="$(basename "$WS" .xcworkspace)"
xcrun simctl openurl "$UDID" "http://127.0.0.1:47999/page" > /dev/null 2>&1 || true
sleep 6
xcodebuild test -workspace "$WS" -scheme "$SCHEME" -configuration Release -sdk iphonesimulator \
  -destination "id=$UDID" -only-testing:ShareUITests -derivedDataPath build/uitest \
  -resultBundlePath out/uitest/result.xcresult ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=YES \
  CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="-" DEVELOPMENT_TEAM="" \
  > out/uitest/xcodebuild.log 2>&1
echo "xcodebuild test exit=$?" | tee -a out/uitest/log.txt
tail -30 out/uitest/xcodebuild.log | tee -a out/uitest/log.txt
cp -R /tmp/uitest-out/. out/uitest/ 2>/dev/null || true
GROUP="$(xcrun simctl get_app_container "$UDID" net.studioedge.tearsheet.collector groups 2>/dev/null | head -1 | awk '{print $NF}')"
echo "group=$GROUP" | tee -a out/uitest/log.txt
cp "$GROUP/bg/kick.log" out/uitest/kick.log 2>/dev/null || true
bash scripts/ci-select-flow.sh "$UDID" "$WS" "$SCHEME" "$GROUP" || true
cp "$GROUP/../../../Data/Application/"*/Documents/crumbs.log out/uitest/ 2>/dev/null || true
find "$GROUP/inbox" -name record.json 2>/dev/null | tee out/uitest/records.txt
exit 0
