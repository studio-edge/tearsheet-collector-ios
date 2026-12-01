import { AtomicKV, type AtomicFs } from '../src/core/atomicKv';
import { once } from '../src/core/once';

class MemFs implements AtomicFs {
  files = new Map<string, string>();
  /** Throw after this many writes/moves (a kill). */
  killAfter = Infinity;
  ops = 0;
  private tick() {
    if (++this.ops > this.killAfter) throw new Error('killed');
  }
  async exists(p: string) {
    return this.files.has(p);
  }
  async read(p: string) {
    const t = this.files.get(p);
    if (t === undefined) throw new Error('no file');
    return t;
  }
  async write(p: string, t: string) {
    this.tick();
    this.files.set(p, t);
  }
  async move(a: string, b: string) {
    this.tick();
    this.files.set(b, this.files.get(a)!);
    this.files.delete(a);
  }
  async remove(p: string) {
    this.files.delete(p);
  }
}

describe('F3 AtomicKV: a kill at any step never loses the state', () => {
  it('a normal write and read', async () => {
    const fs = new MemFs();
    const kv = new AtomicKV(fs, (k) => `/s/${k}.json`);
    await kv.set('queue', '[1]');
    await kv.set('queue', '[1,2]');
    expect(await kv.get('queue')).toBe('[1,2]');
  });

  it('a kill after any number of operations leaves the old or the new value', async () => {
    for (let kill = 0; kill < 6; kill++) {
      const fs = new MemFs();
      const kv = new AtomicKV(fs, (k) => `/s/${k}.json`);
      await kv.set('queue', '["old"]');
      fs.ops = 0;
      fs.killAfter = kill;
      await kv.set('queue', '["new"]').catch(() => undefined);
      fs.killAfter = Infinity;
      const got = await new AtomicKV(fs, (k) => `/s/${k}.json`).get('queue');
      expect(['["old"]', '["new"]']).toContain(got);
    }
  });

  it('a main file that is cut (does not parse) is replaced by the .bak, never by an empty list', async () => {
    const fs = new MemFs();
    const kv = new AtomicKV(fs, (k) => `/s/${k}.json`);
    await kv.set('queue', '["a"]');
    await kv.set('queue', '["b"]');
    fs.files.set('/s/queue.json', '["b"'); // an in-place write killed in the middle
    expect(await kv.get('queue')).toBe('["a"]');
  });
});

describe('F3 AtomicKV: a file system error still saves the state', () => {
  it('falls back to a plain write when the safe way throws', async () => {
    const fs = new MemFs();
    fs.move = async () => {
      throw new Error('cannot replace');
    };
    const kv = new AtomicKV(fs, (k) => `/s/${k}.json`);
    await kv.set('queue', '["x"]');
    expect(await kv.get('queue')).toBe('["x"]');
  });
});

describe('F2 once: a second caller waits for the first run', () => {
  it('both callers see the loaded state', async () => {
    let loaded = false;
    const init = once(async () => {
      await new Promise((r) => setTimeout(r, 10));
      loaded = true;
    });
    const a = init();
    const seenByB = init().then(() => loaded);
    await a;
    expect(await seenByB).toBe(true);
  });
});
