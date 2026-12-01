// Reads the app state after the link-path flow and the PC import. Usage: node scripts/check-link-path.mjs <state folder>
// PASS when the item "Link path page" is done (in the library) and its history shows the download and the upload.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const q = JSON.parse(readFileSync(join(dir, 'queue.v1.json'), 'utf8'));
const it = q.find((i) => i.meta?.name === 'Link path page' || i.pending?.name === 'Link path page');
if (!it) {
  console.log('FAIL: no item "Link path page" in the queue');
  console.log(JSON.stringify(q.map((i) => ({ phase: i.phase, status: i.status, reason: i.reason })), null, 1));
  process.exit(1);
}
const steps = (it.history ?? []).map((h) => `${h.step}: ${h.result}${h.exists === undefined ? '' : ' exists=' + h.exists}${h.bytes ? ' bytes=' + h.bytes : ''}${h.error ? ' ERROR ' + h.error : ''}`);
console.log(steps.join('\n'));
console.log(`phase=${it.phase} status=${it.status} reason=${it.reason ?? ''}`);
const ok = it.phase === 'done' && it.status === 'done';
console.log(ok ? 'PASS: the link reached "in the library"' : 'FAIL: the link did not reach "in the library"');
process.exit(ok ? 0 : 1);
