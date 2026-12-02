#!/usr/bin/env bash
# The picture download path in the simulator, against the mock server (scripts/mock-server.ts) on 127.0.0.1:47999.
# Usage: scripts/ci-download-tests.sh <udid> <app group folder> <bundle id>
# The app must be paired already. Results: out/dl/status.txt (one line per case), out/dl/<case>.txt (details).
# Exit code = number of failed cases.
set -uo pipefail
UDID="$1"; GROUP_DIR="$2"; BUNDLE="$3"
MOCK=http://127.0.0.1:47999
FAILS=0
mkdir -p out/dl
: > out/dl/status.txt

seed_link() { # id url
  SEED_TESTHOST="$MOCK" SEED_LINK="$2" node scripts/seed-sim-record.mjs "$GROUP_DIR" "$1" >> out/seed.log 2>&1
}
stop_app() { xcrun simctl terminate "$UDID" "$BUNDLE" > /dev/null 2>&1 || true; }
start_app() { xcrun simctl launch "$UDID" "$BUNDLE" > /dev/null 2>&1 || true; }
stats() { curl -s "$MOCK/__stats"; }
puts() { stats | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).puts))"; }
check() { # case name, then arguments of check-queue.mjs
  local name="$1"; shift
  if node scripts/check-queue.mjs "$GROUP_DIR/state" "$@" > "out/dl/$name.txt" 2>&1; then
    echo "PASS $name" | tee -a out/dl/status.txt
  else
    echo "FAIL $name" | tee -a out/dl/status.txt
    tail -25 "out/dl/$name.txt"
    FAILS=$((FAILS + 1))
  fi
}
record_state() { mkdir -p "out/state-$1"; cp "$GROUP_DIR/state"/*.json "out/state-$1/" 2>/dev/null || true; }
# mark one case from a node check on the mock statistics
stat_check() { # name, node expression on s (the statistics object) that must be true
  local name="$1" expr="$2"
  if stats | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const s0=JSON.parse(s);process.exit(($expr)(s0)?0:1)})"; then
    echo "PASS $name" | tee -a out/dl/status.txt
  else
    echo "FAIL $name" | tee -a out/dl/status.txt
    stats > "out/dl/$name-stats.json"
    FAILS=$((FAILS + 1))
  fi
}

# ---- 1. a picture, a carousel of 5, a video with a 302 ----
stop_app
seed_link 20261201-130001-SINGLE1 "https://www.instagram.com/p/SINGLE1/"
seed_link 20261201-130002-CAR5 "https://www.instagram.com/p/CAR5/"
seed_link 20261201-130003-VID302 "https://www.instagram.com/p/VID302/"
seed_link 20261201-130008-GATED1 "https://www.instagram.com/reel/GATED1/?igsh=example"
start_app
check picture-carousel-video-sent --expect SINGLE1:1:uploaded --expect CAR5:5:uploaded --expect VID302:1:uploaded --wait 180
check gated-reel-needs-attention --expect GATED1:1:attention --wait 60
stat_check gated-reel-not-saved-as-picture "s => !s.items.some(i => (i.name || '').includes('GATED1'))"
stat_check carousel-5-on-server "s => { const c = s.items.filter(i => i.group === 'ig:CAR5'); return c.length === 5 && [1,2,3,4,5].every(n => c.some(i => i.index === n && i.count === 5)); }"
stat_check video-302-followed "s => s.items.some(i => i.kind === 'video' && i.size > 100000) && s.counters['vid:redirect'] >= 1 && s.counters['vid:clip'] >= 1"
stat_check single-sent-once "s => s.items.filter(i => (i.name || '').includes('SINGLE1')).length === 1"
curl -s -X POST "$MOCK/__import-all" > out/dl/import1.txt
check picture-carousel-video-in-library --expect SINGLE1:1:done --expect CAR5:5:done --expect VID302:1:done --wait 240
record_state download1

# ---- 2. a share file of 61 MB (2 parts), the app is ended in the middle of the second part ----
stop_app
P0=$(puts)
node scripts/seed-sim-record.mjs "$GROUP_DIR" 20261201-130004-BIGFILE 61000000 "Big 61MB.png" >> out/seed.log 2>&1
start_app
for i in $(seq 1 90); do
  if stats | grep -q '"partstart:2"'; then break; fi
  sleep 2
done
sleep 2
stop_app          # the app ends while part 2 is on its way (the mock holds it for 8 seconds)
sleep 12
start_app
check big-file-uploaded-after-restart --expect "Big 61MB:1:uploaded" --wait 240
sleep 3
stat_check big-file-parts-once "s => s.counters['partstart:1'] === 1 && s.counters['partstart:2'] <= 2 && s.items.filter(i => (i.name || '').includes('Big 61MB')).length === 1"
stats > out/dl/big-stats.json
P1=$(puts); echo "PUT calls for the big file: $((P1 - P0))" | tee -a out/dl/status.txt

# ---- 3. a picture that fails, then "Try again" (Maestro flow try-again.yaml) ----
stop_app
seed_link 20261201-130005-FLAKY1 "https://www.instagram.com/p/FLAKY1/"
start_app
check flaky-needs-attention --expect FLAKY1:1:attention --wait 150
record_state flaky1
maestro --device "$UDID" test --test-output-dir out/screens/maestro-try-again .maestro/try-again.yaml > out/dl/try-again.log 2>&1 || echo "maestro try-again flow failed" | tee -a out/dl/status.txt
check flaky-after-try-again --expect FLAKY1:1:uploaded --wait 180
record_state flaky2

# ---- 4. the app is ended in the middle of a download (a picture that takes 25 seconds) ----
stop_app
P2=$(puts)
seed_link 20261201-130006-SLOW1 "https://www.instagram.com/p/SLOW1/"
start_app
sleep 12
stop_app          # ended while the download runs
sleep 20
start_app
check slow-download-after-restart --expect SLOW1:1:uploaded --wait 240
P3=$(puts); echo "PUT calls for the slow picture: $((P3 - P2))" | tee -a out/dl/status.txt
stat_check slow-sent-once "s => s.items.filter(i => (i.name || '').includes('SLOW1')).length === 1"
record_state slow1

# ---- 5. the network is off (the mock server is down), then on ----
stop_app
pkill -f "scripts/mock-server.ts" || true
sleep 2
seed_link 20261201-130007-NET1 "https://www.instagram.com/p/NET1/"
start_app
sleep 30
check network-off-retries --expect NET1:1:new --wait 5
node scripts/check-queue.mjs "$GROUP_DIR/state" > out/dl/network-off-state.txt 2>&1 || true
nohup node --import tsx scripts/mock-server.ts 47999 > out/mock-server2.log 2>&1 &
sleep 6
check network-on-sent --expect NET1:1:uploaded --wait 300
record_state net1

# ---- 5b. reproduction of the real-iPhone fault: the old way to move a file (JavaScript File.move) ----
stop_app
SEED_SETTINGS='{"legacyMove":true}' SEED_TESTHOST="$MOCK" SEED_LINK="https://www.instagram.com/p/LEG1/" node scripts/seed-sim-record.mjs "$GROUP_DIR" 20261201-130008-LEG1 >> out/seed.log 2>&1
start_app
if node scripts/check-queue.mjs "$GROUP_DIR/state" --expect LEG1:1:uploaded --wait 120 > out/dl/legacy-move-repro.txt 2>&1; then
  echo "INFO legacy-move: the old File.move also worked in the simulator (not the cause here)" | tee -a out/dl/status.txt
else
  echo "INFO legacy-move: the old File.move FAILS in the simulator (reproduced, see out/dl/legacy-move-repro.txt)" | tee -a out/dl/status.txt
fi
stop_app
SEED_SETTINGS='{"legacyMove":false}' node scripts/seed-sim-record.mjs "$GROUP_DIR" 20261201-130009-NOP >> out/seed.log 2>&1 || true
rm -rf "$GROUP_DIR/inbox/20261201-130009-NOP"

# ---- 6. real Instagram, small (only when IG_URLS is given: at most 2 posts, 5 seconds apart) ----
if [ -n "${IG_URLS:-}" ]; then
  stop_app
  n=0
  for u in $IG_URLS; do
    n=$((n + 1))
    [ "$n" -gt 2 ] && break
    SEED_TESTHOST="" SEED_LINK="$u" node scripts/seed-sim-record.mjs "$GROUP_DIR" "20261201-13010$n-REALIG$n" >> out/seed.log 2>&1
    sleep 6
  done
  start_app
  sleep 150
  node scripts/check-queue.mjs "$GROUP_DIR/state" > out/dl/real-instagram.txt 2>&1 || true
  cp "$GROUP_DIR/state/queue.v1.json" out/dl/real-instagram-queue.json 2>/dev/null || true
  echo "INFO real-instagram: see out/dl/real-instagram.txt" | tee -a out/dl/status.txt
fi

echo "download tests: $FAILS failed case(s)"
exit "$FAILS"
