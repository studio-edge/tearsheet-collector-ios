import fs from 'node:fs';
import path from 'node:path';

const root = path.join(__dirname, '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'ios' || e.name === 'dist' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

describe('function-first rule (J18) and run-time ids (J15)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const deps = Object.keys({ ...pkg.dependencies });

  it('no font, icon pack, animation library or design kit in the dependencies', () => {
    const banned = /(font|icon|vector-icons|reanimated|lottie|moti|native-base|paper|elements|ui-kitten|tamagui|gluestack|nativewind|skia|linear-gradient|blur|svg)/i;
    expect(deps.filter((d) => banned.test(d))).toEqual([]);
  });

  it('no bundle id or App Group id is written in the code (only in app.json)', () => {
    const files = [...walk(path.join(root, 'src')), ...walk(path.join(root, 'targets')), path.join(root, 'App.tsx')];
    const hits = files.filter((f) => /net\.studioedge\.tearsheet|group\.net\.studioedge/.test(fs.readFileSync(f, 'utf8')));
    expect(hits.map((h) => path.relative(root, h))).toEqual([]);
  });

  it('no Hive name in code or screens', () => {
    const files = [...walk(path.join(root, 'src')), ...walk(path.join(root, 'targets')), path.join(root, 'App.tsx')];
    const hits = files.filter((f) => /\bhive\b/i.test(fs.readFileSync(f, 'utf8')));
    expect(hits.map((h) => path.relative(root, h))).toEqual([]);
  });

  it('the extensions have no network code except the one background kick, and no React Native', () => {
    for (const t of ['share', 'safari']) {
      const files = walk(path.join(root, 'targets', t)).filter((f) => f.endsWith('.swift'));
      const withNet = files.filter((f) => /URLSession/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.basename(f));
      expect(withNet).toEqual(['BackgroundKick.swift']);
      expect(files.map((f) => fs.readFileSync(f, 'utf8')).join('\n')).not.toMatch(/import React|import Expo/);
    }
  });

  it('the two extensions use the same copy of AppGroup.swift and BackgroundKick.swift (scripts/sync-shared-swift.mjs)', () => {
    for (const f of ['AppGroup.swift', 'BackgroundKick.swift']) {
      expect(fs.readFileSync(path.join(root, 'targets/safari', f), 'utf8')).toBe(fs.readFileSync(path.join(root, 'targets/share', f), 'utf8'));
    }
  });

  it('the extension kick has no upload and no link work (a GET with no body, one task)', () => {
    const kick = fs.readFileSync(path.join(root, 'targets/share/BackgroundKick.swift'), 'utf8');
    expect(kick).not.toMatch(/uploadTask|httpBody|PUT|POST/);
  });

  it('no secret-looking token in the repository sources', () => {
    const files = [...walk(path.join(root, 'src')), ...walk(path.join(root, 'scripts')), ...walk(path.join(root, 'targets'))];
    const hits = files.filter((f) => /tsp1_[A-Za-z0-9_-]{43}/.test(fs.readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
});
