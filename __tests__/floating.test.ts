// expo-file-system 58: File.move, File.copy and File.write return Promises (the sync forms are moveSync, copySync, writeSync).
// A call without await makes the next line run before the file exists (the likely cause of "The saved file is missing
// on the phone" on a real iPhone). This test fails when such a call is not awaited or returned.
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(__dirname, '..', 'src');

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('floating promises of expo-file-system', () => {
  it('every .move( .copy( .write( call is awaited, returned or passed on', () => {
    const bad: string[] = [];
    for (const f of walk(root)) {
      fs.readFileSync(f, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (!/\.(move|copy|write|upload)\(/.test(line)) return;
          if (/StyleSheet|\.fs\.|this\.fs\b/.test(line)) return;
          if (/await |return |=>/.test(line)) return;
          bad.push(`${path.relative(root, f)}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(bad).toEqual([]);
  });
});
