// Round 13: the inbox refuses a file over 200 MB (real iPhone 2026-12-08: 215,659,051 bytes, HTTP 413). The app never keeps a refused file;
// it takes the next lower variant (size before the download when known, else after the 413). And: the page goes back only when every
// upload is handed to the iOS background session.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { INBOX_MAX_BYTES } from '../src/core/types';
import { shareProgress } from '../src/core/shareflow';
import { world } from './helpers/world';

const REC = '/app/records/20261208-100000-cccccccc';
const ID = '20261208-100000-cccccccc';
const BIG = 'https://video.example.test/v/big.mp4';
const ALT = ['https://video.example.test/v/mid.mp4', 'https://video.example.test/v/low.mp4'];
const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

function rig(opts: { sizes?: Record<string, number | null>; refuseOver?: number }) {
  const w = world();
  const downloads: string[] = [];
  const heads: string[] = [];
  w.files.download = (async (url: string, dest: string) => {
    downloads.push(url);
    w.files.files.set(dest, MP4);
    return { status: 200, contentType: 'video/mp4' };
  }) as never;
  w.env.fetch = (async (url: string, init: { method?: string }) => {
    if (init?.method === 'HEAD') {
      heads.push(url);
      const n = opts.sizes?.[url];
      if (n === undefined || n === null) throw new Error('no answer');
      return { status: 200, text: async () => '', headers: { get: (h: string) => (h.toLowerCase() === 'content-length' ? String(n) : null) } };
    }
    throw new Error('offline web');
  }) as never;
  w.env.maxFileBytes = () => 1000;
  if (opts.refuseOver !== undefined) {
    const f = w.server.fetch;
    w.server.fetch = (async (url: string, init: { method?: string; body?: string }) => {
      if (init?.method === 'POST' && /\/v1\/phone\/items$/.test(url.replace(/^https?:\/\/[^/]+/, ''))) {
        const meta = JSON.parse(String(init.body));
        if ((meta.size ?? 0) > opts.refuseOver!) return { status: 413, headers: { get: (n: string) => (n.toLowerCase() === 'x-ts-inbox-v' ? '1' : null) }, text: async () => JSON.stringify({ error: { code: 'TOO_LARGE', message: 'This file is over 200 MB.' } }) } as never;
      }
      return f(url, init as never);
    }) as never;
  }
  return { w, downloads, heads };
}
async function add(w: ReturnType<typeof world>) {
  await w.q.add([{ source: { type: 'remote', url: BIG, pageUrl: 'https://x.com/i/status/1', alt: ALT, bitrate: 25128000 }, details: {}, itemSource: 'share', recordDir: REC }]);
  w.q.items[0].pending = { kind: 'video', name: 'clip', pageUrl: 'https://x.com/i/status/1', sourceUrl: BIG } as never;
}

describe('the 200 MB limit of the inbox', () => {
  it('the limit is the value of the contract (209,715,200 bytes)', () => {
    expect(INBOX_MAX_BYTES).toBe(209_715_200);
  });
  it('the size is known before the download: ONE head request per variant, the best variant under the limit is downloaded', async () => {
    const { w, downloads, heads } = rig({ sizes: { [BIG]: 5000, [ALT[0]]: 4000, [ALT[1]]: 500 } });
    await add(w);
    await w.q.run();
    expect(heads).toEqual([BIG, ALT[0]]); // the last variant has no lower one: no head request
    expect(downloads).toEqual([ALT[1]]);
    const line = w.q.items[0].history!.filter((h) => h.step === 'variant');
    expect(line.length).toBe(2);
    expect(line[0].result).toMatch(/over the inbox limit/);
    expect(JSON.parse(line[0].native!)).toMatchObject({ bytes: 5000, limit: 1000, host: 'video.example.test' });
  });
  it('a variant under the limit is downloaded at once (one head request)', async () => {
    const { w, downloads, heads } = rig({ sizes: { [BIG]: 900 } });
    await add(w);
    await w.q.run();
    expect(heads).toEqual([BIG]);
    expect(downloads).toEqual([BIG]);
  });
  it('the size is not known (no answer to the head request): the download goes on, a 413 of the inbox deletes the file and takes the next variant', async () => {
    const { w, downloads } = rig({ sizes: {}, refuseOver: 10 });
    await add(w);
    w.files.files.set('x', MP4);
    // make the file size 'big' for the refusal: the world measures the size of the stored bytes
    w.files.size = (async () => (downloads.length <= 1 ? 5000 : 5)) as never;
    for (let i = 0; i < 4 && downloads.length < 2; i++) {
      await w.q.run();
      w.now.t += 4_000_000;
    }
    expect(downloads[0]).toBe(BIG);
    expect(downloads[1]).toBe(ALT[0]);
    const lines = w.q.items[0].history!.filter((h) => h.step === 'variant');
    expect(lines[0].result).toMatch(/inbox refused the file/);
    expect(lines[0].http).toBe(413);
    expect(w.q.items[0].status).not.toBe('attention');
  });
});

describe('return to the source app only when every upload is handed over (source rules + progress)', () => {
  it('progress: handedOff is true only when each item is sending, uploaded or done', async () => {
    const { w } = rig({ sizes: {} });
    await add(w);
    const mk = (phase: string) => {
      w.q.items[0].phase = phase as never;
      return shareProgress(w.q.items, ID, 'x' as never, true);
    };
    expect(mk('prepared').handedOff).toBe(false);
    expect(mk('created').handedOff).toBe(false);
    expect(mk('sending').handedOff).toBe(true);
    expect(mk('uploaded').handedOff).toBe(true);
  });
  it('the page goes back on handedOff, or 10 s after the files are on the phone; a failed hand-over writes a kick log line', () => {
    const t = readFileSync(join(__dirname, '../src/screens/SharePage.tsx'), 'utf8');
    expect(t).toContain('if (progress.handedOff)');
    expect(t).toContain('10_000');
    const q = readFileSync(join(__dirname, '../src/core/queue.ts'), 'utf8');
    expect(q).toContain('upload hand-over FAILED');
  });
});
