import fs from 'node:fs';
import path from 'node:path';

import { ApiError, InboxClient, parsePairingText } from '../src/core/client';
import { extractUrls, modeForShare, recordToAdds } from '../src/core/ingest';
import { resolveGenericLink, resolveInstagram } from '../src/core/resolver';
import { describeItem } from '../src/core/describe';
import { parseRecord } from '../src/inbox/record';
import { FakeServer, MemFiles } from './helpers/fakes';

const fx = (name: string) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'inbox', name), 'utf8'));
const html = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

describe('contract fixtures (same files as the server)', () => {
  it('pair request: the client sends exactly the fixture fields', async () => {
    const sent: any[] = [];
    const c = new InboxClient('https://x.test', null, async (_u, init) => {
      sent.push(JSON.parse(init!.body!));
      return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(fx('pair-answer.json')) };
    });
    const req = fx('pair-request.json');
    const { v, ...input } = req;
    const answer = await c.pair(input);
    expect(sent[0]).toEqual(req);
    expect(answer.phoneToken).toBe(fx('pair-answer.json').phoneToken);
  });

  it('item meta: createItem sends the fixture item byte-equal as JSON and reads the answer', async () => {
    const item = fx('item-image.json');
    let body = '';
    let headers: Record<string, string> = {};
    const c = new InboxClient('https://x.test', 'tsp1_t', async (_u, init) => {
      body = init!.body!;
      headers = init!.headers!;
      return { status: 201, headers: { get: () => null }, text: async () => JSON.stringify(fx('item-answer-created.json')) };
    });
    const r = await c.createItem(item);
    expect(JSON.parse(body)).toEqual(item);
    expect(headers['X-TS-Inbox-V']).toBe('1');
    expect(headers.Authorization).toBe('Bearer tsp1_t');
    expect(r.created).toBe(true);
    expect(r.upload.mode).toBe('single');
    expect(r.item.status).toBe('uploading');
  });

  it('the done answer is read', async () => {
    const c = new InboxClient('https://x.test', 't', async () => ({ status: 200, headers: { get: () => null }, text: async () => JSON.stringify(fx('item-answer-done.json')) }));
    const r = await c.createItem(fx('item-link.json'));
    expect(r.upload.mode).toBe('done');
  });

  it('every error fixture becomes an ApiError with the code and the status of error-status.json', async () => {
    const table = fx('error-status.json') as Record<string, number>;
    for (const [code, status] of Object.entries(table)) {
      const body = fs.existsSync(path.join(__dirname, 'fixtures', 'inbox', `error-${code}.json`)) ? fx(`error-${code}.json`) : { error: { code, message: 'm' } };
      const c = new InboxClient('https://x.test', 't', async () => ({ status, headers: { get: (h: string) => (h === 'retry-after' ? '7' : null) }, text: async () => JSON.stringify(body) }));
      let err: unknown;
      try {
        await c.me();
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ApiError);
      const e = err as ApiError;
      expect(e.code).toBe(code);
      expect(e.status).toBe(status);
      expect(e.retryable).toBe(status === 429 || status >= 500);
      expect(e.authFailed).toBe(status === 401);
    }
  });

  it('the carousel fixtures share one group key and indexes 1..3', () => {
    const items = [1, 2, 3].map((i) => fx(`item-carousel-${i}of3.json`));
    expect(new Set(items.map((i) => i.group.key)).size).toBe(1);
    expect(items.map((i) => i.group.index)).toEqual([1, 2, 3]);
    expect(items[0].name).toBe('studio.edge ABC123 1 of 3');
  });

  it('the video fixture needs 3 parts of 50, 50, 20 MB', () => {
    const v = fx('item-video-120mb.json');
    expect(Math.ceil(v.size / 52428800)).toBe(3);
    expect(v.size - 2 * 52428800).toBe(20 * 1024 * 1024);
  });
});

describe('pairing text', () => {
  it('parses a QR text', () => {
    const r = parsePairingText('tscollector://pair?v=1&s=https%3A%2F%2Fteam.studioedge.in&c=ABC_def-123');
    expect(r).toEqual({ v: 1, serverUrl: 'https://team.studioedge.in', code: 'ABC_def-123' });
  });
  it('accepts a local test server', () => {
    const r = parsePairingText(' tscollector://pair?v=1&s=http%3A%2F%2F192.168.1.5%3A8787%2F&c=X ');
    expect(r).toEqual({ v: 1, serverUrl: 'http://192.168.1.5:8787', code: 'X' });
  });
  it('refuses other text, a newer version and a missing code', () => {
    expect('error' in parsePairingText('hello')).toBe(true);
    expect('error' in parsePairingText('tscollector://pair?v=2&s=https%3A%2F%2Fa.b&c=X')).toBe(true);
    expect('error' in parsePairingText('tscollector://pair?v=1&s=https%3A%2F%2Fa.b')).toBe(true);
  });
});

describe('catalog cache', () => {
  it('reads the catalog with an etag and sends If-None-Match; 304 gives null', async () => {
    const server = new FakeServer();
    server.catalog = { ...fx('catalog.json'), etag: 'e1e1e1' };
    const files = new MemFiles();
    const c = new InboxClient('https://x.test', server.token, server.fetch, server.uploader(files), files);
    const first = await c.catalog();
    expect(first?.folders).toHaveLength(3);
    expect(first?.tags).toHaveLength(4);
    expect(first?.etag).toBe('e1e1e1');
    expect(await c.catalog(first!.etag)).toBeNull();
    expect(await c.me().then((m) => m.catalogEtag)).toBe('e1e1e1');
  });
  it('no catalog yet (404) gives null', async () => {
    const server = new FakeServer();
    const c = new InboxClient('https://x.test', server.token, server.fetch);
    expect(await c.catalog()).toBeNull();
  });
});

describe('ingest of share records', () => {
  const rec = (over: object) =>
    parseRecord(JSON.stringify({ id: 'R1', savedAt: '', extensionBundleId: '', appGroup: '', items: [], attachments: [], ...over }))!;

  it('a file attachment becomes a file source with the group folder path', () => {
    const r = rec({ attachments: [{ itemIndex: 0, attachmentIndex: 0, kind: 'file', registeredTypeIdentifiers: ['public.jpeg'], file: { name: 'file-1.jpg', originalName: 'IMG_1.JPG', size: 5 } }] });
    const { adds } = recordToAdds(r, 'file:///g/inbox/R1/');
    expect(adds).toHaveLength(1);
    expect(adds[0].source).toMatchObject({ type: 'file', path: 'file:///g/inbox/R1/file-1.jpg', originalName: 'IMG_1.JPG' });
    expect(adds[0].srcKey).toBe('R1#0.0');
  });

  it('several files are one group', () => {
    const a = (i: number) => ({ itemIndex: 0, attachmentIndex: i, kind: 'file', registeredTypeIdentifiers: [], file: { name: `file-${i}.jpg`, originalName: `a${i}.jpg`, size: 1 } });
    const { adds } = recordToAdds(rec({ attachments: [a(0), a(1), a(2)] }), '/d');
    expect(adds.map((x) => x.pending?.group)).toEqual([
      { key: 'share:R1', index: 1, count: 3 },
      { key: 'share:R1', index: 2, count: 3 },
      { key: 'share:R1', index: 3, count: 3 },
    ]);
  });

  it('a url and the same url in text count once; a file url is skipped', () => {
    const { adds } = recordToAdds(
      rec({
        attachments: [
          { itemIndex: 0, attachmentIndex: 0, kind: 'url', registeredTypeIdentifiers: [], url: 'https://www.instagram.com/p/AbC/?igsh=1' },
          { itemIndex: 0, attachmentIndex: 1, kind: 'text', registeredTypeIdentifiers: [], text: 'look https://www.instagram.com/p/AbC/?igsh=1' },
          { itemIndex: 0, attachmentIndex: 2, kind: 'url', registeredTypeIdentifiers: [], url: 'file:///x', isFileUrl: true },
        ],
      }),
      '/d',
    );
    expect(adds).toHaveLength(1);
    expect(adds[0].source).toEqual({ type: 'link', url: 'https://www.instagram.com/p/AbC/?igsh=1' });
  });

  it('Auto Save drops details; Add Details keeps them', () => {
    const base = { attachments: [{ itemIndex: 0, attachmentIndex: 0, kind: 'url', registeredTypeIdentifiers: [], url: 'https://a.b/c' }] };
    const details = { folderId: 'f1', tags: ['x'], rating: 3, notes: 'n' };
    expect(recordToAdds(rec({ ...base, mode: 'auto', details }), '/d').adds[0].details).toEqual({});
    expect(recordToAdds(rec({ ...base, mode: 'details', details }), '/d').adds[0].details).toMatchObject({ folderId: 'f1', tags: ['x'], rating: 3, notes: 'n' });
  });

  it('text from the content text is used when nothing else exists; empty share reports a problem', () => {
    const r1 = recordToAdds(rec({ items: [{ index: 0, contentText: 'see https://example.com/page.' }] }), '/d');
    expect(r1.adds[0].source).toEqual({ type: 'link', url: 'https://example.com/page' });
    const r2 = recordToAdds(rec({}), '/d');
    expect(r2.adds).toHaveLength(0);
    expect(r2.problems.length).toBe(1);
  });

  it('an attachment with an error is reported, not queued', () => {
    const r = recordToAdds(rec({ attachments: [{ itemIndex: 0, attachmentIndex: 0, kind: 'file', registeredTypeIdentifiers: [], error: 'copy failed' }] }), '/d');
    expect(r.adds).toHaveLength(0);
    expect(r.problems[0]).toMatch(/copy failed/);
  });

  it('extractUrls and the Instagram rule of the save mode', () => {
    expect(extractUrls('a https://x.y/z), b')).toEqual(['https://x.y/z']);
    expect(modeForShare('details', true, ['https://www.instagram.com/p/A/'])).toBe('auto');
    expect(modeForShare('details', false, ['https://www.instagram.com/p/A/'])).toBe('details');
    expect(modeForShare('auto', false, [])).toBe('auto');
  });
});

describe('resolver on recorded pages', () => {
  const pageFetch = (map: Record<string, { status: number; body: string; ct?: string }>) => async (url: string) => {
    const hit = map[url];
    if (!hit) throw new Error('no page ' + url);
    return { status: hit.status, text: async () => hit.body, headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? (hit.ct ?? 'text/html') : null) } };
  };

  it('reel: the embed page gives a video slide', async () => {
    const r = await resolveInstagram('https://www.instagram.com/reel/RL1/', pageFetch({ 'https://www.instagram.com/p/RL1/embed/captioned/': { status: 200, body: html('embed-video.html') } }), async () => {});
    expect(r.ok).toBe(true);
    expect(r.slides).toHaveLength(1);
    expect(r.slides[0].kind).toBe('video');
    expect(r.slides[0].url).toMatch(/\.mp4/);
    expect(r.methodId).toBe('embed-captioned');
  });

  it('falls to the next method when the first gives nothing', async () => {
    const pages = {
      'https://www.instagram.com/p/FB1/embed/captioned/': { status: 404, body: '' },
      'https://www.instagram.com/p/FB1/media/?size=l': { status: 200, body: '', ct: 'image/jpeg' },
      'https://www.instagram.com/p/FB1/': { status: 200, body: '<html></html>' },
    };
    const r = await resolveInstagram('https://www.instagram.com/p/FB1/', pageFetch(pages), async () => {});
    expect(r.ok).toBe(true);
    expect(r.methodId).toBe('media-size-l');
    expect(r.slides[0].coverOnly).toBe(true);
    expect(r.tried.map((t) => t.methodId)).toEqual(['embed-captioned', 'post-page-iphone-ua', 'media-size-l']);
  });

  it('stops at once on 429 (study step 2, F8)', async () => {
    const pages = {
      'https://www.instagram.com/p/FB2/embed/captioned/': { status: 429, body: '' },
      'https://www.instagram.com/p/FB2/media/?size=l': { status: 200, body: '', ct: 'image/jpeg' },
    };
    const r = await resolveInstagram('https://www.instagram.com/p/FB2/', pageFetch(pages), async () => {});
    expect(r.ok).toBe(false);
    expect(r.tried.map((t) => t.status)).toEqual([429]);
  });

  it('waits between page requests (the study asks for 3 s)', async () => {
    let pauses = 0;
    await resolveInstagram('https://www.instagram.com/p/ZZ/', pageFetch({}), async () => {
      pauses++;
    });
    expect(pauses).toBe(2);
  });

  it('other pages: og:image, og:video, direct file and relative addresses', async () => {
    const page = (inner: string) => ({ 'https://s.test/a': { status: 200, body: `<html><head><title>T</title>${inner}</head></html>` } });
    let r = await resolveGenericLink('https://s.test/a', pageFetch(page('<meta property="og:image" content="/img/x.jpg?a=1&amp;b=2">')));
    expect(r.slides).toEqual([{ url: 'https://s.test/img/x.jpg?a=1&b=2', kind: 'image' }]);
    r = await resolveGenericLink('https://s.test/a', pageFetch(page('<meta property="og:video" content="https://v.test/c.mp4"><meta property="og:image" content="https://v.test/c.jpg">')));
    expect(r.slides[0]).toEqual({ url: 'https://v.test/c.mp4', kind: 'video' });
    r = await resolveGenericLink('https://s.test/pic.png', pageFetch({}));
    expect(r.slides).toEqual([{ url: 'https://s.test/pic.png', kind: 'image' }]);
    r = await resolveGenericLink('https://s.test/a', pageFetch(page('')));
    expect(r.ok).toBe(false);
    expect(r.title).toBe('T');
  });
});

describe('describeItem', () => {
  it('says the right words for each state', () => {
    const base: any = { id: 'abcdefgh-1', createdAt: 0, phase: 'new', status: 'queued', source: { type: 'link', url: 'https://a.b' }, details: {}, itemSource: 'share', retries: 0, nextAt: 0 };
    expect(describeItem(base).state).toBe('Reading the link');
    expect(describeItem({ ...base, phase: 'uploaded' }).state).toMatch(/Waiting for the PC/);
    expect(describeItem({ ...base, status: 'attention', reason: 'too big' }).state).toBe('Needs attention: too big');
    expect(describeItem({ ...base, status: 'done', phase: 'done', libraryAt: Date.UTC(2026, 11, 1, 10, 30), libraryName: 'X' }).state).toBe('In the library since 2026-12-01 10:30 (X)');
  });
});
