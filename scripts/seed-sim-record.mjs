// Writes a share record like the one the Swift extension writes (inbox/<id>/record.json + a file) into an App Group folder.
// The simulator test uses it to run ingest and upload without the share sheet.
//   node scripts/seed-sim-record.mjs <group folder> [id]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const group = process.argv[2];
const id = process.argv[3] ?? '20261201-120000-SEEDSEED';
// optional 4th argument: extra bytes (for a file above 8 MB: the background upload path)
const extra = Number(process.argv[4] ?? 0);
const name = process.argv[5] ?? 'Seed picture.png';
if (!group) {
  console.error('usage: seed-sim-record.mjs <group folder> [id]');
  process.exit(2);
}
// a valid 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
// SEED_TESTHOST=http://127.0.0.1:47999 : the app sends Instagram page requests to the mock server (state/settings.json).
if (process.env.SEED_TESTHOST !== undefined || process.env.SEED_SETTINGS) {
  const sd = join(group, 'state');
  mkdirSync(sd, { recursive: true });
  const f = join(sd, 'settings.json');
  let cur = {};
  if (existsSync(f)) {
    try {
      cur = JSON.parse(readFileSync(f, 'utf8'));
    } catch {
      cur = {};
    }
  }
  const extra = process.env.SEED_SETTINGS ? JSON.parse(process.env.SEED_SETTINGS) : {};
  writeFileSync(f, JSON.stringify({ ...cur, ...(process.env.SEED_TESTHOST !== undefined ? { testHost: process.env.SEED_TESTHOST } : {}), ...extra }));
}
const link = process.env.SEED_LINK;
const dir = join(group, 'inbox', id);
if (link) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'record.json'),
    JSON.stringify({
      id,
      savedAt: new Date().toISOString(),
      extensionBundleId: 'seed',
      appGroup: 'seed',
      mode: 'auto',
      items: [{ index: 0 }],
      attachments: [{ itemIndex: 0, attachmentIndex: 0, kind: 'url', isFileUrl: false, url: link, registeredTypeIdentifiers: ['public.url'] }],
    }, null, 1),
  );
  // round 9: SEED_INTERACTIVE=1 = the flag that the Share Extension writes when it opened the app for the selection page
  if (process.env.SEED_INTERACTIVE) writeFileSync(join(dir, 'interactive.flag'), '1');
  console.log('seeded link record', dir);
  process.exit(0);
}
mkdirSync(dir, { recursive: true });
const BYTES = extra > 0 ? Buffer.concat([PNG, Buffer.alloc(extra, 7)]) : PNG;
writeFileSync(join(dir, 'file-1.png'), BYTES);
const record = {
  id,
  savedAt: new Date().toISOString(),
  extensionBundleId: 'seed',
  appGroup: 'seed',
  mode: 'details',
  details: { tags: ['SeedTag'], rating: 3, notes: 'seeded by the simulator test' },
  items: [{ index: 0 }],
  attachments: [
    {
      itemIndex: 0,
      attachmentIndex: 0,
      kind: 'file',
      registeredTypeIdentifiers: ['public.png'],
      loadedTypeIdentifier: 'public.png',
      file: { name: 'file-1.png', originalName: name, size: BYTES.length },
    },
  ],
};
writeFileSync(join(dir, 'record.json'), JSON.stringify(record, null, 1));
console.log('seeded', dir);
