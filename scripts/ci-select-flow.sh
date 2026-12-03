#!/usr/bin/env bash
# Round 9: the selection page in the simulator, through a deep link (the extension path is proved by ci-share-uitest.sh).
# Usage: ci-select-flow.sh <udid> <workspace> <scheme> <app group folder>
# Cases: cold start and warm start, a carousel of 5 (untick 2 and 4, Save 3), a single 8 MB video (cold).
# The result is informational: this script never fails the job. Output: out/uitest/select-*.txt and out/uitest/select-*.png
set -uo pipefail
UDID="$1"; WS="$2"; SCHEME="$3"; GROUP="$4"
BUNDLE=net.studioedge.tearsheet.collector
MOCK=http://127.0.0.1:47999
OUT=/tmp/uitest-out
mkdir -p out/uitest "$OUT"

run_case() { # mode set page
  local mode="$1" set="$2" page="$3"
  local id="20261203-1200$(printf '%02d' $((RANDOM % 60)))-$(printf '%08X' $((RANDOM * RANDOM)))"
  rm -f "$OUT/go" "$OUT/ready"
  echo "$mode" > "$OUT/select-mode.txt"; echo "$set" > "$OUT/select-set.txt"
  xcrun simctl terminate "$UDID" "$BUNDLE" > /dev/null 2>&1 || true
  if [ "$mode" = "warm" ]; then
    xcrun simctl launch "$UDID" "$BUNDLE" > /dev/null 2>&1 || true
    sleep 8
  fi
  SEED_SETTINGS="{\"forceBackgroundDownload\":${FORCEBG:-false}}" SEED_TESTHOST="$MOCK" SEED_INTERACTIVE=1 SEED_LINK="https://www.instagram.com/p/$page/" node scripts/seed-sim-record.mjs "$GROUP" "$id" >> out/seed.log 2>&1
  xcrun simctl launch "$UDID" com.apple.mobileslideshow > /dev/null 2>&1 || true
  sleep 3
  xcodebuild test -workspace "$WS" -scheme "$SCHEME" -configuration Release -sdk iphonesimulator \
    -destination "id=$UDID" -only-testing:ShareUITests -derivedDataPath build/uitest \
    -resultBundlePath "out/uitest/select-$mode-$set.xcresult" ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=YES \
    CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="-" DEVELOPMENT_TEAM="" \
    > "out/uitest/select-$mode-$set.log" 2>&1 &
  local pid=$!
  for _ in $(seq 1 420); do [ -f "$OUT/ready" ] && break; kill -0 "$pid" 2>/dev/null || break; sleep 1; done
  # the test is ready: Photos is in front; start the clock and open the link
  perl -MTime::HiRes=time -e 'printf "%.3f", time' > "$OUT/go"
  xcrun simctl openurl "$UDID" "tearsheetcollector://share?id=$id&src=photos&host=com.apple.mobileslideshow" > "out/uitest/select-$mode-$set-openurl.txt" 2>&1 || true
  wait "$pid"
  echo "select $mode $set exit=$?" | tee -a out/uitest/log.txt
  grep -h "error:\|Executed\|Test Case" "out/uitest/select-$mode-$set.log" | head -8 | tee -a out/uitest/log.txt
}

run_case cold car5 CAR5
run_case warm car5 CAR5
run_case cold big8 BIG8
FORCEBG=true run_case cold big8bg BIG8
cp "$GROUP/state/queue.v1.json" out/uitest/queue-after-select.json 2>/dev/null || true
cp "$OUT"/select-* out/uitest/ 2>/dev/null || true
cp "$OUT"/*.png out/uitest/ 2>/dev/null || true
cp "$GROUP/bg/kick.log" out/uitest/kick-after-select.log 2>/dev/null || true
grep "upload ended" "$GROUP/bg/kick.log" 2>/dev/null | sed -E 's/.*app state //' | sort | uniq -c > out/uitest/upload-end-app-states.txt || true
exit 0
