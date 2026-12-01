#!/usr/bin/env bash
# Runs on a macOS runner after "ci-build-ios.sh simulator".
# Boots a simulator, installs the app, runs the Maestro flows, saves screen pictures to out/screens/.
set -uo pipefail
mkdir -p out/screens
APP="$(cat out/sim-app-path.txt)"
BUNDLE="net.studioedge.tearsheet.collector"

xcrun simctl list devices available | tee out/simctl-devices.txt
UDID="$(xcrun simctl list devices available | grep -E 'iPhone' | grep -v -E 'SE|Plus|mini' | head -1 | sed -E 's/.*\(([0-9A-F-]{36})\).*/\1/')"
echo "simulator=$UDID"
xcrun simctl boot "$UDID" || true
xcrun simctl bootstatus "$UDID" -b
xcrun simctl install "$UDID" "$APP"

# Plain screen picture without any test tool (baseline)
xcrun simctl launch "$UDID" "$BUNDLE" > out/launch.txt 2>&1 || true
sleep 12
xcrun simctl io "$UDID" screenshot out/screens/simctl-after-launch.png || true
xcrun simctl terminate "$UDID" "$BUNDLE" || true

# Maestro
if ! command -v maestro >/dev/null 2>&1; then
  curl -fsSL "https://get.maestro.mobile.dev" | bash > out/maestro-install.log 2>&1 || true
  export PATH="$PATH:$HOME/.maestro/bin"
fi
maestro --version || true
STATUS=0
run_flow() { # name file
  local name="$1" file="$2" rc=0
  # run 46644822470: the iOS Settings app was in front at the start of the pair flow; close it, bring the app to the front
  xcrun simctl terminate "$UDID" com.apple.Preferences > /dev/null 2>&1 || true
  maestro --device "$UDID" test --format junit --output "out/maestro-$name.xml"     --test-output-dir "out/screens/maestro-$name" "$file" > "out/maestro-$name.log" 2>&1 || rc=$?
  echo "maestro $name exit=$rc" | tee -a out/maestro-status.txt
  tail -15 "out/maestro-$name.log"
  return $rc
}
: > out/maestro-status.txt

run_flow diagnostics .maestro/diagnostics.yaml || STATUS=1
run_flow pair-invalid .maestro/pair-invalid.yaml || STATUS=1

# Pair with a mock inbox server (same contract as the real one), then upload a seeded share record.
# The mock server was started by the workflow on 127.0.0.1:47999.
collect_state() { # label
  local g="$1"
  mkdir -p out/state-$2
  [ -d "$g/state" ] && cp "$g/state"/*.json out/state-$2/ 2>/dev/null || true
  find "$g" -maxdepth 4 | sed "s#$g##" > out/group-tree-$2.txt
  ls -t "$HOME/Library/Logs/DiagnosticReports"/*.ips 2>/dev/null | head -5 | while read f; do cp "$f" out/ 2>/dev/null || true; done
  xcrun simctl spawn "$UDID" log show --last 6m --style compact --predicate 'process == "TEARSHEETCollector"' 2>/dev/null | grep -iE "error|fatal|exception|crash|terminat|abort" | head -60 > out/applog-$2.txt || true
}
run_flow pair .maestro/pair.yaml || STATUS=1
xcrun simctl terminate "$UDID" "$BUNDLE" || true
GROUPS_OUT="$(xcrun simctl get_app_container "$UDID" "$BUNDLE" groups 2>&1 || true)"
echo "$GROUPS_OUT" | tee out/app-groups.txt
GROUP_DIR="$(echo "$GROUPS_OUT" | head -1 | awk '{print $NF}')"
echo "group dir=$GROUP_DIR"
if [ -d "$GROUP_DIR" ]; then
  collect_state "$GROUP_DIR" afterpair
  node scripts/seed-sim-record.mjs "$GROUP_DIR" | tee -a out/seed.log
  run_flow upload .maestro/upload.yaml || STATUS=1
  collect_state "$GROUP_DIR" afterupload
  # 9.5 MB through the background session of the own native module
  xcrun simctl terminate "$UDID" "$BUNDLE" || true
  node scripts/seed-sim-record.mjs "$GROUP_DIR" 20261201-120001-SEEDBIGBIG 9500000 "Seed big picture.png" | tee -a out/seed.log
  run_flow upload-big .maestro/upload-big.yaml || STATUS=1
  collect_state "$GROUP_DIR" afterbig
else
  echo "no group folder: upload not run" | tee -a out/maestro-status.txt
  STATUS=1
fi

# Link path with no Instagram (fix round 2): seed a link record, the app resolves the mock page, downloads the picture and
# uploads it through the native module; the mock then makes the PC import everything; the state file must say "done".
xcrun simctl terminate "$UDID" "$BUNDLE" || true
SEED_LINK="http://127.0.0.1:47999/page" node scripts/seed-sim-record.mjs "$GROUP_DIR" 20261201-120003-LINKPATH | tee -a out/seed.log
run_flow link-path .maestro/link-path.yaml || STATUS=1
sleep 25
curl -s -X POST http://127.0.0.1:47999/__import-all | tee -a out/link-path.txt
sleep 45
collect_state "$GROUP_DIR" afterlink
node scripts/check-link-path.mjs "$GROUP_DIR/state" > out/link-path-result.txt 2>&1 || STATUS=1
cat out/link-path-result.txt

# Dark appearance: a screen picture check of the plain text (scripts/dark-check.py)
xcrun simctl terminate "$UDID" "$BUNDLE" || true
xcrun simctl ui "$UDID" appearance dark || true
run_flow dark .maestro/dark.yaml || true
for f in $(find out/screens/maestro-dark -name 'dark-queue*.png' -o -name 'dark-diagnostics*.png' 2>/dev/null); do
  python3 scripts/dark-check.py "$f" 2>&1 | tee -a out/dark-check.txt || { echo "DARK FAIL $f" | tee -a out/dark-check.txt; STATUS=1; }
done
xcrun simctl ui "$UDID" appearance light || true

# M3b screens (gallery, Import Center, import): results are informational in this run, read from out/maestro-status.txt
xcrun simctl terminate "$UDID" "$BUNDLE" || true
run_flow gallery .maestro/gallery.yaml || true
run_flow links .maestro/links.yaml || true
run_flow import .maestro/import.yaml || true

# Safari -> Share -> TEARSHEET (best effort; the simulator share sheet failed in M0). Does not fail the job.
xcrun simctl terminate "$UDID" "$BUNDLE" || true
xcrun simctl launch "$UDID" com.apple.mobilesafari > /dev/null 2>&1 || true
xcrun simctl openurl "$UDID" "https://example.com/" || true
sleep 6
maestro --device "$UDID" hierarchy > out/safari-hierarchy.json 2>&1 || true
xcrun simctl io "$UDID" screenshot out/screens/safari-loaded.png || true
run_flow share-from-safari .maestro/share-from-safari.yaml || true
xcrun simctl io "$UDID" screenshot out/screens/simctl-end.png || true
exit $STATUS
