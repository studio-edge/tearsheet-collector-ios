#!/usr/bin/env bash
# Round 10 (B82): the Instagram sign-in in the simulator, against SYNTHETIC mock pages (scripts/mock-ig-server.ts on 47998)
# and the mock inbox server (47999). No real site. Usage: ci-ig-signin.sh <udid> <app group folder> <bundle id>
# Cases (out/ig/status.txt): offer + sign-in + same share goes on + Save | signed in goes straight to the selection page |
# sign out, next gated share offers the sign-in | session ended | security check shows the visible web view.
# Needs: the app paired with the mock inbox server, the CI simulator build (the test host override is on there only).
set -uo pipefail
UDID="$1"; GROUP_DIR="$2"; BUNDLE="$3"
IGPORT=47998
IG=http://127.0.0.1:$IGPORT
INBOX=http://127.0.0.1:47999
FAILS=0
mkdir -p out/ig out/screens
: > out/ig/status.txt
: > out/ig/flow-times.txt
: > out/ig/group-arrival.txt
export PATH="$PATH:$HOME/.maestro/bin"
DATA="$(xcrun simctl get_app_container "$UDID" "$BUNDLE" data 2>/dev/null)"

nohup node --import tsx scripts/mock-ig-server.ts $IGPORT > out/ig/mock-ig.log 2>&1 &
sleep 4; cat out/ig/mock-ig.log

# one hang of Maestro must not cost the run: every flow gets a time limit (seconds in FLOW_LIMIT, default 300)
run_limited() { # log file, then the command
  local log="$1"; shift
  "$@" > "$log" 2>&1 &
  local pid=$!
  ( sleep "${FLOW_LIMIT:-240}"; kill "$pid" 2>/dev/null && echo "WATCHDOG: flow stopped after ${FLOW_LIMIT:-240} s" >> "$log" ) > /dev/null 2>&1 &
  local wd=$!
  wait "$pid"; local rc=$?
  kill "$wd" 2>/dev/null || true
  return $rc
}
flow_secs() { echo "$1 $2 s" >> out/ig/flow-times.txt; }
stop_app() { xcrun simctl terminate "$UDID" "$BUNDLE" > /dev/null 2>&1 || true; }
inbox_stats() { curl -s "$INBOX/__stats"; }
ig_stats() { curl -s "$IG/__stats"; }
pass() { echo "PASS $1" | tee -a out/ig/status.txt; }
fail() { echo "FAIL $1" | tee -a out/ig/status.txt; FAILS=$((FAILS + 1)); }
now() { python3 -c 'import time;print("%.3f" % time.time())'; }

# one share: seed the record (interactive = the selection page), start the app by the share link, run the flow
share() { # case-name id code flow [path-kind p|reel]
  local name="$1" id="$2" code="$3" flow="$4" kind="${5:-p}"
  stop_app
  SEED_SETTINGS='{"forceBackgroundDownload":false}' SEED_TESTHOST="$IG" SEED_INTERACTIVE=1 SEED_LINK="https://www.instagram.com/$kind/$code/" node scripts/seed-sim-record.mjs "$GROUP_DIR" "$id" >> out/seed.log 2>&1
  local t0; t0="$(now)"
  echo "$name open $t0 $id" >> out/ig/times.txt
  xcrun simctl openurl "$UDID" "tearsheetcollector://share?id=$id&src=photos&host=com.apple.mobileslideshow" > "out/ig/$name-openurl.txt" 2>&1 || true
  local rc=0
  local f0; f0=$(date +%s)
  run_limited "out/ig/maestro-$name.log" maestro --device "$UDID" test --format junit --output "out/ig/maestro-$name.xml" --test-output-dir "out/screens/maestro-$name" ".maestro/$flow" || rc=$?
  flow_secs "$name" $(( $(date +%s) - f0 ))
  tail -12 "out/ig/maestro-$name.log"
  [ "$rc" = "0" ] && pass "flow-$name" || fail "flow-$name"
  cp "$DATA/Documents/crumbs.log" "out/ig/crumbs-$name.log" 2>/dev/null || true
}
share_warm() { # like share, but the app is not ended first
  local name="$1" id="$2" code="$3" flow="$4"
  SEED_SETTINGS='{"forceBackgroundDownload":false}' SEED_TESTHOST="$IG" SEED_INTERACTIVE=1 SEED_LINK="https://www.instagram.com/p/$code/" node scripts/seed-sim-record.mjs "$GROUP_DIR" "$id" >> out/seed.log 2>&1
  echo "$name open $(now) $id" >> out/ig/times.txt
  xcrun simctl openurl "$UDID" "tearsheetcollector://share?id=$id&src=photos&host=com.apple.mobileslideshow" > "out/ig/$name-openurl.txt" 2>&1 || true
  local rc=0
  local f0; f0=$(date +%s)
  run_limited "out/ig/maestro-$name.log" maestro --device "$UDID" test --format junit --output "out/ig/maestro-$name.xml" --test-output-dir "out/screens/maestro-$name" ".maestro/$flow" || rc=$?
  flow_secs "$name" $(( $(date +%s) - f0 ))
  tail -8 "out/ig/maestro-$name.log"
  [ "$rc" = "0" ] && pass "flow-$name" || fail "flow-$name"
  cp "$DATA/Documents/crumbs.log" "out/ig/crumbs-$name.log" 2>/dev/null || true
}
group_count() { # key -> number of items of the group on the mock inbox
  inbox_stats | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).items.filter(i=>i.group===process.argv[1]).length))" "$1"
}
wait_group() { # name key count: poll up to 600 s; one line per group in out/ig/group-arrival.txt
  local name="$1" key="$2" want="$3" code="${2#ig:}" t0 t1 found=0 secs
  t0="$(grep -F "$code" out/ig/times.txt | tail -1 | awk '{print $3}')"
  [ -z "$t0" ] && t0="$(now)"
  for _ in $(seq 1 200); do
    found="$(group_count "$key")"
    if [ "$found" = "$want" ]; then
      t1="$(now)"; secs="$(python3 -c "print('%.1f' % ($t1 - $t0))")"
      echo "$key wanted=$want found=$found seconds_from_share_open_to_last_item=$secs PASS" >> out/ig/group-arrival.txt
      cp "$GROUP_DIR/bg/kick.log" "out/ig/kick-$code.log" 2>/dev/null || true
      pass "$name"; return
    fi
    sleep 3
  done
  t1="$(now)"; secs="$(python3 -c "print('%.1f' % ($t1 - $t0))")"
  echo "$key wanted=$want found=$found seconds_from_share_open_to_last_item=none (timeout after $secs s) FAIL" >> out/ig/group-arrival.txt
  inbox_stats > "out/ig/timeout-$code-inbox.json"
  cp "$GROUP_DIR/state/queue.v1.json" "out/ig/timeout-$code-queue.json" 2>/dev/null || true
  cp "$DATA/Documents/crumbs.log" "out/ig/timeout-$code-crumbs.log" 2>/dev/null || true
  cp "$GROUP_DIR/bg/kick.log" "out/ig/timeout-$code-kick.log" 2>/dev/null || true
  fail "$name (group $key has $found, wanted $want after 600 s)"
}
ig_num() { ig_stats | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s)[process.argv[1]]))" "$1"; }

# the build must be the CI test build (the override is on): the Diagnostics line says so (checked in the flow screenshots too)
# 0. COLD START, NOT signed in, a PUBLIC post that the public methods cannot read (cover only): the public page step gives the media
share public-cold 20261203-140000-PUBV1AAA PUBV1 ig-public.yaml
wait_group public-cold-3-items-on-server ig:PUBV1 3
ig_stats > out/ig/stats-after-public.json
# round 11: requests for the public video post (cover only from method 1): the mock counts the requests of our code (embed, post page by the app) and the page loads by the web view
node -e "const s=require('./out/ig/stats-after-public.json').loads;console.log('PUBV1 requests:',JSON.stringify(Object.fromEntries(Object.entries(s).filter(([k])=>k.includes('PUBV1')))))" | tee -a out/ig/status.txt
# publicPosts counts the page loads of the app fetch (one public method) AND of the web view (the public page step): 2 expected
[ "$(ig_num publicPosts)" -ge "1" ] && [ "$(ig_num posts)" = "0" ] && pass public-step-no-sign-in-no-signed-load || fail "public loads $(ig_num publicPosts), signed loads $(ig_num posts) (wanted at least 1 and 0)"

# 0b. FIRST-TAP CHECK (never signed in): 8 fresh shares, 4 cold starts and 4 warm starts, ONE tap each on "Sign in to Instagram".
: > out/ig/tap-summary.txt
TAP_OK=0; TAP_N=0; OFFER_N=0
for i in 1 2 3 4 5 6 7 8; do
  mode=cold; [ $((i % 2)) = 0 ] && mode=warm
  id="20261203-1500$(printf '%02d' $i)-TAPTRIAL$i"
  if [ "$mode" = "warm" ]; then
    xcrun simctl launch "$UDID" "$BUNDLE" > /dev/null 2>&1; sleep 8
    share_warm "tap$i-$mode" "$id" "GATEDT$i" ig-tap.yaml
  else
    share "tap$i-$mode" "$id" "GATEDT$i" ig-tap.yaml
  fi
  TAP_N=$((TAP_N + 1))
  if grep -q "PASS flow-tap$i-$mode" out/ig/status.txt; then TAP_OK=$((TAP_OK + 1)); res=OPENED; else res=NOT-OPENED; fi
  trial_lines="$(awk -v id="$id" '$0 ~ ("start " id) {on=1} on && /share page: start/ && $0 !~ id {exit} on {print}' "out/ig/crumbs-tap$i-$mode.log" | cut -c1-200)"
  if echo "$trial_lines" | grep -q "offer shown"; then OFFER_N=$((OFFER_N + 1)); fi
  { echo "== trial $i ($mode) $res"; echo "$trial_lines"; } >> out/ig/tap-summary.txt
done
echo "OFFER: $OFFER_N of $TAP_N trials showed the offer" | tee -a out/ig/tap-summary.txt
echo "FIRST-TAP: $TAP_OK of $TAP_N first taps opened the sign-in page" | tee -a out/ig/tap-summary.txt
[ "$TAP_OK" = "$TAP_N" ] && pass first-tap-$TAP_OK-of-$TAP_N || fail "first-tap $TAP_OK of $TAP_N"

# round 12 case 1: a video whose first download the server cuts in the middle completes after the retry
share cut1 20261207-150001-CUTONEAA PUBCUT1 ig-cut1.yaml
wait_group cut1-video-completes-after-retry ig:PUBCUT1 1
CUT1=$(ig_stats | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log((JSON.parse(s).media||{})['/media/cut1.mp4']||0))")
[ "$CUT1" -ge 2 ] && pass cut1-server-served-the-file-again-after-the-cut-$CUT1-requests || fail "cut1: the mock served the file $CUT1 times (wanted at least 2)"

# round 12 case 2: every download is cut: the retry page has the two buttons; after the last try the item needs attention with the reason
share cut2 20261207-150002-CUTTWOAA PUBCUT2 ig-cut2.yaml
CUT2=fail; : > out/ig/cut2-final.txt
for _ in $(seq 1 160); do
  R="$(node -e "
const fs=require('fs');let q;try{q=JSON.parse(fs.readFileSync(process.argv[1]+'/state/queue.v1.json','utf8'));}catch(e){process.exit(1)}
const items=(Array.isArray(q)?q:q.items||[]).filter(i=>(i.recordDir||'').includes('CUTTWO'));
for(const i of items){console.log(JSON.stringify({status:i.status,retries:i.retries,reason:i.reason,errors:(i.history||[]).filter(h=>h.step==='download'&&h.result==='error').map(h=>h.native)}));}
" "$GROUP_DIR" 2>/dev/null)"
  echo "$R" > out/ig/cut2-final.txt
  if echo "$R" | grep -q '"status":"attention"' && echo "$R" | grep -q "failed after 5 tries"; then CUT2=ok; break; fi
  sleep 3
done
[ "$CUT2" = "ok" ] && pass cut2-after-the-last-try-needs-attention-with-the-reason || fail "cut2: the item did not end with attention and the reason (see out/ig/cut2-final.txt)"
cp "$DATA/Documents/crumbs.log" out/ig/crumbs-cut2-end.log 2>/dev/null || true

# 1. not signed in: offer, sign in on the mock page, the same share goes on, Save 3
share offer 20261203-140001-GATED1AA GATED1 ig-offer.yaml
wait_group offer-3-items-on-server ig:GATED1 3
[ "$(ig_num embedWithSession)" = "0" ] && pass public-route-never-sends-the-session || fail "public route sent the session ($(ig_num embedWithSession))"
[ "$(ig_num posts)" = "1" ] && pass one-signed-in-page-load-for-the-share || fail "signed-in page loads: $(ig_num posts) (wanted 1)"

# 2. COLD START, signed in (the app was ended before the link): the hidden web view must be mounted before the reader starts
share cold-signed 20261203-140002-GATED2AA GATED2 ig-signed.yaml
wait_group cold-signed-3-items-on-server ig:GATED2 3
# round 12 case 3: signed in, cover-only video, cold start: the selection page in 4 s or less, no page load without the sign-in for this post
MS=$(grep -h "choose from after" out/ig/crumbs-cold-signed.log | awk '/start 20261203-140002-GATED2AA/ {on=1} END{}' ; awk '/start 20261203-140002-GATED2AA/ {on=1} on && /choose from after/ {print; exit}' out/ig/crumbs-cold-signed.log | sed -E 's/.*after ([0-9]+) ms.*//')
NC=$(ig_stats | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(((JSON.parse(s).byCode||{}).GATED2||{}).nocookie))")
echo "cold-signed: selection page after $MS ms; page loads of /p/GATED2/ without the sign-in: $NC" | tee -a out/ig/status.txt
[ -n "$MS" ] && [ "$MS" -le 4000 ] && pass cold-signed-selection-page-in-4-s-or-less || fail "cold-signed selection page after ${MS:-none} ms (wanted 4000 or less)"
[ "$NC" = "0" ] && pass cold-signed-0-page-loads-without-sign-in || fail "cold-signed: $NC page loads without the sign-in (wanted 0)"
# 2b. WARM START, signed in (the app is open when the link comes)
xcrun simctl launch "$UDID" "$BUNDLE" > /dev/null 2>&1; sleep 8
share_warm warm-signed 20261203-140007-GATED6AA GATED6 ig-signed.yaml
wait_group warm-signed-3-items-on-server ig:GATED6 3

# 3. sign out (native removal + one proof load), the next gated share offers the sign-in
stop_app; xcrun simctl launch "$UDID" "$BUNDLE" > /dev/null 2>&1; sleep 6
rc=0; f0=$(date +%s); run_limited out/ig/maestro-signout.log maestro --device "$UDID" test --test-output-dir out/screens/maestro-signout .maestro/ig-signout.yaml || rc=$?; flow_secs signout $(( $(date +%s) - f0 ))
tail -8 out/ig/maestro-signout.log
[ "$rc" = "0" ] && pass flow-signout || fail flow-signout
share offer-after-signout 20261203-140003-GATED3AA GATED3 ig-offer-cancel.yaml

# 4. session ended at the site: sign in again, then the site ends the session, then a share
share signin-again 20261203-140004-GATED4AA GATED4 ig-offer.yaml
wait_group signin-again-3-items ig:GATED4 3
curl -s -X POST "$IG/__end-session" > /dev/null
share ended 20261203-140005-GATED5AA GATED5 ig-ended.yaml
wait_group ended-then-signed-in-again-3-items ig:GATED5 3

# 5. a security check page: the visible web view shows it
share check 20261203-140006-CHALL001A CHALL001 ig-check.yaml

# the times: from the link to the selection page / the sign-in offer (page clock in the crumbs, time of day UTC)
{ echo "== times (seconds from simctl openurl to the line in the crumbs; the time of day of the crumbs is UTC) =="; cat out/ig/times.txt; grep -h "share page:" out/ig/crumbs-*.log | head -60; } > out/ig/times-summary.txt
python3 - <<'PY' >> out/ig/times-summary.txt || true
import re, datetime
for l in open('out/ig/times.txt'):
    n, _, t0, cid = l.split()
    t0 = float(t0)
    try:
        lines = open(f'out/ig/crumbs-{n}.log').read().splitlines()
    except Exception:
        continue
    day = datetime.datetime.utcfromtimestamp(t0).date()
    started = False
    for l2 in lines:
        m = re.match(r'(\d\d):(\d\d):(\d\d)\.(\d\d\d) \S+ (share page: .*)', l2)
        if not m:
            continue
        if f'start {cid}' in m.group(5):
            started = True
        if not started:
            continue
        if re.search(r'start|choose from|sign-in needed', m.group(5)):
            h, mi, s, ms = map(int, m.groups()[:4])
            t = datetime.datetime(day.year, day.month, day.day, h, mi, s, ms * 1000, tzinfo=datetime.timezone.utc).timestamp()
            print(f'{n}: link tap to "{m.group(5)[:70]}" = {t - t0:.2f} s')
            if re.search(r'choose from|sign-in needed', m.group(5)):
                break
PY

# the speed breakdown: every breadcrumb of a share from the page start to the selection page (reader, web view, waits)
{ echo "== breakdown =="; for c in "public-cold 20261203-140000-PUBV1AAA" "cold-signed 20261203-140002-GATED2AA" "warm-signed 20261203-140007-GATED6AA"; do set -- $c; echo "-- $1"; awk -v id="$2" '$0 ~ ("start " id) {on=1} on {print} on && /choose from|sign-in needed/ {exit}' "out/ig/crumbs-$1.log" | cut -c1-170; done; } > out/ig/breakdown.txt 2>/dev/null || true
cat out/ig/breakdown.txt
cat out/ig/times-summary.txt | tail -20
cp "$GROUP_DIR/state/queue.v1.json" out/ig/queue-after.json 2>/dev/null || true
ig_stats > out/ig/mock-ig-stats.json; inbox_stats > out/ig/inbox-stats.json
exit $FAILS
