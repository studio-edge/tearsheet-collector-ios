// The Share Extension and the Safari extension use the same two Swift files (App Group finder, background kick).
// The canonical copy is in targets/share. This script copies them to targets/safari; the test __tests__/rules.test.ts checks that they are equal.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const f of ['AppGroup.swift', 'BackgroundKick.swift']) {
  fs.copyFileSync(path.join(root, 'targets/share', f), path.join(root, 'targets/safari', f));
  console.log('copied', f);
}
