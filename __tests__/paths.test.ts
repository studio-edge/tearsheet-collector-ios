import { InboxClient } from '../src/core/client';
import { canonicalPath, containerOf, fromStoredPath, pathVariants, rebaseContainer, samePath, toStoredPath } from '../src/core/paths';
import { Queue, type QueueEnv } from '../src/core/queue';
import { FakeServer, MemFiles, MemKV } from './helpers/fakes';

const OLD = '062AD625-FC9B-4CC7-B23F-78D263A92AA5';
const NEW = '9B1C7E40-1111-4222-8333-ABCDEF012345';
const GROUP_PRIVATE = (u: string) => `/private/var/mobile/Containers/Shared/AppGroup/${u}`;
const GROUP_URL = (u: string) => `file:///var/mobile/Containers/Shared/AppGroup/${u}/`;
const DATA_URL = (u: string) => `file:///var/mobile/Containers/Data/Application/${u}/Documents/`;

describe('path forms of a real iPhone (fix round 3)', () => {
  it('the two spellings of the App Group folder are the same path', () => {
    expect(samePath(GROUP_PRIVATE(OLD), GROUP_URL(OLD))).toBe(true);
    expect(canonicalPath(GROUP_URL(OLD))).toBe(`/var/mobile/Containers/Shared/AppGroup/${OLD}`);
    expect(canonicalPath(GROUP_PRIVATE(OLD) + '/')).toBe(`/var/mobile/Containers/Shared/AppGroup/${OLD}`);
    expect(samePath(GROUP_URL(OLD), GROUP_URL(NEW))).toBe(false);
  });

  it('a percent code and a double slash do not make a different path', () => {
    expect(samePath('file:///var/mobile/a%20b//c.png', '/private/var/mobile/a b/c.png')).toBe(true);
  });

  it('lists every spelling for a diagnostic', () => {
    const v = pathVariants(GROUP_URL(OLD) + 'inbox/x/1.jpg');
    expect(v).toContain(`/var/mobile/Containers/Shared/AppGroup/${OLD}/inbox/x/1.jpg`);
    expect(v).toContain(`/private/var/mobile/Containers/Shared/AppGroup/${OLD}/inbox/x/1.jpg`);
    expect(v.some((x) => x.startsWith('file://'))).toBe(true);
  });

  it('knows the container kind and id', () => {
    expect(containerOf(GROUP_PRIVATE(OLD) + '/state')).toEqual({ kind: 'Shared/AppGroup', uuid: OLD });
    expect(containerOf(DATA_URL(OLD))).toEqual({ kind: 'Data/Application', uuid: OLD });
    expect(containerOf('/tmp/x')).toBeNull();
  });

  it('a path of an earlier install is moved to the container of this run, in any spelling', () => {
    const roots = [DATA_URL(NEW), GROUP_URL(NEW)];
    expect(rebaseContainer(`${GROUP_PRIVATE(OLD)}/inbox/r1/1.jpg`, roots)).toBe(`${GROUP_PRIVATE(NEW)}/inbox/r1/1.jpg`);
    expect(rebaseContainer(`${GROUP_URL(OLD)}inbox/r1/1.jpg`, roots)).toBe(`${GROUP_URL(NEW)}inbox/r1/1.jpg`);
    expect(rebaseContainer(`${DATA_URL(OLD)}media/a.jpg`, roots)).toBe(`${DATA_URL(NEW)}media/a.jpg`);
    // the kind must fit: an App Group path is not moved into the app data container
    expect(rebaseContainer(`${GROUP_URL(OLD)}x`, [DATA_URL(NEW)])).toBe(`${GROUP_URL(OLD)}x`);
    // a path of this run stays
    expect(rebaseContainer(`${GROUP_URL(NEW)}x`, roots)).toBe(`${GROUP_URL(NEW)}x`);
    expect(rebaseContainer('/tmp/other.png', roots)).toBe('/tmp/other.png');
  });
});

describe('the queue finds a file of an earlier install', () => {
  it('uploads a share file whose stored path has an old container id', async () => {
    const kv = new MemKV();
    const files = new MemFiles();
    const server = new FakeServer();
    let n = 0;
    const roots = [DATA_URL(NEW), GROUP_URL(NEW)];
    const env: QueueEnv = {
      kv,
      files,
      fetch: async () => {
        throw new Error('offline web');
      },
      client: () => new InboxClient('https://team.test', server.token, server.fetch, server.uploader(files), files),
      now: () => 1_000_000,
      uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      mediaDir: `${DATA_URL(NEW)}media`.replace(/\/media$/, '/media'),
      scratchDir: `${DATA_URL(NEW)}parts`,
      app: { version: '0.1.0', build: 'build-9' },
      pause: async () => {},
      resolvePath: (p) => rebaseContainer(p, roots),
    };
    const q = new Queue(env);
    const newPath = `${GROUP_URL(NEW)}inbox/r1/file-1.jpg`;
    const oldPath = `${GROUP_URL(OLD)}inbox/r1/file-1.jpg`;
    files.put(newPath, 'a picture');
    await q.add([{ source: { type: 'file', path: oldPath, originalName: 'a.jpg' }, details: {}, itemSource: 'share', srcKey: 'k1', recordDir: `${GROUP_URL(OLD)}inbox/r1` }]);
    await q.run();
    expect(q.items[0].phase).toBe('uploaded');
    expect(q.items[0].status).not.toBe('attention');
    expect([...server.items.values()][0].status).toBe('ready');
  });

  it('without the rule the same item fails with a history that shows every spelling', async () => {
    const kv = new MemKV();
    const files = new MemFiles();
    const server = new FakeServer();
    const env: QueueEnv = {
      kv,
      files,
      fetch: async () => {
        throw new Error('offline web');
      },
      client: () => new InboxClient('https://team.test', server.token, server.fetch, server.uploader(files), files),
      now: () => 1_000_000,
      uuid: () => '00000000-0000-4000-8000-000000000001',
      mediaDir: `${DATA_URL(NEW)}media`,
      scratchDir: `${DATA_URL(NEW)}parts`,
      app: { version: '0.1.0', build: 'build-9' },
      pause: async () => {},
    };
    const q = new Queue(env);
    await q.add([{ source: { type: 'file', path: `${GROUP_URL(OLD)}inbox/r1/file-1.jpg`, originalName: 'a.jpg' }, details: {}, itemSource: 'share', srcKey: 'k2' }]);
    await q.run();
    expect(q.items[0].status).toBe('attention');
    const line = q.items[0].history!.find((h) => h.step === 'prepare')!;
    expect((line.native ?? '').split('=false').length - 1).toBeGreaterThanOrEqual(3);
  });
});

describe('G5: no container id in the stored path', () => {
  const roots = { doc: DATA_URL(NEW), grp: GROUP_URL(NEW) };
  it('stores a path inside a container as a relative path and gives it back in this run', () => {
    expect(toStoredPath(`${GROUP_PRIVATE(NEW)}/inbox/r1/1.jpg`, roots)).toBe('grp:inbox/r1/1.jpg');
    expect(toStoredPath(`${GROUP_URL(NEW)}inbox/r1/1.jpg`, roots)).toBe('grp:inbox/r1/1.jpg');
    expect(toStoredPath(`${DATA_URL(NEW)}media/a.jpg`, roots)).toBe('doc:media/a.jpg');
    expect(toStoredPath('/tmp/x.png', roots)).toBe('/tmp/x.png');
    expect(fromStoredPath('grp:inbox/r1/1.jpg', roots)).toBe(`${GROUP_URL(NEW)}inbox/r1/1.jpg`.replace('//inbox', '/inbox'));
    expect(fromStoredPath('doc:media/a.jpg', roots)).toBe(`${DATA_URL(NEW)}media/a.jpg`);
  });
  it('an absolute path of an earlier install (old container id, old build) still resolves', () => {
    expect(fromStoredPath(`${GROUP_URL(OLD)}inbox/r1/1.jpg`, roots)).toBe(`${GROUP_URL(NEW)}inbox/r1/1.jpg`);
  });
  it('the queue stores the relative form', async () => {
    const files = new MemFiles();
    const server = new FakeServer();
    const env: QueueEnv = {
      kv: new MemKV(),
      files,
      fetch: async () => {
        throw new Error('offline');
      },
      client: () => new InboxClient('https://team.test', server.token, server.fetch, server.uploader(files), files),
      now: () => 1,
      uuid: () => '00000000-0000-4000-8000-000000000009',
      mediaDir: `${DATA_URL(NEW)}media`,
      scratchDir: `${DATA_URL(NEW)}parts`,
      app: { version: '0.1.0', build: 'b' },
      pause: async () => {},
      storePath: (p) => toStoredPath(p, roots),
      resolvePath: (p) => fromStoredPath(p, roots),
    };
    const q = new Queue(env);
    await q.add([{ source: { type: 'file', path: `${GROUP_PRIVATE(NEW)}/inbox/r1/a.jpg`, originalName: 'a.jpg' }, details: {}, itemSource: 'share', srcKey: 's', recordDir: `${GROUP_PRIVATE(NEW)}/inbox/r1` }]);
    expect(q.items[0].source).toMatchObject({ type: 'file', path: 'grp:inbox/r1/a.jpg' });
    expect(q.items[0].recordDir).toBe('grp:inbox/r1');
  });
});
