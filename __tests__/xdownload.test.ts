// Round 12: a large video whose download loses the connection (real iPhone, 2026-12-07: 216 MB MP4 from X, "The network connection was lost").
import { downloadErrorInfo } from '../src/core/queue';
import { shareProgress, itemFraction } from '../src/core/shareflow';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './helpers/world';

const REC = '/app/records/20261207-100000-bbbbbbbb';
const BEST = 'https://video.example.test/v/big_25128000.mp4';
const ALT = ['https://video.example.test/v/mid_2176000.mp4', 'https://video.example.test/v/low_256000.mp4'];
const LOST = 'Unable to download a file: The network connection was lost.';

function setup(failures: number) {
  const w = world();
  const tried: string[] = [];
  const f = w.files;
  const png = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  f.download = (async (url: string, dest: string, _h: unknown, opts?: { preferBackground?: boolean }) => {
    tried.push(url + (opts?.preferBackground ? ' [bg]' : ''));
    if (tried.length <= failures) throw new Error(LOST);
    f.files.set(dest, png);
    return { status: 200, contentType: 'video/mp4' };
  }) as never;
  return { w, tried };
}
async function addVideo(w: ReturnType<typeof world>) {
  await w.q.add([{ source: { type: 'remote', url: BEST, pageUrl: 'https://x.com/i/status/1', alt: ALT, bitrate: 25128000 }, details: {}, itemSource: 'share', recordDir: REC }]);
  w.q.items[0].pending = { kind: 'video', name: 'clip', pageUrl: 'https://x.com/i/status/1', sourceUrl: BEST } as never;
}
async function runAll(w: ReturnType<typeof world>, times: number) {
  for (let i = 0; i < times; i++) {
    await w.q.run();
    w.now.t += 4_000_000; // past every retry wait
  }
}

describe('lost connection during a video download', () => {
  it('the error text is read as a lost connection, offline, timeout, HTTP', () => {
    expect(downloadErrorInfo(LOST)).toEqual({ code: 'connection-lost', http: null });
    expect(downloadErrorInfo('NSURLErrorDomain -1009 The Internet connection appears to be offline.').code).toBe('offline');
    expect(downloadErrorInfo('The request timed out.').code).toBe('timeout');
    expect(downloadErrorInfo('HTTP 503').http).toBe(503);
  });
  it('a video uses the background session (preferBackground) and completes after one lost connection', async () => {
    const { w, tried } = setup(1);
    await addVideo(w);
    await runAll(w, 3);
    expect(tried[0]).toBe(BEST + ' [bg]');
    expect(tried.length).toBeGreaterThanOrEqual(2);
    expect(w.q.items[0].phase).not.toBe('new');
    expect(w.q.items[0].status).not.toBe('attention');
  });
  it('error record: code, HTTP status, bytes, host, bitrate, try number (no account name, no path of a post)', async () => {
    const { w } = setup(99);
    await addVideo(w);
    await w.q.run();
    const line = w.q.items[0].history!.find((h) => h.step === 'download' && h.result === 'error')!;
    const rec = JSON.parse(line.native!);
    expect(rec).toEqual({ code: 'connection-lost', http: null, bytes: 0, host: 'video.example.test', bitrate: 25128000, tryNo: 1 });
  });
  it('the third failure goes to the next lower variant, the last variant after that; the fifth failure ends the item with the reason', async () => {
    const { w, tried } = setup(99);
    await addVideo(w);
    await runAll(w, 6);
    expect(tried.map((t) => t.replace(' [bg]', ''))).toEqual([BEST, BEST, BEST, ALT[0], ALT[1]]);
    const it = w.q.items[0];
    expect(it.status).toBe('attention');
    expect(it.reason).toMatch(/failed after 5 tries \(connection lost, 0 bytes received from video\.example\.test\)/);
  });
  it('the retry page: no 50 percent at 0 of 1, the page knows that it tries again, the bar is low', async () => {
    const { w } = setup(99);
    await addVideo(w);
    await w.q.run();
    const it = w.q.items[0];
    expect(it.status).toBe('retry');
    expect(itemFraction(it)).toBeLessThan(0.1);
    const p = shareProgress(w.q.items, '20261207-100000-bbbbbbbb', 'x' as never, true);
    expect(p.state).toBe('working');
    expect(p.retrying).toBe(true);
    expect(p.fraction).toBeLessThan(0.1);
    expect(p.detail).toMatch(/^0 of 1 on the phone \(trying again/);
  });
  it('the page offers "Back to ..." and "Open the queue" while it tries again, and ends the background task when all is sent (source rules)', () => {
    const t = readFileSync(join(__dirname, '../src/screens/SharePage.tsx'), 'utf8');
    expect(t).toMatch(/progress\.retrying && !attention/);
    expect(t).toContain('Back to ${name}');
    expect(t).toContain('Open the queue');
    expect(t).toMatch(/progress\.allSent\) endTask\(\)/);
  });
});
