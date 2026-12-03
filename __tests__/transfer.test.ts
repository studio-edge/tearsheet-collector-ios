import { InboxClient } from '../src/core/client';
import { Queue, type QueueEnv } from '../src/core/queue';
import { BgTransfers, makeBgUploader, TransferError, uploadKey, type BgPort } from '../src/core/transfer';
import { FakeServer, MemFiles, MemKV } from './helpers/fakes';

type Perform = (t: { url: string; path: string; headers: Record<string, string> }) => Promise<{ status: number; body?: string }>;

/** A fake of the native module. `results` and `tasks` belong to the "system": they stay when the app ends. */
class FakeNative implements BgPort {
  results = new Map<string, string>();
  tasks = new Map<string, { kind: string; url: string; path: string; headers: Record<string, string> }>();
  startedKeys: string[] = [];
  listeners = new Set<(json: string) => void>();
  consumed: string[] = [];
  /** When true, a started task does not finish until `finishAll`. */
  hold = false;
  /** What the "network" does with a task. */
  perform: Perform = async () => ({ status: 200, body: '{}' });

  async start(kind: 'upload' | 'download', key: string, url: string, path: string, headers: Record<string, string>) {
    if (this.results.has(key) || this.tasks.has(key)) return;
    this.tasks.set(key, { kind, url, path, headers });
    this.startedKeys.push(key);
    if (!this.hold) setTimeout(() => void this.finish(key), 0);
  }

  async finish(key: string) {
    const t = this.tasks.get(key);
    if (!t) return;
    this.tasks.delete(key);
    let r: Record<string, unknown>;
    try {
      const o = await this.perform(t);
      r = { key, kind: t.kind, status: o.status, body: o.body, finishedAt: 1 };
    } catch (e) {
      r = { key, kind: t.kind, status: 0, error: String((e as Error).message), errorCode: -1009, finishedAt: 1 };
    }
    this.store(key, r);
  }

  store(key: string, r: Record<string, unknown>) {
    const json = JSON.stringify(r);
    this.results.set(key, json);
    for (const l of this.listeners) l(json);
  }

  async finishAll() {
    for (const k of [...this.tasks.keys()]) await this.finish(k);
  }

  async getResult(key: string) {
    return this.results.get(key) ?? null;
  }
  async consume(key: string) {
    this.consumed.push(key);
    this.results.delete(key);
  }
  subscribe(cb: (json: string) => void) {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }
}

const fastSleep = () => new Promise<void>((r) => setTimeout(r, 1));
const never = () => new Promise<void>(() => undefined);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('BgTransfers (start or attach, result files)', () => {
  it('a result is read once and removed', async () => {
    const native = new FakeNative();
    const bg = new BgTransfers({ port: native, sleep: fastSleep });
    const r = await bg.run('upload', 'https://s/x', '/f', {});
    expect(r.status).toBe(200);
    expect(native.consumed).toEqual([uploadKey('https://s/x')]);
    expect(native.results.size).toBe(0);
  });

  it('the same key twice at the same time shares one task and one wait', async () => {
    const native = new FakeNative();
    native.hold = true;
    const bg = new BgTransfers({ port: native, sleep: fastSleep });
    const a = bg.run('upload', 'https://s/x', '/f', {});
    const b = bg.run('upload', 'https://s/x', '/f', {});
    expect(a).toBe(b);
    await wait(5);
    await native.finishAll();
    await Promise.all([a, b]);
    expect(native.startedKeys).toHaveLength(1);
    expect(native.consumed).toHaveLength(1);
  });

  it('an app restart attaches to the running task and starts no second one', async () => {
    const native = new FakeNative();
    native.hold = true;
    const bg1 = new BgTransfers({ port: native, sleep: never }); // the old process: it never wakes again
    void bg1.run('upload', 'https://s/x', '/f', {});
    await wait(5);
    expect(native.tasks.size).toBe(1);
    const bg2 = new BgTransfers({ port: native, sleep: fastSleep }); // the restarted app
    const p = bg2.run('upload', 'https://s/x', '/f', {});
    await wait(5);
    await native.finishAll();
    expect((await p).status).toBe(200);
    expect(native.startedKeys).toHaveLength(1);
  });

  it('a task that ended while the app was away is answered from the stored result', async () => {
    const native = new FakeNative();
    const key = uploadKey('https://s/x');
    native.store(key, { key, kind: 'upload', status: 200, body: 'old', finishedAt: 1 });
    const bg = new BgTransfers({ port: native, sleep: fastSleep });
    const r = await bg.run('upload', 'https://s/x', '/f', {});
    expect(r.body).toBe('old');
    expect(native.startedKeys).toHaveLength(0);
  });

  it('a double event does no harm', async () => {
    const native = new FakeNative();
    native.hold = true;
    const bg = new BgTransfers({ port: native, sleep: () => wait(50) });
    const p = bg.run('upload', 'https://s/x', '/f', {});
    await wait(5);
    const key = uploadKey('https://s/x');
    native.tasks.delete(key);
    native.store(key, { key, kind: 'upload', status: 200, finishedAt: 1 });
    for (const l of native.listeners) l(native.results.get(key) ?? '{}'); // the same event again
    expect((await p).status).toBe(200);
    expect(native.consumed).toHaveLength(1);
  });

  it('a lost connection is a retryable error, and the next call starts a new task', async () => {
    const native = new FakeNative();
    native.perform = async () => {
      throw new Error('The Internet connection appears to be offline.');
    };
    const bg = new BgTransfers({ port: native, sleep: fastSleep });
    await expect(bg.run('upload', 'https://s/x', '/f', {})).rejects.toBeInstanceOf(TransferError);
    native.perform = async () => ({ status: 200 });
    expect((await bg.run('upload', 'https://s/x', '/f', {})).status).toBe(200);
    expect(native.startedKeys).toHaveLength(2);
  });

  it('a cancelled task is a retryable error', async () => {
    const native = new FakeNative();
    native.hold = true;
    const bg = new BgTransfers({ port: native, sleep: fastSleep });
    const p = bg.run('download', 'https://s/d', '/dest', {});
    await wait(5);
    const key = 'dl:/dest';
    native.tasks.delete(key);
    native.store(key, { key, kind: 'download', status: 0, cancelled: true, error: 'cancelled', finishedAt: 1 });
    await expect(p).rejects.toMatchObject({ retryable: true });
  });
});

describe('Queue on top of background uploads (the chain after an app end)', () => {
  function build() {
    const kv = new MemKV();
    const files = new MemFiles();
    const server = new FakeServer();
    const native = new FakeNative();
    native.perform = async (t) => server.uploader(files).put(t.url, t.path, t.headers);
    let n = 0;
    const makeQueue = (sleep: () => Promise<void>) => {
      const bg = new BgTransfers({ port: native, sleep });
      const env: QueueEnv = {
        kv,
        files,
        fetch: async () => {
          throw new Error('no web');
        },
        client: () => new InboxClient('https://team.test', server.token, server.fetch, makeBgUploader(bg), files),
        now: () => 1_000_000,
        uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
        mediaDir: '/app/media',
        scratchDir: '/app/scratch',
        app: { version: '0.1.0', build: 'build-9' },
        pause: async () => {},
      };
      return new Queue(env);
    };
    return { kv, files, server, native, makeQueue };
  }
  const puts = (s: FakeServer) => s.calls.filter((c) => c.startsWith('PUT')).length;
  const share = (path: string, name: string, key: string) => ({
    source: { type: 'file' as const, path, originalName: name },
    details: {},
    itemSource: 'share' as const,
    srcKey: key,
  });

  /** Round 9: the upload is handed to iOS; the result is read by `reap`. Waits for that. */
  async function settle(q: Queue): Promise<void> {
    for (let i = 0; i < 60 && q.items.some((it) => it.phase === 'sending'); i++) {
      await wait(10);
      await q.reap();
    }
  }

  it('uploads a shared file through a background task, once', async () => {
    const w = build();
    w.files.put('/group/inbox/r1/1.png', 'hello picture');
    const q = w.makeQueue(fastSleep);
    await q.add([share('/group/inbox/r1/1.png', 'a.png', 'r1#0.0')]);
    await q.run();
    expect(q.items[0].phase).toBe('sending');
    await settle(q);
    expect(q.items[0].phase).toBe('uploaded');
    expect(puts(w.server)).toBe(1);
    expect(w.native.startedKeys).toHaveLength(1);
  });

  it('the app ends during the upload: the restarted queue attaches, and the server gets the file once', async () => {
    const w = build();
    w.native.hold = true;
    w.files.put('/group/inbox/r2/1.png', 'second picture');
    const q1 = w.makeQueue(never); // old process
    await q1.add([share('/group/inbox/r2/1.png', 'b.png', 'r2#0.0')]);
    void q1.run(); // hangs in the upload wait: the app is "ended" here
    await wait(20);
    expect(w.native.tasks.size).toBe(1);

    const q2 = w.makeQueue(fastSleep); // restart: state from disk
    await q2.load();
    expect(q2.items[0].phase).toBe('sending'); // round 9: handed to iOS before the app ended
    await q2.run();
    await w.native.finishAll(); // the system finishes the upload
    await settle(q2);
    expect(q2.items[0].phase).toBe('uploaded');
    expect(puts(w.server)).toBe(1);
    expect(w.native.startedKeys).toHaveLength(1);
  });

  it('a lost connection during the upload gives a retry, then the file arrives', async () => {
    const w = build();
    w.files.put('/group/inbox/r3/1.png', 'third picture');
    const q = w.makeQueue(fastSleep);
    await q.add([share('/group/inbox/r3/1.png', 'c.png', 'r3#0.0')]);
    const good = w.native.perform;
    w.native.perform = async () => {
      throw new Error('offline');
    };
    await q.run();
    await settle(q);
    expect(q.items[0].status).toBe('retry');
    expect(q.items[0].phase).toBe('created');
    w.native.perform = good;
    q.items[0].nextAt = 0;
    await q.run();
    await settle(q);
    expect(q.items[0].phase).toBe('uploaded');
    expect(puts(w.server)).toBe(1);
  });

  it('the same share record twice makes one item (idempotent ingest)', async () => {
    const w = build();
    w.files.put('/group/inbox/r4/1.png', 'fourth');
    const q = w.makeQueue(fastSleep);
    await q.add([share('/group/inbox/r4/1.png', 'd.png', 'r4#0.0')]);
    await q.add([share('/group/inbox/r4/1.png', 'd.png', 'r4#0.0')]);
    expect(q.items).toHaveLength(1);
  });
});
