// Reads the queue state of the app (after a simulator test) and checks expectations.
//   node scripts/check-queue.mjs <state folder> --expect CAR5:5:done [--expect NAME:COUNT:PHASE] [--wait 120]
// An item belongs to NAME when its name or its group key contains NAME. PHASE is a queue phase (new, prepared, created,
// uploaded, done). With --wait N the script reads the file again every 3 seconds for up to N seconds, until all hold.
// Prints one line for each item (name, phase, status, reason, group) and the last history lines of every item that is not
// in the wanted phase. Exit 0 when every expectation holds.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const dir = args[0];
const expects = [];
let wait = 0;
for (let i = 1; i < args.length; i++) {
  if (args[i] === '--expect') {
    const [name, count, phase] = args[++i].split(':');
    expects.push({ name, count: Number(count), phase });
  } else if (args[i] === '--wait') wait = Number(args[++i]);
}

function load() {
  for (const f of ['queue.v1.json', 'queue.v1.json.bak']) {
    const p = join(dir, f);
    if (!existsSync(p)) continue;
    try {
      return JSON.parse(readFileSync(p, 'utf8'));
    } catch {
      /* try the next copy */
    }
  }
  return [];
}

const nameOf = (it) => it.meta?.name ?? it.pending?.name ?? '';
const groupOf = (it) => it.meta?.group?.key ?? it.pending?.group?.key ?? '';
const matches = (it, name) => nameOf(it).includes(name) || groupOf(it).includes(name) || (it.linkUrl ?? '').includes(name);

function evaluate(q) {
  return expects.map((e) => {
    const list = q.filter((it) => matches(it, e.name));
    const good = list.filter((it) => (e.phase === 'attention' ? it.status === 'attention' : e.phase === 'retry' ? it.status === 'retry' : it.phase === e.phase || (e.phase === 'uploaded' && it.phase === 'done')));
    return { ...e, found: list.length, good: good.length, ok: list.length === e.count && good.length === e.count };
  });
}

const t0 = Date.now();
let q = load();
let res = evaluate(q);
while (wait > 0 && !res.every((r) => r.ok) && (Date.now() - t0) / 1000 < wait) {
  await new Promise((r) => setTimeout(r, 3000));
  q = load();
  res = evaluate(q);
}

for (const it of q) {
  console.log(`${(nameOf(it) || it.id.slice(0, 8)).padEnd(34)} phase=${it.phase} status=${it.status} ${it.reason ? 'reason=' + it.reason.slice(0, 80) : ''} ${groupOf(it)}${it.meta?.group ? ' ' + it.meta.group.index + '/' + it.meta.group.count : ''}`);
}
let fail = false;
for (const r of res) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}: wanted ${r.count} in phase ${r.phase}, found ${r.found}, in phase ${r.good}`);
  if (!r.ok) fail = true;
}
if (fail) {
  for (const it of q) {
    if (!expects.some((e) => matches(it, e.name))) continue;
    if (expects.some((e) => matches(it, e.name) && (it.phase === e.phase || it.phase === 'done') && it.status !== 'attention')) continue;
    console.log(`-- history of ${nameOf(it) || it.id.slice(0, 8)}`);
    for (const h of (it.history ?? []).slice(-12)) console.log(`   ${new Date(h.t).toISOString().slice(11, 19)} ${h.step}: ${h.result}${h.http ? ' HTTP ' + h.http : ''}${h.bytes ? ' ' + h.bytes + 'B' : ''}${h.exists === undefined ? '' : ' exists=' + h.exists}${h.error ? ' ERR ' + h.error : ''}${h.native ? ' native=' + h.native : ''}${h.path ? ' path=' + h.path.split('/').slice(-2).join('/') : ''}`);
  }
}
process.exit(fail ? 1 : 0);
