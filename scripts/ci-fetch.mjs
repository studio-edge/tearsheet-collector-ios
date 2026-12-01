// Downloads the artifacts of a run of the public repository into dist/ci/<run id>/ and then deletes them on GitHub.
//   node scripts/ci-fetch.mjs <run id> [ipa|logs|all]
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'studio-edge/tearsheet-collector-ios';
const [, , runId, what = 'all'] = process.argv;
if (!runId) throw new Error('usage: ci-fetch.mjs <run id> [ipa|logs|all]');
const gh = (args) => execFileSync('gh', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const list = JSON.parse(gh(['api', `repos/${REPO}/actions/runs/${runId}/artifacts`])).artifacts;
const dir = join(root, 'dist', 'ci', String(runId));
mkdirSync(dir, { recursive: true });
for (const a of list) {
  const want = what === 'all' || (what === 'ipa' && a.name === 'ipa') || (what === 'logs' && a.name === 'simulator-and-logs');
  if (!want) continue;
  const sub = a.name === 'ipa' ? 'ipa' : 'sim';
  gh(['run', 'download', String(runId), '--repo', REPO, '--name', a.name, '--dir', join(dir, sub)]);
  console.log('downloaded', a.name, a.size_in_bytes);
  gh(['api', '-X', 'DELETE', `repos/${REPO}/actions/artifacts/${a.id}`]);
  console.log('deleted on GitHub', a.name);
}
