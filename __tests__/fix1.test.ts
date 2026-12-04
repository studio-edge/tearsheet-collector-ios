// Fix round 1 (EVAL_PHONE findings F1, F4, F5, F6, F7, F11, F15, F16). Each test fails on 9bef335.
import { InboxClient } from '../src/core/client';
import { Queue, type QueueEnv } from '../src/core/queue';
import { rowFor } from '../src/imports/linkCenter';
import type { QueueItem } from '../src/core/types';
import { FakeServer, MemFiles, MemKV } from './helpers/fakes';

interface World {
  kv: MemKV;
  files: MemFiles;
  server: FakeServer;
  now: { t: number };
  env: QueueEnv;
  q: Queue;
}

function world(): World {
  const kv = new MemKV();
  const files = new MemFiles();
  const server = new FakeServer();
  const now = { t: 1_000_000 };
  let n = 0;
  const env: QueueEnv = {
    kv,
    files,
    fetch: async () => {
      throw new Error('offline web');
    },
    client: () => new InboxClient('https://team.test', server.token, server.fetch, server.uploader(files), files),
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
  return { kv, files, server, now, env, q: new Queue(env) };
}

const shareFile = (w: World, p: string, text = 'hello') => w.files.put(p, text);
async function addFile(w: World, p: string) {
  await w.q.add([{ source: { type: 'file', path: p, originalName: 'IMG_1.jpg' }, details: {}, itemSource: 'share' }]);
}
async function addShare(w: World, names: string[], dir = '/g/r1') {
  for (const n of names) shareFile(w, `${dir}/${n}`, 'data-' + n);
  await w.q.add(
    names.map((n, i) => ({ source: { type: 'file' as const, path: `${dir}/${n}`, originalName: n }, details: {}, itemSource: 'share' as const, srcKey: `r#${i}`, recordDir: dir })),
  );
}
const puts = (w: World) => w.server.calls.filter((c) => c.startsWith('PUT')).length;

function lockedWorld(status: number, code: string, claim = false) {
  const w = world();
  const base = w.server.uploader(w.files);
  w.env.client = () =>
    new InboxClient(
      'https://team.test',
      w.server.token,
      w.server.fetch,
      {
        put: async (u, f, h, o) => {
          if (!/\/file$/.test(u)) return base.put(u, f, h, o);
          if (claim) for (const it of w.server.items.values()) it.status = 'claimed';
          return { status, body: JSON.stringify({ error: { code, message: code } }) };
        },
      },
      w.files,
    );
  return w;
}

describe('fix round 1', () => {
  it('F1: one item in the library does not delete the files of the other items of the share', async () => {
    const w = world();
    await addShare(w, ['1.jpg', '2.jpg', '3.jpg']);
    await w.q.run();
    w.server.libraryImport(w.q.items[0].id, 'A');
    await w.q.refreshStatus();
    expect(w.q.items[0].status).toBe('done');
    expect(w.files.files.has('/g/r1/1.jpg')).toBe(false);
    expect(w.files.files.has('/g/r1/2.jpg')).toBe(true);
    expect(w.files.files.has('/g/r1/3.jpg')).toBe(true);
    w.server.libraryImport(w.q.items[1].id, 'B');
    w.server.libraryImport(w.q.items[2].id, 'C');
    await w.q.refreshStatus();
    expect([...w.files.files.keys()].filter((k) => k.startsWith('/g/r1'))).toEqual([]);
  });

  it('F1: removing one item keeps the files of the others', async () => {
    const w = world();
    await addShare(w, ['1.jpg', '2.jpg']);
    await w.q.remove(w.q.items[0].id);
    expect(w.files.files.has('/g/r1/1.jpg')).toBe(false);
    expect(w.files.files.has('/g/r1/2.jpg')).toBe(true);
    await w.q.remove(w.q.items[0].id);
    expect(w.files.files.has('/g/r1/2.jpg')).toBe(false);
  });

  it('F4: a create answered with in-library ends as done, not queued', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    w.server.libraryImport(w.q.items[0].id, 'X');
    w.q.items[0].phase = 'prepared'; // the phase save was lost
    await w.q.run();
    expect(w.q.items[0].phase).toBe('done');
    expect(w.q.items[0].status).toBe('done');
  });

  it('F6: Try again on a rejected item asks the server; a PC retry (ready) is followed', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    const srv = [...w.server.items.values()][0];
    srv.status = 'rejected';
    srv.message = 'Bad file.';
    srv.updatedAt = ++w.server.clock;
    await w.q.refreshStatus();
    expect(w.q.items[0].status).toBe('attention');
    await w.q.retry(w.q.items[0].id);
    expect(w.q.items[0].status).toBe('attention');
    expect(w.q.items[0].reason).toMatch(/Still: Bad file/);
    srv.status = 'ready'; // retry on the PC (C20)
    srv.updatedAt = ++w.server.clock;
    await w.q.refreshStatus();
    expect(w.q.items[0].status).toBe('queued');
    expect(w.q.items[0].reason).toBeUndefined();
    expect(w.q.items[0].phase).toBe('uploaded');
  });

  it('F5: a 429 on the status feed waits and sets no error state; young items cost no direct call', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    w.server.failNext = { status: 429, count: 1, match: /items\?since/ };
    await w.q.refreshStatus();
    expect(w.q.items[0].status).toBe('queued');
    expect(w.q.statusNextAt).toBeGreaterThan(w.now.t);
    const calls = w.server.calls.length;
    const gets = () => w.server.calls.filter((c) => /^GET \/v1\/phone\/items\/[0-9a-f-]{36}$/.test(c)).length;
    const before = gets();
    await w.q.refreshStatus();
    expect(w.server.calls.length).toBe(calls);
    w.now.t += 61_000;
    await w.q.refreshStatus();
    expect(w.server.calls.length).toBeGreaterThan(calls);
    expect(gets()).toBe(before);
  });

  it('F7a: ITEM_LOCKED on the PUT reads the item and follows it (claimed = the bytes are there)', async () => {
    const w = lockedWorld(409, 'ITEM_LOCKED', true);
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    expect(w.q.items[0].phase).toBe('uploaded');
    expect(w.q.items[0].status).not.toBe('attention');
  });

  it('F7c: a bad hash is tried 3 times, then it needs attention', async () => {
    const w = lockedWorld(422, 'BAD_HASH');
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    for (let i = 0; i < 6; i++) {
      w.now.t += 3_600_000;
      await w.q.run();
    }
    expect(w.q.items[0].status).toBe('attention');
    expect(w.q.items[0].reason).toMatch(/three times/);
  });

  it('F11: when the server already has the bytes (a late event), the phone does not send them again', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    expect(puts(w)).toBe(1);
    w.q.items[0].phase = 'created'; // the phase save was lost after the PUT
    await w.q.run();
    expect(puts(w)).toBe(1);
    expect(w.q.items[0].phase).toBe('uploaded');
  });

  it('F16: "Save this page" is a bookmark (link item), with no page fetch', async () => {
    const w = world();
    await w.q.add([{ source: { type: 'link', url: 'https://example.org/p', bookmark: true, title: 'A page' }, details: {}, itemSource: 'safari' }]);
    await w.q.run();
    const srv = [...w.server.items.values()][0];
    expect(srv.meta.kind).toBe('link');
    expect(srv.meta.name).toBe('A page');
    expect(srv.meta.pageUrl).toBe('https://example.org/p');
  });

  it('F9: the queue calls keepPreview while the original still exists', async () => {
    const w = world();
    const seen: boolean[] = [];
    w.env.keepPreview = async (it) => {
      seen.push(await w.files.exists(it.localPath!));
    };
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    w.server.libraryImport(w.q.items[0].id, 'X');
    await w.q.refreshStatus();
    expect(seen).toEqual([true]);
    expect(await w.files.exists('/g/a.jpg')).toBe(false);
  });

  it('F10: a carousel row follows all slides, not slide 1 only', () => {
    const mk = (i: number, over: Partial<QueueItem>): QueueItem =>
      ({ id: 's' + i, createdAt: 0, phase: 'uploaded', status: 'queued', source: { type: 'remote', url: 'u' + i }, details: {}, itemSource: 'import-center', retries: 0, nextAt: 0, pending: { group: { key: 'ig:X', index: i, count: 3 } }, ...over }) as QueueItem;
    const all = [mk(1, { status: 'done', phase: 'done' }), mk(2, {}), mk(3, { status: 'attention', reason: 'Gone.' })];
    const entry = { id: 'e', url: 'https://www.instagram.com/p/X/', queueId: 's1', addedAt: 0 } as never;
    const row = rowFor(entry, all[0], all);
    expect(row.state).toBe('failed');
    expect(row.result).toMatch(/Slide 3 of 3 failed: Gone/);
    all[2].status = 'queued';
    expect(rowFor(entry, all[0], all).state).toBe('sent');
    all.forEach((i) => ((i.status = 'done'), (i.phase = 'done')));
    expect(rowFor(entry, all[0], all).state).toBe('in-library');
  });

  it('C17: a 429 on a PUT waits for its Retry-After, not the short default', async () => {
    const w = world();
    const base = w.server.uploader(w.files);
    w.env.client = () =>
      new InboxClient('https://team.test', w.server.token, w.server.fetch, {
        put: async (u, f, h, o) => (/\/file$/.test(u) ? { status: 429, body: '{"error":{"code":"RATE_LIMITED","message":"slow"}}', retryAfter: '900' } : base.put(u, f, h, o)),
      }, w.files);
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    await w.q.run();
    expect(w.q.items[0].status).toBe('retry');
    expect(w.q.items[0].nextAt - w.now.t).toBeGreaterThanOrEqual(900_000);
  });

  function linkWorld() {
    const w = world();
    w.env.fetch = async (url: string) => ({
      status: 200,
      headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? 'text/html' : null) },
      text: async () => (url.endsWith('/page') ? '<html><head><title>Link path page</title><meta property="og:image" content="http://h.test/pic.png"></head></html>' : ''),
    });
    return w;
  }
  const addLink = (w: World) => w.q.add([{ source: { type: 'link', url: 'http://h.test/page' }, details: {}, itemSource: 'share' }]);

  it('round 2: the whole link path (resolve, download, upload) reaches the server, with a history', async () => {
    const w = linkWorld();
    w.files.downloads.set('http://h.test/pic.png', { status: 200, contentType: 'image/png', bytes: new TextEncoder().encode('PNGDATA') });
    await addLink(w);
    await w.q.run();
    const it = w.q.items[0];
    expect(it.phase).toBe('uploaded');
    expect(it.history!.map((h) => h.step)).toEqual(expect.arrayContaining(['resolve', 'download', 'move', 'create', 'upload']));
    const dl = it.history!.find((h) => h.step === 'download' && h.http === 200)!;
    expect(dl.exists).toBe(true);
    expect(puts(w)).toBe(1);
  });

  it('round 2: a download that says 200 but wrote no file is a retry with a clear history, not "file missing"', async () => {
    const w = linkWorld();
    w.files.download = async () => ({ status: 200, contentType: 'image/png', detail: { native: '{"status":200}' } });
    await addLink(w);
    await w.q.run();
    const it = w.q.items[0];
    expect(it.status).toBe('retry');
    expect(it.reason).toMatch(/no file is at/);
    expect(it.history!.some((h) => h.step === 'download' && h.exists === false && (h.native ?? '').startsWith('{"status":200}'))).toBe(true);
  });

  it('round 2: Try again starts the chain again from the link', async () => {
    const w = linkWorld();
    w.files.downloads.set('http://h.test/pic.png', { status: 404, contentType: null, bytes: new Uint8Array() });
    await addLink(w);
    for (let i = 0; i < 3; i++) {
      w.now.t += 3_600_000;
      await w.q.run();
    }
    const it = w.q.items[0];
    expect(it.status).toBe('attention');
    expect(it.source.type).toBe('remote');
    w.files.downloads.set('http://h.test/pic.png', { status: 200, contentType: 'image/png', bytes: new TextEncoder().encode('PNGDATA') });
    await w.q.retry(it.id);
    expect(w.q.items[0].source).toMatchObject({ type: 'link', url: 'http://h.test/page' });
    expect(w.q.items[0].phase).toBe('new');
    await w.q.run();
    expect(w.q.items[0].phase).toBe('uploaded');
  });

  it('G1: a SLOW move (200 ms) is waited for before the file check', async () => {
    const w = linkWorld();
    w.files.downloads.set('http://h.test/pic.png', { status: 200, contentType: 'image/png', bytes: new TextEncoder().encode('PNGDATA') });
    const base = w.files.move.bind(w.files);
    w.files.move = async (a: string, b: string) => {
      await new Promise((r) => setTimeout(r, 200));
      return base(a, b);
    };
    await addLink(w);
    await w.q.run();
    expect(w.q.items[0].phase).toBe('uploaded');
    expect(w.q.items[0].status).not.toBe('attention');
  });

  it('G6: a missing file of a link item is fetched again from the link (twice), then needs attention', async () => {
    const w = linkWorld();
    w.files.downloads.set('http://h.test/pic.png', { status: 200, contentType: 'image/png', bytes: new TextEncoder().encode('PNGDATA') });
    w.files.move = async () => undefined; // the file never arrives at the target
    await addLink(w);
    await w.q.run();
    expect(w.q.items[0].status).toBe('retry');
    expect(w.q.items[0].source.type).toBe('link');
    expect(w.q.items[0].refetches).toBe(1);
    for (let i = 0; i < 4; i++) {
      w.now.t += 3_600_000;
      await w.q.run();
    }
    expect(w.q.items[0].status).toBe('attention');
    expect(w.q.items[0].refetches).toBe(2);
  });

  it('G4: two runs at the same time work on an item only once', async () => {
    const w = world();
    shareFile(w, '/g/a.jpg');
    await addFile(w, '/g/a.jpg');
    await Promise.all([w.q.run(), w.q.run()]);
    expect(w.server.calls.filter((c) => c === 'POST /v1/phone/items').length).toBe(1);
    expect(puts(w)).toBe(1);
    expect(w.q.items[0].phase).toBe('uploaded');
  });

  // ---- Round 6 (B): a video post that gives no video address must not become a picture ----
  const gatedReel = () => {
    // Invented page: the video fixture without its video address (a "gated" reel).
    const fs = require('fs');
    const path = require('path');
    const page = fs.readFileSync(path.join(__dirname, 'fixtures', 'embed-video.html'), 'utf8').replace(/video_url\\":\\"[^"]*?\\"/g, 'video_url_removed\\":\\"x\\"');
    return page;
  };
  function reelWorld(pages: Record<string, string>) {
    const w = world();
    w.env.fetch = async (url: string) => {
      const body = pages[url];
      return {
        status: body === undefined ? 404 : 200,
        headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? 'text/html' : null) },
        text: async () => body ?? '',
        url,
      };
    };
    return w;
  }
  const addReel = (w: World, url: string) => w.q.add([{ source: { type: 'link', url }, details: {}, itemSource: 'share' }]);

  it('round 6: a reel without a video address needs attention and is NOT saved as a picture', async () => {
    const w = reelWorld({ 'https://www.instagram.com/p/RL9/embed/captioned/': gatedReel(), 'https://www.instagram.com/p/RL9/': '<html></html>' });
    await addReel(w, 'https://www.instagram.com/reel/RL9/?igsh=abc');
    await w.q.run();
    const it = w.q.items[0];
    expect(it.status).toBe('attention');
    expect(it.reason).toMatch(/no video on the public page/);
    expect(puts(w)).toBe(0);
    expect(w.server.calls.filter((c) => c === 'POST /v1/phone/items').length).toBe(0);
  });

  it('round 6: the same reel with a video address still gives the video', async () => {
    const fs = require('fs');
    const path = require('path');
    const good = fs.readFileSync(path.join(__dirname, 'fixtures', 'embed-video.html'), 'utf8');
    const w = reelWorld({ 'https://www.instagram.com/p/RL9/embed/captioned/': good });
    await addReel(w, 'https://www.instagram.com/reel/RL9/');
    await w.q.run();
    expect(w.q.items[0].pending?.kind).toBe('video');
  });

  it('round 6: /share/reel/<id> follows its redirect to the real short code', async () => {
    const good = require('fs').readFileSync(require('path').join(__dirname, 'fixtures', 'embed-video.html'), 'utf8');
    const w = world();
    const seen: string[] = [];
    w.env.fetch = async (url: string) => {
      seen.push(url);
      const isShare = url.includes('/share/');
      return {
        status: 200,
        headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? 'text/html' : null) },
        text: async () => (url.endsWith('/embed/captioned/') ? good : ''),
        url: isShare ? 'https://www.instagram.com/reel/REAL1/?igsh=q' : url,
      };
    };
    await addReel(w, 'https://www.instagram.com/share/reel/SHAREID9/');
    await w.q.run();
    expect(seen).toContain('https://www.instagram.com/p/REAL1/embed/captioned/');
    expect(seen.some((u) => u.includes('/p/SHAREID9/'))).toBe(false);
    expect(w.q.items[0].pending?.kind).toBe('video');
  });

  it('round 6: a picture post (/p/) whose cover is all there is still works', async () => {
    const w = reelWorld({
      'https://www.instagram.com/p/PIC1/embed/captioned/': '<html><head><meta property="og:image" content="http://h.test/pic.png"></head></html>',
    });
    w.files.downloads.set('http://h.test/pic.png', { status: 200, contentType: 'image/png', bytes: new TextEncoder().encode('PNGDATA') });
    await addReel(w, 'https://www.instagram.com/p/PIC1/');
    await w.q.run();
    expect(w.q.items[0].status).not.toBe('attention');
  });

  // ---- Round 8: the share page runs the items of ONE record first ----
  it('round 8: run(only) processes the items of one record and leaves the others queued', async () => {
    const w = world();
    for (const [n, key] of [['AAAAAAAA', 'ra#0'], ['BBBBBBBB', 'rb#0']]) {
      const dir = `/g/inbox/20261202-10000${n === 'AAAAAAAA' ? 0 : 1}-${n}`;
      shareFile(w, `${dir}/f.jpg`, 'data-' + n);
      await w.q.add([{ source: { type: 'file', path: `${dir}/f.jpg`, originalName: 'f.jpg' }, details: {}, itemSource: 'share', srcKey: key, recordDir: dir }]);
    }
    const changes: number[] = [];
    w.env.onChange = () => changes.push(1);
    await w.q.run((it) => !!it.recordDir && it.recordDir.endsWith('/20261202-100001-BBBBBBBB'));
    const a = w.q.items.find((i) => i.recordDir?.endsWith('AAAAAAAA'))!;
    const b = w.q.items.find((i) => i.recordDir?.endsWith('BBBBBBBB'))!;
    expect(b.phase).toBe('uploaded');
    expect(a.phase).toBe('new');
    expect(puts(w)).toBe(1);
    expect(changes.length).toBeGreaterThan(0);
    await w.q.run();
    expect(a.phase).toBe('uploaded');
  });

  // ---- Round 9: selection, group count, parallel download, hold ----
  const REC = '/g/inbox/20261203-105515-5592D91B';
  async function addPost(w: World, count: number): Promise<void> {
    const list = [];
    for (let n = 1; n <= count; n++) {
      w.files.downloads.set(`http://h.test/${n}.png`, { status: 200, contentType: 'image/png', bytes: new TextEncoder().encode('PNG' + n) });
      list.push({
        source: { type: 'remote' as const, url: `http://h.test/${n}.png`, pageUrl: 'https://www.instagram.com/p/ABC/' },
        details: {},
        itemSource: 'share' as const,
        srcKey: `rec#${n}`,
        recordDir: REC,
        hold: true,
        pending: { group: { key: 'ig:ABC', index: n, count }, slideNo: n, slideCount: count, name: `a ABC ${n} of ${count}`, kind: 'image' as const, author: 'a', pageUrl: 'https://www.instagram.com/p/ABC/' },
      });
    }
    await w.q.add(list);
  }
  const ofRec = (it: QueueItem) => it.recordDir?.endsWith('20261203-105515-5592D91B') ?? false;

  it('round 9: held items do not run; a hold that no page renews ends after 2 minutes', async () => {
    const w = world();
    await addPost(w, 2);
    await w.q.run();
    expect(w.q.items.every((i) => i.phase === 'new')).toBe(true);
    w.now.t += 121_000;
    await w.q.run();
    expect(w.q.items.every((i) => i.phase === 'uploaded')).toBe(true);
  });

  it('round 9 (R5): K of M slides = a group of K at the server (index 1..K), names keep the real slide number', async () => {
    const w = world();
    await addPost(w, 5);
    const keep = w.q.items.filter((i) => [2, 4, 5].includes(i.pending!.slideNo!)).map((i) => i.id);
    await w.q.applySelection(ofRec, keep, { tags: ['bts'] });
    expect(w.q.items).toHaveLength(3);
    await w.q.run(ofRec, { concurrency: 3 });
    const srv = [...w.server.items.values()].map((i) => i.meta).sort((a, b) => (a.group!.index) - (b.group!.index));
    expect(srv.map((m) => m.group)).toEqual([
      { key: 'ig:ABC', index: 1, count: 3 },
      { key: 'ig:ABC', index: 2, count: 3 },
      { key: 'ig:ABC', index: 3, count: 3 },
    ]);
    expect(srv.map((m) => m.name)).toEqual(['a ABC 2 of 5', 'a ABC 4 of 5', 'a ABC 5 of 5']);
    expect(srv[0].notes).toMatch(/Slide 2 of 5/);
    expect(srv[0].tags).toEqual(['bts']);
  });

  it('round 9: one slide of five = no group, the notes say the slide and the post (like the slides of a post)', async () => {
    const w = world();
    await addPost(w, 5);
    await w.q.applySelection(ofRec, [w.q.items[2].id], {});
    await w.q.run(ofRec);
    const m = [...w.server.items.values()][0].meta;
    expect(m.group ?? null).toBeNull();
    expect(m.notes).toMatch(/Slide 3 of 5/);
    expect(m.notes).toMatch(/Instagram post https:\/\/www\.instagram\.com\/p\/ABC\/ by a/);
  });

  it('round 9: Cancel drops the record (items and folder)', async () => {
    const w = world();
    await addPost(w, 3);
    await w.q.dropRecord(ofRec);
    expect(w.q.items).toHaveLength(0);
  });

  it('round 9 (R2): items of one record download at the same time (concurrency 3)', async () => {
    const w = world();
    await addPost(w, 6);
    await w.q.applySelection(ofRec, w.q.items.map((i) => i.id), {});
    let now = 0;
    let peak = 0;
    const base = w.files.download.bind(w.files);
    w.files.download = async (u: string, d: string) => {
      now++;
      peak = Math.max(peak, now);
      await new Promise((r) => setTimeout(r, 20));
      const r = await base(u, d);
      now--;
      return r;
    };
    await w.q.run(ofRec, { concurrency: 3 });
    expect(peak).toBe(3);
    expect(w.q.items.every((i) => i.phase === 'uploaded')).toBe(true);
  });

  it('round 9 (R9): an X post with 3 photos becomes 3 slides of one group; a post behind a sign-in needs attention', async () => {
    const w = world();
    const body = (obj: unknown) => JSON.stringify(obj);
    let answer: unknown = { __typename: 'Tweet', text: 'Studio', user: { screen_name: 'example_brand' }, mediaDetails: [1, 2, 3].map((n) => ({ type: 'photo', media_url_https: `http://h.test/p${n}.jpg` })) };
    w.env.fetch = async () => ({ status: 200, headers: { get: () => 'application/json' }, text: async () => body(answer) });
    await w.q.add([{ source: { type: 'link', url: 'https://x.com/example_brand/status/1700000000000000002/photo/2' }, details: {}, itemSource: 'share', hold: true, recordDir: REC }]);
    await w.q.resolveRecord(ofRec);
    expect(w.q.items).toHaveLength(3);
    expect(w.q.items.map((i) => i.pending?.group)).toEqual([1, 2, 3].map((n) => ({ key: 'x:1700000000000000002', index: n, count: 3 })));
    expect(w.q.items.map((i) => i.pending?.sharedIndex)).toEqual([2, 2, 2]);
    expect(w.q.items[1].pending?.name).toBe('example_brand 1700000000000000002 2 of 3');

    const w2 = world();
    answer = { __typename: 'TweetTombstone' };
    w2.env.fetch = async () => ({ status: 200, headers: { get: () => 'application/json' }, text: async () => body(answer) });
    await w2.q.add([{ source: { type: 'link', url: 'https://x.com/a/status/1700000000000000003' }, details: {}, itemSource: 'share' }]);
    await w2.q.run();
    expect(w2.q.items[0].status).toBe('attention');
    expect(w2.q.items[0].reason).toMatch(/sign-in/);
  });
});
