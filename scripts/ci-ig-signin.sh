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
  SEED_SETTINGS="{\"forceBackgroundDownload\":false,\"legacyGrid\":${LEGACY:-false},\"testMaxBytes\":${MAXB:-0}}" SEED_TESTHOST="$IG" SEED_INTERACTIVE=1 SEED_LINK="https://www.instagram.com/$kind/$code/${QS:-}" node scripts/seed-sim-record.mjs "$GROUP_DIR" "$id" >> out/seed.log 2>&1
  local t0; t0="$(now)"
  echo "$name open $t0 $id" >> out/ig/times.txt
  xcrun simctl openurl "$UDID" "tearsheetcollector://share?id=$id&src=photos&host=com.apple.mobileslideshow" > "out/ig/$name-openurl.txt" 2>&1 || true
  local rc=0
  local f0; f0=$(date +%s)
  run_limited "out/ig/maestro-$name.log" maestro --device "$UDID" test --format junit --output "out/ig/maestro-$name.xml" --test-output-dir "out/screens/maestro-$name" ".maestro/$flow" || rc=$?
  flow_secs "$name" $(( $(date +%s) - f0 ))
  tail -12 "out/ig/maestro-$name.log"
  if [ -n "${INFO_ONLY:-}" ]; then echo "INFO $name: flow exit $rc (0 = the fault was reproduced)" | tee -a out/ig/status.txt; else [ "$rc" = "0" ] && pass "flow-$name" || fail "flow-$name"; fi
  cp "$DATA/Documents/crumbs.log" "out/ig/crumbs-$name.log" 2>/dev/null || true
  tapinfo "$name" "$id"
}
tapinfo() { # name id: INFO line with the number of touches on the button bar and of Save crumbs of this share (taps that one flow needed)
  node -e "
const fs=require('fs');const NL=String.fromCharCode(10);
const L=fs.readFileSync('out/ig/crumbs-$1.log','utf8').split(NL);
let i=-1;L.forEach((l,k)=>{if(l.includes('share page: start $2'))i=k;});
const b=i<0?[]:L.slice(i);
const n=re=>b.filter(l=>re.test(l)).length;
console.log('INFO tapinfo $1: touches '+n(/touch on the button bar, start/)+', ends '+n(/button bar, end/)+', cancelled '+n(/CANCELLED/)+', Save crumbs '+n(/share page: Save \d+ after/)+', sign-in presses '+n(/sign-in press in/)+', sign-in taps '+n(/sign-in tapped/)+', Save by press '+n(/Save by press/)+', Save by cancelled short touch '+n(/Save by cancelled short touch/)+', cancelled touches ignored '+n(/cancelled touch ignored/));
// tries per control = number of Maestro tap commands on it in this flow (a re-tap = more than 1)
let ml='';try{ml=fs.readFileSync('out/ig/maestro-$1.log','utf8');}catch(e){}
const c=x=>(ml.match(new RegExp('Tap on '+String.fromCharCode(34)+x+String.fromCharCode(34),'g'))||[]).length;
console.log('INFO tries $1: Settings '+c('Settings')+', Sign in to Instagram '+c('Sign in to Instagram')+', Log in '+c('Log in')+', Done '+c('Done')+', Save '+c('Save [0-9]')+' (a control with more than 1 was tapped again)');
" | tee -a out/ig/status.txt
  echo "INFO login requests of the mock sign-in after $1: $(ig_stats | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log('GET '+(j.loginGets||0)+', POST '+(j.loginPosts||0))})")" | tee -a out/ig/status.txt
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
  tapinfo "$name" "$id"
}
group_count() { # key -> number of items of the group on the mock inbox
  inbox_stats | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).items.filter(i=>i.group===process.argv[1]||(!i.group&&(i.name||'').includes(process.argv[1].replace('ig:','')))).length))" "$1"
}
wait_group() { # name key count: poll up to 600 s; one line per group in out/ig/group-arrival.txt
  local name="$1" key="$2" want="$3" code="${2#ig:}" t0 t1 found=0 secs
  t0="$(grep -F "$code" out/ig/times.txt | tail -1 | awk '{print $3}')"
  [ -z "$t0" ] && t0="$(now)"
  for _ in $(seq 1 100); do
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
  fail "$name (group $key has $found, wanted $want after 300 s)"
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
ig_stats > out/ig/cut-mock-ig.json; inbox_stats > out/ig/cut-inbox.json
node -e "
const ig=require('./out/ig/cut-mock-ig.json'), ib=require('./out/ig/cut-inbox.json');
const log=ig.mediaLog.filter(m=>m.path==='/media/cut1.mp4');
const item=ib.items.filter(i=>(i.name||'').includes('PUBCUT1'));
const lines=['cut1 requests for the file: '+log.length+' '+JSON.stringify(log),'cut1 items on the mock inbox: '+JSON.stringify(item.map(i=>({name:i.name,size:i.size,status:i.status})))];
const ok=log.length>=2 && log[0].cut===true && log.some((m,k)=>k>0&&m.cut===false) && item.length===1 && item[0].size===3000028;
lines.push('cut1 verdict: '+(ok?'PASS':'FAIL'));
console.log(lines.join(String.fromCharCode(10))); process.exitCode=ok?0:1" | tee out/ig/cut1-proof.txt && pass cut1-first-download-cut-then-whole-file-on-the-mock-inbox || fail "cut1 proof (see out/ig/cut1-proof.txt)"

# round 12 case 2: every download of the best variant is cut: the retry page has the two buttons (flow), the lower variant is tried after the third failure, the item is saved from it
share cut2 20261207-150002-CUTTWOAA PUBCUT2 ig-cut2.yaml
CUT2=fail
for _ in $(seq 1 100); do
  inbox_stats > out/ig/cut2-inbox.json
  if node -e "const ib=require('./out/ig/cut2-inbox.json');process.exit(ib.items.some(i=>(i.name||'').includes('PUBCUT2')&&i.size>0)?0:1)"; then CUT2=ok; break; fi
  sleep 3
done
ig_stats > out/ig/cut2-mock-ig.json
cp "$GROUP_DIR/state/queue.v1.json" out/ig/cut2-queue.json 2>/dev/null || true
cp "$DATA/Documents/crumbs.log" out/ig/crumbs-cut2-end.log 2>/dev/null || true
node -e "
const ig=require('./out/ig/cut2-mock-ig.json'), ib=require('./out/ig/cut2-inbox.json');
const best=ig.mediaLog.filter(m=>m.path==='/media/cut2.mp4'), low=ig.mediaLog.filter(m=>m.path==='/media/cut2-low.mp4');
const item=ib.items.filter(i=>(i.name||'').includes('PUBCUT2'));
let q={items:[]};try{q=require('./out/ig/cut2-queue.json')}catch(e){}
const items=(Array.isArray(q)?q:q.items||[]).filter(i=>(i.recordDir||'').includes('CUTTWO'));
const hist=items.flatMap(i=>(i.history||[]).filter(h=>h.step==='download').map(h=>h.result+' '+(h.native||'')));
const lines=['cut2 requests for the best variant (all cut): '+best.length,'cut2 requests for the lower variant: '+low.length,'cut2 download history of the app: '+JSON.stringify(hist),'cut2 items on the mock inbox: '+JSON.stringify(item.map(i=>({name:i.name,size:i.size,status:i.status})))];
const ok=best.length>=3 && best.every(m=>m.cut) && low.length>=1 && item.length===1 && item[0].size>0;
lines.push('cut2 verdict: '+(ok?'PASS':'FAIL'));
console.log(lines.join(String.fromCharCode(10))); process.exitCode=ok?0:1" | tee out/ig/cut2-proof.txt && pass cut2-lower-variant-after-the-third-failure-and-saved || fail "cut2 proof (see out/ig/cut2-proof.txt)"

# round 13: the selection grid. Carousels of 6 and 9 slides, pictures and videos mixed, shared from the LAST slide (as on his phone);
# (A) normal thumbnails, (B) some thumbnails after 5 s, (C) some thumbnails refused 3 times. Every badge exists, Save N gives N items.
grid_case() { # name code n flow [img_index, default n]
  QS="?img_index=${5:-$3}" share "$1" "20261208-1500${GRIDNO:-00}-$2" "$2" "$4"
  wait_group "$1-$3-items-on-server" "ig:$2" "$3"
  grep -h "share page: tiles\|share page: thumb" "out/ig/crumbs-$1.log" | awk '/tiles slides/ {last=$0} {print} END{}' > "out/ig/grid-$1-crumbs.txt" 2>/dev/null || true
}
# the fault of build-15 and build-16 on the same binary (test-only switch): informational
LEGACY=true INFO_ONLY=1 QS="?img_index=6" share grid6-legacy 20261208-150099-PUBGR6L PUBGR6L ig-grid6-legacy.yaml
GRIDNO=01 grid_case grid6a PUBGR6A 6 ig-grid6.yaml
GRIDNO=02 grid_case grid6b PUBGR6B 6 ig-grid6.yaml
GRIDNO=03 grid_case grid6c PUBGR6C 6 ig-grid6.yaml
GRIDNO=04 grid_case grid9a PUBGR9A 9 ig-grid9.yaml
GRIDNO=05 grid_case grid9b PUBGR9B 9 ig-grid9.yaml
GRIDNO=06 grid_case grid9c PUBGR9C 9 ig-grid9.yaml
GRIDNO=07 grid_case grid6m PUBGR6M 6 ig-grid6.yaml 3
GRIDNO=08 grid_case grid9m PUBGR9M 9 ig-grid9.yaml 5

# round 13 case B: the create call of the last slide comes after 6 s; the page must hand over ALL uploads before it opens the source app
GRIDNO=09 grid_case grid6d PUBGR6D 6 ig-grid6.yaml 6
cp "$GROUP_DIR/bg/kick.log" out/ig/kick-grid6d.log 2>/dev/null || true
# proof from the page crumbs (the last "waiting for the hand-over" and the next "handed over") and the kick log (the last "return: plan" line)
node -e "
const fs=require('fs');const NL=String.fromCharCode(10);
const cr=fs.readFileSync('out/ig/crumbs-grid6d.log','utf8').split(NL);
const kick=fs.readFileSync('out/ig/kick-grid6d.log','utf8').split(NL);
const ms=l=>{const m=/^(\d\d):(\d\d):(\d\d)\.(\d+)/.exec(l);return m?((+m[1]*60+ +m[2])*60+ +m[3])*1000+ +m[4]:null;};
let w=-1;cr.forEach((l,i)=>{if(/files on the phone after .* waiting for the hand-over/.test(l))w=i;});
const h=w<0?-1:cr.findIndex((l,i)=>i>w&&/files on the phone and handed over/.test(l));
const wait=(w>=0&&h>=0)?ms(cr[h])-ms(cr[w]):null;
const ret=kick.filter(l=>/return: plan/.test(l)).pop();
const retSec=ret?ret.slice(11,19):null;
const handSec=h>=0?cr[h].slice(0,8):null;
const ok=wait!==null&&wait>=5000&&retSec!==null&&handSec!==null&&retSec>=handSec;
const out=['page waited for the hand-over: '+wait+' ms (the mock holds the last create call for 6000 ms)','handed over at '+handSec+', return plan at '+retSec,'handover verdict: '+(ok?'PASS':'FAIL')];
console.log(out.join(NL));
process.exitCode=ok?0:1" | tee out/ig/handover-proof.txt && pass all-uploads-handed-over-before-the-return || fail "hand-over proof (see out/ig/handover-proof.txt)"

# round 13 case C: a video whose best variant is over the (test) limit of the inbox
cap_item() { node -e "const ib=require('./out/ig/cap-inbox.json');process.exit(ib.items.some(i=>(i.name||'').includes('$1')&&i.size===40028)?0:1)"; }
for CAP in 1 2; do
  MAXB=2000000 share cap$CAP 20261208-15000$CAP-PUBCAP$CAP PUBCAP$CAP ig-cap.yaml
  CAPOK=fail
  for _ in $(seq 1 100); do inbox_stats > out/ig/cap-inbox.json; if cap_item PUBCAP$CAP; then CAPOK=ok; break; fi; sleep 3; done
  ig_stats > out/ig/cap$CAP-mock-ig.json; inbox_stats > out/ig/cap$CAP-inbox.json
  cp "$GROUP_DIR/state/queue.v1.json" out/ig/cap$CAP-queue.json 2>/dev/null || true
  node -e "
const ig=require('./out/ig/cap$CAP-mock-ig.json'), ib=require('./out/ig/cap$CAP-inbox.json');
let q={items:[]};try{q=require('./out/ig/cap$CAP-queue.json')}catch(e){}
const log=ig.mediaLog.filter(m=>m.path.startsWith('/media/cap$CAP'));
const items=(Array.isArray(q)?q:q.items||[]).filter(i=>(i.recordDir||'').includes('PUBCAP$CAP'));
const hist=items.flatMap(i=>(i.history||[]).filter(h=>h.step==='variant').map(h=>h.result+' '+(h.native||'')));
const item=ib.items.filter(i=>(i.name||'').includes('PUBCAP$CAP'));
const head=log.filter(m=>m.method==='HEAD').length, getBig=log.filter(m=>m.path==='/media/cap$CAP.mp4'&&m.method==='GET').length, getLow=log.filter(m=>m.path==='/media/cap$CAP-low.mp4').length;
const out=['cap$CAP head requests for the big variant: '+head,'cap$CAP downloads of the big variant: '+getBig,'cap$CAP downloads of the lower variant: '+getLow,'cap$CAP inbox refusals (413): '+((ib.counters||{}).toolarge||0),'cap$CAP history: '+JSON.stringify(hist),'cap$CAP items on the mock inbox: '+JSON.stringify(item.map(i=>({name:i.name,size:i.size,status:i.status})))];
const known=$CAP===1;
const ok=item.length===1&&item[0].size===40028&&head===1&&hist.length>=1&&getLow>=1&&(known?getBig===0:(getBig===1&&((ib.counters||{}).toolarge||0)>=1));
out.push('cap$CAP verdict: '+(ok?'PASS':'FAIL'));
console.log(out.join(String.fromCharCode(10)));
process.exitCode=ok?0:1" | tee out/ig/cap$CAP-proof.txt && pass cap$CAP-lower-variant-under-the-limit-saved || fail "cap$CAP proof (see out/ig/cap$CAP-proof.txt)"
done

# 1. not signed in: offer, sign in on the mock page, the same share goes on, Save 3
share offer 20261203-140001-GATED1AA GATED1 ig-offer.yaml
wait_group offer-3-items-on-server ig:GATED1 3
[ "$(ig_num embedWithSession)" = "0" ] && pass public-route-never-sends-the-session || fail "public route sent the session ($(ig_num embedWithSession))"
[ "$(ig_num posts)" = "1" ] && pass one-signed-in-page-load-for-the-share || fail "signed-in page loads: $(ig_num posts) (wanted 1)"

# 2. COLD START, signed in (the app was ended before the link): the hidden web view must be mounted before the reader starts
share cold-signed 20261203-140002-GATED2AA GATED2 ig-signed.yaml
wait_group cold-signed-3-items-on-server ig:GATED2 3
# round 12 case 3: signed in, cover-only video, cold start: the selection page in 4 s or less, no page load without the sign-in for this post
MS=$(awk '/start 20261203-140002-GATED2AA/ {on=1} on && /choose from after/ {match($0, /after [0-9]+ ms/); print substr($0, RSTART+6, RLENGTH-9); exit}' out/ig/crumbs-cold-signed.log)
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
echo "INFO tries signout: Settings tapped $(grep -c 'Tap on "Settings"' out/ig/maestro-signout.log) time(s), Sign out tapped $(grep -c 'Tap on "Sign out"' out/ig/maestro-signout.log) time(s)" | tee -a out/ig/status.txt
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
