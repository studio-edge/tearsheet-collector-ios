import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { InboxClient } from '../src/core/client';
import { Queue, retryDelay, type QueueEnv } from '../src/core/queue';
import { PART_SIZE, RETRY_WAITS_MS } from '../src/core/types';
import { FakeServer, MemFiles, MemKV } from './helpers/fakes';

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

interface World {
  kv: MemKV;
  files: MemFiles;
  server: FakeServer;
  now: { t: number };
  env: QueueEnv;
  q: Queue;
  paired: { on: boolean };
  webPages: Map<string, { status: number; body: string; ct?: string }>;
  newQueue(): Queue;
}

function world(): World {
  const kv = new MemKV();
  const files = new MemFiles();
  const server = new FakeServer();
  const now = { t: 1_000_000 };
  const paired = { on: true };
  const webPages = new Map<string, { status: number; body: string; ct?: string }>();
  let n = 0;
  const env: QueueEnv = {
    kv,
    files,
    fetch: async (url) => {
      const page = webPages.get(url.split('?')[0]) ?? webPages.get(url);
      if (!page) throw new Error('offline web');
      return { status: page.status, text: async () => page.body, headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? (page.ct ?? 'text/html') : null) } };
    },
    client: () => (paired.on ? new InboxClient('https://team.test', server.token, server.fetch, server.uploader(files), files) : null),
    now: () => now.t,
    uuid: () => {
      n++;
      return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    },
    mediaDir: '/app/media',
    scratchDir: '/app/scratch',
    app: { version: '0.1.0', build: 'build-9' },
    pause: async () => {},
  };
  const w: World = {
    kv, files, server, now, env, paired, webPages,
    q: new Queue(env),
    newQueue: () => new Queue(env),
  };
  return w;
}

const shareFile = (w: World, p: string, text = 'hello') => w.files.put(p, text);

async function addFile(w: World, p: string, details = {}) {
  await w.q.add([{ source: { type: 'file', path: p, originalName: 'IMG_1.jpg' }, details, itemSource: 'share' }]);
}

describe('queue: save step to library', () => {
  it('uploads a local file and closes it only after in-library', async () => {
    const w = world();
    shareFile(w, '/group/inbox/r1/file-1.jpg');
    await addFile(w, '/group/inbox/r1/file-1.jpg', { tags: ['Halftone'], rating: 4, notes: 'note' });
    const s = await w.q.run();
    expect(s.failed).toBe(0);
    const it = w.q.items[0];
    expect(it.phase).toBe('uploaded');
    expect(w.files.files.has('/group/inbox/r1/file-1.jpg')).toBe(true); // never deleted before in-library
    const srv = [...w.server.items.values()][0];
    expect(srv.status).toBe('ready');
    expect(srv.meta.tags).toEqual(['Halftone']);
    expect(srv.meta.rating).toBe(4);
    expect(srv.meta.sha256).toBe(createHash('sha256').update('hello').digest('hex'));
    w.server.libraryImport(it.id, 'IMG 1');
    await w.q.refreshStatus();
    expect(w.q.items[0].status).toBe('done');
    expect(w.q.items[0].libraryName).toBe('IMG 1');
    expect(w.files.files.has('/group/inbox/r1/file-1.jpg')).toBe(false); // now it may go
  });

  it('survives an app restart between steps (stored on disk)', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    w.server.failNext = { status: 0, count: 1, match: /items$/ };
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    expect(w.q.items[0].status).toBe('retry');
    const q2 = w.newQueue();
    await q2.load();
    expect(q2.items).toHaveLength(1);
    expect(q2.items[0].phase).toBe('prepared');
    expect(q2.items[0].meta?.sha256).toBeTruthy();
    w.now.t += 10 * 60_000;
    await q2.run();
    expect(q2.items[0].phase).toBe('uploaded');
  });

  it('works offline: waits, then sends when the network is back', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    w.server.online = false;
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    expect(w.q.items[0].status).toBe('retry');
    expect(w.q.items[0].reason).toMatch(/No connection/);
    // not due yet: nothing happens
    const calls = w.server.calls.length;
    await w.q.run();
    expect(w.server.calls.length).toBe(calls);
    w.server.online = true;
    w.now.t += 60_000;
    await w.q.run();
    expect(w.q.items[0].phase).toBe('uploaded');
  });

  it('retry waits follow contract 11: 5 s, 30 s, 2 min, 10 min, then 30 min', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map((n) => retryDelay(n))).toEqual([5_000, 30_000, 120_000, 600_000, 1_800_000, 1_800_000, 1_800_000]);
    expect(RETRY_WAITS_MS).toHaveLength(5);
    expect(retryDelay(1, 60_000)).toBe(60_000); // Retry-After wins when longer
  });

  it('retries on 5xx and 429 with growing waits', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    w.server.failNext = { status: 503, count: 2, match: /items$/ };
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    expect(w.q.items[0].retries).toBe(1);
    expect(w.q.items[0].nextAt - w.now.t).toBe(5_000);
    w.now.t += 5_000;
    await w.q.run();
    expect(w.q.items[0].retries).toBe(2);
    expect(w.q.items[0].nextAt - w.now.t).toBe(30_000);
    w.now.t += 30_000;
    await w.q.run();
    expect(w.q.items[0].phase).toBe('uploaded');
    expect(w.q.items[0].retries).toBe(0);
  });

  it('a 4xx answer sets "needs attention" with a reason and does not retry', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    w.server.sizeLimit = 2;
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    const it = w.q.items[0];
    expect(it.status).toBe('attention');
    expect(it.reason).toMatch(/too large/);
    const calls = w.server.calls.length;
    w.now.t += 3_600_000;
    await w.q.run();
    expect(w.server.calls.length).toBe(calls);
    // the user presses Try again after the cause is gone
    w.server.sizeLimit = 1e9;
    await w.q.retry(it.id);
    await w.q.run();
    expect(w.q.items[0].phase).toBe('uploaded');
  });

  it('401 stops the run and keeps the queue (pair again)', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    shareFile(w, '/g/b.jpg', 'second');
    w.server.revoked = true;
    await w.q.add([
      { source: { type: 'file', path: '/g/a.jpg' }, details: {}, itemSource: 'share' },
      { source: { type: 'file', path: '/g/b.jpg' }, details: {}, itemSource: 'share' },
    ]);
    const s = await w.q.run();
    expect(s.authRequired).toBe(true);
    expect(w.q.items).toHaveLength(2);
    expect(w.q.items[0].reason).toMatch(/Pair again|removed/);
    expect(w.files.files.has('/g/a.jpg')).toBe(true);
  });

  it('not paired: the queue waits and keeps everything', async () => {
    const w = world();
    w.paired.on = false;
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    const s = await w.q.run();
    expect(s.authRequired).toBe(true);
    expect(w.q.items[0].phase).toBe('prepared');
  });

  it('a repeat of the same share record adds nothing (idempotent ingest)', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    const add = { source: { type: 'file' as const, path: '/g/a.jpg' }, details: {}, itemSource: 'share' as const, srcKey: 'rec1#0.0' };
    await w.q.add([add]);
    await w.q.add([add]);
    expect(w.q.items).toHaveLength(1);
    const q2 = w.newQueue();
    await q2.load();
    await q2.add([add]);
    expect(q2.items).toHaveLength(1);
  });

  it('same item twice on the server is a no-op (idempotency key = item id)', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    // simulate: the app was killed after the server created the item but before it saved the phase
    w.q.items[0].phase = 'prepared';
    await w.q.run();
    expect(w.server.items.size).toBe(1);
    expect(w.q.items[0].phase).toBe('uploaded');
  });

  it('a missing local file needs attention (never silently lost)', async () => {
    const w = world();
    await addFile(w, '/g/missing.jpg');
    await w.q.run();
    expect(w.q.items[0].status).toBe('attention');
    expect(w.q.items[0].reason).toMatch(/missing/);
  });

  it('converts HEIC to JPEG before the hash', async () => {
    const w = world();
    shareFile(w, '/g/file-1.heic', 'heicbytes');
    await w.q.add([{ source: { type: 'file', path: '/g/file-1.heic', originalName: 'IMG_9.HEIC' }, details: {}, itemSource: 'photos' }]);
    await w.q.run();
    const meta = [...w.server.items.values()][0].meta;
    expect(w.files.heicConverted).toEqual(['/g/file-1.heic']);
    expect(meta.mime).toBe('image/jpeg');
    expect(meta.fileName).toMatch(/\.jpg$/);
    expect(meta.name).toBe('IMG_9');
  });

  it('a feed item that the server dropped (expired) needs attention; Try again sends it with a new server id (F5)', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    const srv = [...w.server.items.values()][0];
    srv.status = 'expired';
    srv.updatedAt = ++w.server.clock;
    await w.q.refreshStatus();
    expect(w.q.items[0].status).toBe('attention');
    expect(w.q.items[0].gone).toBe(true);
    const oldId = w.q.items[0].meta!.id;
    w.server.items.clear();
    await w.q.retry(w.q.items[0].id);
    await w.q.run();
    expect(w.q.items[0].phase).toBe('uploaded');
    expect(w.q.items[0].meta!.id).not.toBe(oldId);
  });

  it('a rejected item shows the reason and stays on the phone', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    const srv = [...w.server.items.values()][0];
    srv.status = 'rejected';
    srv.message = 'The PC could not read the file.';
    srv.updatedAt = ++w.server.clock;
    await w.q.refreshStatus();
    expect(w.q.items[0].status).toBe('attention');
    expect(w.q.items[0].reason).toMatch(/could not read/);
    expect(w.files.files.has('/g/a.jpg')).toBe(true);
  });
});

describe('queue: large files and parts', () => {
  it('uploads 60 MB in 2 parts and resumes only the missing part after a break', async () => {
    const w = world();
    const big = new Uint8Array(60 * 1024 * 1024).fill(7);
    w.files.put('/g/big.mp4', big);
    await w.q.add([{ source: { type: 'file', path: '/g/big.mp4', originalName: 'big.mp4' }, details: {}, itemSource: 'share' }]);
    // the second part fails once (network lost)
    let seen = 0;
    const baseUploader = w.server.uploader(w.files);
    const env2 = { ...w.env, client: () => new InboxClient('https://team.test', w.server.token, w.server.fetch, {
      put: async (u, f, h, o) => {
        if (/parts\/2$/.test(u) && seen++ === 0) throw new Error('lost');
        return baseUploader.put(u, f, h, o);
      },
    }, w.files) };
    const q = new Queue(env2);
    await q.load();
    await q.run();
    expect(q.items[0].status).toBe('retry');
    const srv = [...w.server.items.values()][0];
    expect([...srv.parts.keys()]).toEqual([1]);
    const before = w.server.maxParts;
    w.now.t += 60_000;
    await q.run();
    expect(q.items[0].phase).toBe('uploaded');
    expect(w.server.maxParts - before).toBe(1); // only part 2 was sent again
    expect(srv.status).toBe('ready');
    expect(srv.bytes!.length).toBe(60 * 1024 * 1024);
  });

  it('a 120 MB file uses 3 parts (50, 50, 20 MB)', async () => {
    const w = world();
    const big = new Uint8Array(120 * 1024 * 1024).fill(3);
    w.files.put('/g/v.mov', big);
    await w.q.add([{ source: { type: 'file', path: '/g/v.mov', originalName: 'v.mov' }, details: {}, itemSource: 'share' }]);
    await w.q.run();
    const srv = [...w.server.items.values()][0];
    expect([...srv.parts.entries()].map(([n, b]) => [n, b.length])).toEqual([[1, PART_SIZE], [2, PART_SIZE], [3, 120 * 1024 * 1024 - 2 * PART_SIZE]]);
    expect(w.q.items[0].phase).toBe('uploaded');
    expect(w.files.files.has('/app/scratch/' + w.q.items[0].id + '.part1')).toBe(false); // part files are cleaned
  });
});

describe('queue: links', () => {
  const embedUrl = (code: string) => `https://www.instagram.com/p/${code}/embed/captioned/`;

  it('a carousel becomes one group with slide index and count and the extension names', async () => {
    const w = world();
    const html = fixture('embed-carousel.html');
    w.webPages.set(embedUrl('CAR123'), { status: 200, body: html });
    const urls = [...html.matchAll(/https:\\?\/\\?\/[^"'\\\s]+?\.jpg[^"'\\\s]*/g)];
    expect(urls.length).toBeGreaterThan(0);
    await w.q.add([{ source: { type: 'link', url: 'https://www.instagram.com/p/CAR123/?igsh=x' }, details: { tags: ['T'] }, itemSource: 'share' }]);
    await w.q.run(); // resolves, expands, then downloads fail (no downloads registered) -> retry
    const items = w.q.items;
    expect(items.length).toBeGreaterThan(1);
    const n = items.length;
    items.forEach((it, i) => {
      expect(it.pending?.group).toEqual({ key: 'ig:CAR123', index: i + 1, count: n });
      expect(it.pending?.name).toMatch(new RegExp(`CAR123 ${i + 1} of ${n}$`));
      expect(it.details.tags).toEqual(['T']);
      expect(it.source.type).toBe('remote');
    });
  });

  it('downloads the slides and uploads them with sourceUrl, pageUrl and group', async () => {
    const w = world();
    w.webPages.set(embedUrl('SNG456'), { status: 200, body: fixture('embed-single.html') });
    await w.q.add([{ source: { type: 'link', url: 'https://www.instagram.com/p/SNG456/' }, details: {}, itemSource: 'share' }]);
    await w.q.run(); // download fails: no bytes registered
    const it = w.q.items[0];
    expect(it.source.type).toBe('remote');
    if (it.source.type !== 'remote') throw new Error();
    w.files.downloads.set(it.source.url, { status: 200, contentType: 'image/jpeg', bytes: new TextEncoder().encode('pic') });
    w.now.t += 60_000;
    await w.q.run();
    const srv = [...w.server.items.values()][0];
    expect(srv.meta.pageUrl).toBe('https://www.instagram.com/p/SNG456/');
    expect(srv.meta.sourceUrl).toBe(it.source.url);
    expect(srv.meta.kind).toBe('image');
    expect(srv.meta.group).toBeUndefined();
    expect(w.q.items[0].phase).toBe('uploaded');
  });

  it('a link with no media becomes a link item (bookmark)', async () => {
    const w = world();
    w.webPages.set('https://example.com/article', { status: 200, body: '<html><head><title>Hello</title></head></html>' });
    await w.q.add([{ source: { type: 'link', url: 'https://example.com/article' }, details: {}, itemSource: 'share' }]);
    await w.q.run();
    const srv = [...w.server.items.values()][0];
    expect(srv.meta.kind).toBe('link');
    expect(srv.meta.pageUrl).toBe('https://example.com/article');
    expect(srv.status).toBe('ready');
    expect(w.q.items[0].phase).toBe('uploaded');
  });

  it('an Instagram link that fails everywhere keeps the page address as a link item', async () => {
    const w = world();
    for (const suffix of ['embed/captioned/', '', 'media/?size=l']) w.webPages.set(`https://www.instagram.com/p/NOPE1/${suffix}`.split('?')[0], { status: 404, body: '' });
    await w.q.add([{ source: { type: 'link', url: 'https://www.instagram.com/p/NOPE1/' }, details: {}, itemSource: 'share' }]);
    await w.q.run();
    const srv = [...w.server.items.values()][0];
    expect(srv.meta.kind).toBe('link');
    expect(srv.meta.pageUrl).toBe('https://www.instagram.com/p/NOPE1/');
  });

  it('a page that is down (no network) is retried, not saved as a link', async () => {
    const w = world();
    await w.q.add([{ source: { type: 'link', url: 'https://example.org/x' }, details: {}, itemSource: 'share' }]);
    await w.q.run();
    expect(w.q.items[0].status).toBe('retry');
    expect(w.server.items.size).toBe(0);
  });

  it('a download that gives 403 needs attention; one that gives 503 is retried', async () => {
    const w = world();
    w.webPages.set(embedUrl('DL1'), { status: 200, body: fixture('embed-single.html') });
    await w.q.add([{ source: { type: 'link', url: 'https://www.instagram.com/p/DL1/' }, details: {}, itemSource: 'share' }]);
    await w.q.run();
    const it = w.q.items[0];
    if (it.source.type !== 'remote') throw new Error();
    w.files.downloads.set(it.source.url, { status: 503, contentType: null, bytes: new Uint8Array() });
    w.now.t += 60_000;
    await w.q.run();
    expect(w.q.items[0].status).toBe('retry');
    w.files.downloads.set(it.source.url, { status: 403, contentType: null, bytes: new Uint8Array() });
    w.now.t += 3_600_000;
    await w.q.run(); // first 403: the post is read again (F7b)
    expect(w.q.items[0].status).toBe('retry');
    w.now.t += 3_600_000;
    await w.q.run();
    expect(w.q.items[0].status).toBe('attention');
  });
});

describe('queue: summary', () => {
  it('counts states', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    expect(w.q.summary().queued).toBe(1);
    await w.q.run();
    expect(w.q.summary().waiting).toBe(1);
  });
});
