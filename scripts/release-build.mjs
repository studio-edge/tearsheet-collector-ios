#!/usr/bin/env node
// Two steps for a numbered pre-release of the unsigned .ipa.
//   node scripts/release-build.mjs prepare
//       Finds the next number n from the GitHub releases (build-<n>), writes src/buildInfo.ts and
//       the iOS buildNumber in app.json. Then commit with [mac] in the message and push.
//   node scripts/release-build.mjs publish <run-id> <notes-file>
//       Downloads the artifact "ipa" of the run, runs scripts/check_ipa.py, and only if all
//       checks pass creates the pre-release build-<n> with the asset TEARSHEET-Collector-unsigned.ipa.
// Needs: gh (signed in), python (py or python3).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// The runs and artifacts are in the PUBLIC repository; the checked .ipa is published in the PRIVATE repository
// (the download place of the owner). The artifacts are deleted from GitHub right after the download.
const REPO = 'studio-edge/tearsheet-ios'; // releases
const RUN_REPO = 'studio-edge/tearsheet-collector-ios'; // runs and artifacts

function gh(args) {
  return execFileSync('gh', args, { cwd: root, encoding: 'utf8' });
}

function nextNumber() {
  let tags = [];
  try {
    tags = JSON.parse(gh(['release', 'list', '--repo', REPO, '--limit', '200', '--json', 'tagName']))
      .map((r) => r.tagName);
  } catch {
    tags = [];
  }
  const nums = tags.map((t) => /^build-(\d+)$/.exec(t)).filter(Boolean).map((m) => Number(m[1]));
  return (nums.length ? Math.max(...nums) : 0) + 1;
}

function currentBuild() {
  const text = readFileSync(join(root, 'src/buildInfo.ts'), 'utf8');
  return /build-(\d+)/.exec(text)?.[1];
}

const [, , cmd, a, b] = process.argv;

if (cmd === 'prepare') {
  const n = nextNumber();
  writeFileSync(
    join(root, 'src/buildInfo.ts'),
    `// Rewritten by scripts/release-build.mjs before each cloud build.\nexport const BUILD_TAG = 'build-${n}';\n`,
  );
  const appJsonPath = join(root, 'app.json');
  const app = JSON.parse(readFileSync(appJsonPath, 'utf8'));
  app.expo.ios.buildNumber = String(n);
  writeFileSync(appJsonPath, JSON.stringify(app, null, 2) + '\n');
  console.log(`prepared build-${n}`);
} else if (cmd === 'publish') {
  const runId = a;
  const notes = b;
  if (!runId || !notes) throw new Error('usage: publish <run-id> <notes-file>');
  const n = currentBuild();
  const tag = `build-${n}`;
  const dir = join(root, 'dist', 'ci', String(runId));
  mkdirSync(dir, { recursive: true });
  const ipa = join(dir, 'ipa', 'TEARSHEET-Collector-unsigned.ipa');
  if (!existsSync(ipa)) {
    // not fetched yet: node scripts/ci-fetch.mjs <run id> ipa downloads it and deletes the artifact on GitHub
    rmSync(join(dir, 'ipa'), { recursive: true, force: true });
    gh(['run', 'download', String(runId), '--repo', RUN_REPO, '--name', 'ipa', '--dir', join(dir, 'ipa')]);
  }
  if (!existsSync(ipa)) throw new Error('no .ipa in the artifact');
  const report = join(dir, 'ipa-check.json');
  let r = spawnSync('py', [join(root, 'scripts/check_ipa.py'), ipa, report], { cwd: root, encoding: 'utf8' });
  if (r.error) r = spawnSync('python3', [join(root, 'scripts/check_ipa.py'), ipa, report], { cwd: root, encoding: 'utf8' });
  console.log(r.stdout);
  if (r.status !== 0) {
    console.error('check_ipa.py failed: no release made');
    process.exit(1);
  }
  gh(['release', 'create', tag, '--repo', REPO, '--prerelease', '--title', tag, '--notes-file', resolve(notes), ipa]);
  console.log(`released ${tag}: https://github.com/${REPO}/releases/tag/${tag}`);
} else {
  console.error('usage: prepare | publish <run-id> <notes-file>');
  process.exit(2);
}
