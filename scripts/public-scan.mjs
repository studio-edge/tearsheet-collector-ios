// Scans a folder (default: the tracked files of this repository) before it goes public. Exit 1 on any hit.
//   node scripts/public-scan.mjs [folder]
// Rules: no e-mail address except test domains, no first name of the owner, no Apple team code, no Windows user path,
// no token pattern, no Instagram CDN address (fbcdn, cdninstagram), no file from dist/ or node_modules/.
// The forbidden words are written in pieces so that this file does not contain them itself.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const piece = (...p) => p.join('');
const NAMES = [piece('srin', 'ath'), piece('studioedge', '.net')];
const TEAM_CODES = [piece('989HZV', '6U8F')];
const OK_EMAIL = /(\.test|\.example|example\.(com|org|net)|users\.noreply\.github\.com|noreply@anthropic\.com|\.invalid|\.localhost)$/i;

function files() {
  if (existsSync(join(root, '.git'))) {
    return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  }
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (e === '.git') continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else out.push(relative(root, p).split(sep).join('/'));
    }
  };
  walk(root);
  return out;
}

const hits = [];
const hit = (file, line, rule, text) => hits.push(`${file}:${line} [${rule}] ${text.trim().slice(0, 100)}`);

for (const f of files()) {
  if (/^(dist|node_modules)\//.test(f)) {
    hit(f, 0, 'forbidden folder', f);
    continue;
  }
  const p = join(root, f);
  let buf;
  try {
    buf = readFileSync(p);
  } catch {
    continue;
  }
  if (buf.includes(0)) continue; // binary (png, ipa ...)
  const lines = buf.toString('utf8').split('\n');
  lines.forEach((text, i) => {
    const n = i + 1;
    const lower = text.toLowerCase();
    for (const w of NAMES) if (lower.includes(w)) hit(f, n, 'name', text);
    for (const c of TEAM_CODES) if (text.includes(c)) hit(f, n, 'team code', text);
    if (/[A-Za-z]:\\Users\\/.test(text) || /\/Users\/(?!runner\b)[A-Za-z0-9_.-]+\//.test(text) || /\/home\/(?!runner\b)[a-z0-9_-]+\//.test(text)) hit(f, n, 'personal path', text);
    if (/-----BEGIN [A-Z ]*PRIVATE KEY/.test(text) || /gh[pousr]_[A-Za-z0-9]{30,}/.test(text) || /github_pat_[A-Za-z0-9_]{20,}/.test(text) || /AKIA[0-9A-Z]{16}/.test(text)) hit(f, n, 'secret', text);
    for (const m of text.matchAll(/tsp1_[A-Za-z0-9_-]{43}/g)) {
      if (new Set(m[0].slice(5)).size > 6) hit(f, n, 'token shape', m[0].slice(0, 12) + '...');
    }
    if (/https?:\/\/[^\s"'<>]*(fbcdn|cdninstagram)/i.test(text)) hit(f, n, 'instagram cdn address', text);
    // round 10: a session value of a web site (an Instagram cookie with a real-looking value)
    if (/\b(sessionid|csrftoken|ds_user_id|ig_did|mid|rur)=[A-Za-z0-9%_.:-]{8,}/i.test(text) && !/mocksession|mock-|value/i.test(text)) hit(f, n, 'session value', text);
    if (/["'](sessionid|csrftoken|ds_user_id)["']\s*[:=]\s*["'][A-Za-z0-9%_.:-]{12,}["']/i.test(text) && !/mock|value/i.test(text)) hit(f, n, 'session value', text);
    if (f !== 'package-lock.json') {
      for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g)) {
        const domain = m[0].split('@')[1];
        if (!OK_EMAIL.test(domain) && !/\.(tsx?|jsx?|json|mjs|png|d)$/.test(m[0])) hit(f, n, 'e-mail', m[0]);
      }
    }
  });
}

if (hits.length) {
  console.log(hits.join('\n'));
  console.log(`public-scan: ${hits.length} hit(s) in ${root}`);
  process.exit(1);
}
console.log(`public-scan: no hit in ${root}`);
