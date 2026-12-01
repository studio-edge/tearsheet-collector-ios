// Compares the contract fixtures of this repo with the server repo (byte for byte).
//   node scripts/check-fixtures.mjs [server fixtures folder]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const mine = join(import.meta.dirname, '..', '__tests__', 'fixtures', 'inbox');
const theirs = process.argv[2] ?? join(import.meta.dirname, '..', '..', 'tearsheet-inbox', 'tests', 'fixtures', 'inbox');
let bad = 0;
const names = readdirSync(theirs).filter((n) => n.endsWith('.json'));
for (const n of names) {
  let a;
  try {
    a = readFileSync(join(mine, n));
  } catch {
    console.log('MISSING', n);
    bad++;
    continue;
  }
  const b = readFileSync(join(theirs, n));
  if (Buffer.compare(a, b) !== 0) {
    console.log('DIFFERENT', n);
    bad++;
  }
}
console.log(`${names.length - bad} of ${names.length} fixture files are byte-equal`);
process.exit(bad ? 1 : 0);
