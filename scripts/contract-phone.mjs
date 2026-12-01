// Runs the phone-side client logic (src/core/client.ts, queue.ts) against a REAL inbox server (a test server, never the live one).
//   npm run contract -- --server http://127.0.0.1:47931 --code <pairing code>
//   npm run contract -- --server http://127.0.0.1:47931 --signin owner@studio.test:owner-password-one
// (`npm run contract` = node --import tsx scripts/contract-phone.mjs)
// Cases (SPEC J11): pair, me, catalog, upload 1 MB, 60 MB (parts), 120 MB (3 parts), resume of a broken part upload,
// a duplicate (same bytes, new id), a link item, the status feed, and the whole Queue class with real files.
// Exit code 0 = every case passed. No token is printed.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync, existsSync, statSync, readFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ApiError, InboxClient, parsePairingText } from '../src/core/client.ts';
import { Queue } from '../src/core/queue.ts';

const MB = 1024 * 1024;
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const server = (opt('--server') ?? '').replace(/\/+$/, '');
if (!server) {
  console.error('Use --server http://127.0.0.1:<port> and --code <code> or --signin email:password');
  process.exit(2);
}
if (/team\.studioedge\.in/.test(server)) {
  console.error('Refused: this script never talks to the live server.');
  process.exit(2);
}

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`);
  return !!ok;
};

const work = mkdtempSync(join(tmpdir(), 'contract-phone-'));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const makeBytes = (size, seed) => {
  const s = createHash('sha256').update(seed).digest();
  const out = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i += 32) s.copy(out, i, 0, Math.min(32, size - i));
  return out;
};

// ---- ports for Node ----
const nodeFetch = (url, init) => fetch(url, init);
const uploader = {
  async put(url, filePath, headers) {
    const body = readFileSync(filePath);
    const res = await fetch(url, { method: 'PUT', headers, body });
    return { status: res.status, body: await res.text() };
  },
};
let sliceCount = 0;
const partFiles = {
  async slice(path, offset, length, dest) {
    sliceCount++;
    const fd = openSync(path, 'r');
    try {
      const buf = Buffer.allocUnsafe(length);
      readSync(fd, buf, 0, length, offset);
      writeFileSync(dest, buf);
    } finally {
      closeSync(fd);
    }
  },
  async remove(p) {
    rmSync(p, { force: true, recursive: true });
  },
};
const files = {
  async exists(p) {
    return existsSync(p);
  },
  async size(p) {
    return statSync(p).size;
  },
  async sha256(p) {
    return sha(readFileSync(p));
  },
  async remove(p) {
    rmSync(p, { force: true, recursive: true });
  },
  async move(a, b) {
    renameSync(a, b);
  },
  async mkdirs(d) {
    mkdirSync(d, { recursive: true });
  },
  async download() {
    throw new Error('no downloads in this script');
  },
  async heicToJpeg() {
    throw new Error('no heic in this script');
  },
};

async function main() {
  // ----- pair
  let code = opt('--code');
  if (!code && opt('--signin')) {
    const [email, ...rest] = opt('--signin').split(':');
    const dev = { id: 'fb07'.repeat(16), name: 'contract-phone-pc' };
    const si = await fetch(server + '/v1/auth/signin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: rest.join(':'), device: dev }) });
    const sij = await si.json();
    if (!check('sign in a test PC', si.status === 200, `HTTP ${si.status}`)) return;
    const pr = await fetch(server + '/v1/inbox/pairings', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${sij.ticket}`, 'x-ts-inbox-v': '1' }, body: '{"v":1}' });
    const prj = await pr.json();
    if (!check('the PC asks for a pairing code', pr.status === 200 && !!prj.code, `HTTP ${pr.status}`)) return;
    code = prj.code;
    const parsedText = parsePairingText(`tscollector://pair?v=1&s=${encodeURIComponent(server)}&c=${code}`);
    check('pairing text parses (QR format)', !('error' in parsedText) && parsedText.code === code);
  }
  if (!code) {
    check('a pairing code is given (--code or --signin)', false);
    return;
  }
  const anon = new InboxClient(server, null, nodeFetch);
  const pair = await anon.pair({ code, installId: randomUUID(), deviceName: 'Contract test phone', model: 'iPhone15,2', osVersion: '18.1', appVersion: '0.1.0 test' });
  check('pair with the code', /^tsp1_[A-Za-z0-9_-]{43}$/.test(pair.phoneToken), `phone ${pair.phoneId.slice(0, 6)}`);
  const client = new InboxClient(server, pair.phoneToken, nodeFetch, uploader, partFiles);
  const me = await client.me();
  check('GET me', me.phoneId === pair.phoneId);
  try {
    const cat = await client.catalog();
    check('GET catalog (404 or a catalog)', cat === null || Array.isArray(cat.folders), cat ? `${cat.folders.length} folders` : 'none yet');
  } catch (e) {
    check('GET catalog', false, String(e));
  }
  try {
    await new InboxClient(server, 'tsp1_' + 'x'.repeat(43), nodeFetch).me();
    check('a wrong token is refused', false);
  } catch (e) {
    check('a wrong token is refused (401)', e instanceof ApiError && e.status === 401, e.code);
  }

  const nonce = randomBytes(6).toString('hex');
  const baseMeta = (id, name, bytes, extra = {}) => ({
    v: 1, id, kind: 'file', name, fileName: name + '.bin', mime: 'application/octet-stream', size: bytes.length, sha256: sha(bytes),
    capturedAt: Date.now(), source: 'share', app: { version: '0.1.0', build: 'test' }, ...extra,
  });
  const sendOne = async (label, size, ext = {}) => {
    const bytes = makeBytes(size, `${label}-${nonce}`);
    const p = join(work, `${label}.bin`);
    writeFileSync(p, bytes);
    const id = randomUUID();
    const meta = baseMeta(id, label, bytes, ext);
    const t0 = Date.now();
    const created = await client.createItem(meta);
    await client.uploadBytes(meta, created.upload, p, work);
    const got = await client.getItem(id);
    check(`upload ${label} (${(size / MB).toFixed(0)} MB, mode ${created.upload.mode})`, got.item.status === 'ready', `${Date.now() - t0} ms, status ${got.item.status}`);
    return { id, meta, p, bytes, created };
  };

  const small = await sendOne('file-1mb', 1 * MB);
  check('single upload: mode single', small.created.upload.mode === 'single');
  // same id again: idempotent
  const again = await client.createItem(small.meta);
  check('POST same item again is a no-op (created false)', again.created === false && again.item.status === 'ready');
  // same bytes, new id: duplicate gives done
  const dupMeta = { ...small.meta, id: randomUUID(), name: 'file-1mb-dup' };
  const dup = await client.createItem(dupMeta);
  check('same bytes, new id: server has them (upload done)', dup.upload.mode === 'done' || dup.item.status === 'ready', `mode ${dup.upload.mode}`);

  const mid = await sendOne('file-60mb', 60 * MB);
  check('60 MB goes in parts (multipart)', mid.created.upload.mode === 'multipart');
  const big = await sendOne('file-120mb', 120 * MB);
  check('120 MB goes in 3 parts', big.created.upload.partCount === 3);

  // resume: send part 1 only, then call uploadBytes again: it must skip part 1
  {
    const bytes = makeBytes(60 * MB, `resume-${nonce}`);
    const p = join(work, 'resume.bin');
    writeFileSync(p, bytes);
    const id = randomUUID();
    const meta = baseMeta(id, 'resume', bytes);
    const created = await client.createItem(meta);
    let puts = [];
    const flaky = new InboxClient(server, pair.phoneToken, nodeFetch, {
      async put(url, fp, h, o) {
        puts.push(url.split('/').pop());
        if (url.endsWith('/parts/2')) throw new Error('connection lost');
        return uploader.put(url, fp, h, o);
      },
    }, partFiles);
    let broke = false;
    try {
      await flaky.uploadBytes(meta, created.upload, p, work);
    } catch (e) {
      broke = e instanceof ApiError && e.status === 0;
    }
    check('a lost connection in part 2 gives a retryable error', broke);
    const have = await client.listParts(id);
    check('server lists only part 1', have.parts.length === 1 && have.parts[0].n === 1);
    puts = [];
    const spy = new InboxClient(server, pair.phoneToken, nodeFetch, { async put(u, f, h, o) { puts.push(u.split('/').pop()); return uploader.put(u, f, h, o); } }, partFiles);
    await spy.uploadBytes(meta, created.upload, p, work);
    check('resume sends only part 2', puts.length === 1 && puts[0] === '2', `sent ${puts.join(',')}`);
    const got = await client.getItem(id);
    check('after resume the item is ready (hash verified by the server)', got.item.status === 'ready');
  }

  // wrong hash is refused
  {
    const bytes = makeBytes(1024, `bad-${nonce}`);
    const p = join(work, 'bad.bin');
    writeFileSync(p, makeBytes(1024, `other-${nonce}`));
    const meta = baseMeta(randomUUID(), 'bad', bytes);
    const created = await client.createItem(meta);
    try {
      await client.uploadBytes(meta, created.upload, p, work);
      check('wrong bytes are refused (BAD_HASH 422)', false);
    } catch (e) {
      check('wrong bytes are refused (BAD_HASH 422)', e instanceof ApiError && e.code === 'BAD_HASH' && e.status === 422, e.code);
    }
  }

  // link item
  {
    const id = randomUUID();
    const r = await client.createItem({ v: 1, id, kind: 'link', name: 'a link', pageUrl: 'https://www.instagram.com/p/TEST123/', capturedAt: Date.now(), source: 'share', app: { version: '0.1.0', build: 'test' } });
    check('link item is ready with no upload', r.item.status === 'ready' && r.upload.mode === 'none');
  }

  // status feed
  {
    const feed = await client.listItems(0, 100);
    check('status feed lists the items of this phone', feed.items.length >= 6, `${feed.items.length} items`);
  }

  // the whole Queue class with real files
  {
    const kvData = new Map();
    const now = { t: Date.now() };
    const share = join(work, 'share');
    mkdirSync(share, { recursive: true });
    const file = join(share, 'file-1.png');
    writeFileSync(file, makeBytes(300 * 1024, `queue-${nonce}`));
    const env = {
      kv: { async get(k) { return kvData.get(k) ?? null; }, async set(k, v) { kvData.set(k, v); } },
      files, fetch: async () => { throw new Error('no web'); }, client: () => client, now: () => now.t, uuid: () => randomUUID(),
      mediaDir: join(work, 'media'), scratchDir: join(work, 'scratch'), app: { version: '0.1.0', build: 'test' }, pause: async () => {},
    };
    const q = new Queue(env);
    await q.add([{ source: { type: 'file', path: file, originalName: 'Queue file.png' }, details: { tags: ['Contract'], rating: 3 }, itemSource: 'share' }]);
    const s = await q.run();
    check('Queue class: one file reaches the server', s.failed === 0 && q.items[0]?.phase === 'uploaded', q.items[0]?.reason ?? '');
    await q.refreshStatus();
    check('Queue class: status read does not fail', q.items.length === 1);
  }

  console.log('NOTE: items stay `ready` on the server until the desktop collects them; a status of in-library needs the desktop app.');
}

try {
  await main();
} catch (e) {
  check('script ran without an exception', false, String(e?.stack ?? e));
} finally {
  rmSync(work, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
