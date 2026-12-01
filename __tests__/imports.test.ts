import { filterFolders, folderOptions, parseTags, suggestTags } from '../src/gallery/folders';
import { LinkCenter } from '../src/imports/linkCenter';
import { importPicked, reportText, storedName, type Picked } from '../src/imports/importFlow';
import { normalizeKey, parseLinks } from '../src/imports/links';
import { embedUrl, fixture, world } from './helpers/world';
import { GalleryStore } from '../src/gallery/store';

describe('link parser', () => {
  it('takes links one per line', () => {
    const r = parseLinks('https://a.example.com/x\nhttps://b.example.com/y\n');
    expect(r.links.map((l) => l.url)).toEqual(['https://a.example.com/x', 'https://b.example.com/y']);
  });

  it('takes links out of messy free text (words, brackets, quotes, markdown, punctuation, zero-width marks)', () => {
    const text = [
      'Look at this: https://www.instagram.com/p/AbC123/?igsh=xyz, great one!',
      '(see https://example.com/a_(b)) and "https://example.org/q?x=1&y=2".',
      '[my pic](https://pics.example.net/1.jpg)',
      '<https://example.com/angle>',
      'bare: www.example.co.uk/page. And instagram.com/reel/ZZ9/ too',
      'zero​width https://zw.example.com/​path',
      'glued https://g1.example.com/ahttps://g2.example.com/b',
      'not a link: foo.bar, e.g. or 3.5 and mailto:me@example.com',
    ].join('\n');
    const urls = parseLinks(text).links.map((l) => l.url);
    expect(urls).toContain('https://www.instagram.com/p/AbC123/?igsh=xyz');
    expect(urls).toContain('https://example.com/a_(b)');
    expect(urls).toContain('https://example.org/q?x=1&y=2');
    expect(urls).toContain('https://pics.example.net/1.jpg');
    expect(urls).toContain('https://example.com/angle');
    expect(urls).toContain('https://www.example.co.uk/page');
    expect(urls).toContain('https://instagram.com/reel/ZZ9/');
    expect(urls).toContain('https://zw.example.com/path');
    expect(urls).toContain('https://g1.example.com/a');
    expect(urls).toContain('https://g2.example.com/b');
    expect(urls.some((u) => u.includes('foo.bar') || u.includes('mailto'))).toBe(false);
    expect(urls).toHaveLength(10);
  });

  it('joins doubles: tracking parameters, www, a trailing slash and the Instagram user path do not make a new link', () => {
    const text = [
      'https://www.instagram.com/p/AbC123/?igsh=1',
      'https://instagram.com/p/AbC123',
      'https://www.instagram.com/someone/p/AbC123/',
      'https://example.com/a?utm_source=x&b=2',
      'https://www.example.com/a/?b=2&fbclid=9',
      'https://example.com/a?b=3',
    ].join('\n');
    const r = parseLinks(text);
    expect(r.links.map((l) => l.key)).toEqual(['instagram.com/p/AbC123', 'example.com/a?b=2', 'example.com/a?b=3']);
    expect(r.doubles).toBe(3);
  });

  it('keeps the case of an Instagram code and lowers the host', () => {
    expect(normalizeKey('https://WWW.Instagram.com/p/AbC123/')).toBe('instagram.com/p/AbC123');
    expect(normalizeKey('https://www.instagram.com/p/abc123/')).not.toBe(normalizeKey('https://www.instagram.com/p/ABC123/'));
  });

  it('returns nothing for text without a link', () => {
    expect(parseLinks('').links).toHaveLength(0);
    expect(parseLinks('no links here, only words. v1.2 and a.b').links).toHaveLength(0);
  });

  it('parses 2,000 pasted lines fast', () => {
    const text = Array.from({ length: 2000 }, (_, i) => `see https://example.com/p/${i}?utm_source=a – nice`).join('\n');
    const t = Date.now();
    const r = parseLinks(text);
    const d = Date.now() - t;
    // eslint-disable-next-line no-console
    console.log(`IMPORT MEASURED parse 2000 pasted lines: ${d} ms`);
    expect(r.links).toHaveLength(2000);
    expect(d).toBeLessThan(500);
  });
});

describe('Import Center', () => {
  it('puts each link in the queue in order, joins doubles, and shows each state and result', async () => {
    const w = world();
    w.webPages.set(embedUrl('SNG456'), { status: 200, body: fixture('embed-single.html') });
    const lc = new LinkCenter({ kv: w.kv, queue: w.q, uuid: () => 'e' + Math.random().toString(16).slice(2), now: () => w.now.t });
    const text = 'one https://www.instagram.com/p/SNG456/?igsh=1\nplain https://example.org/page\n again https://instagram.com/p/SNG456';
    const rep = await lc.addText(text, { tags: ['batch'] });
    expect(rep).toEqual({ added: 2, joined: 1, invalid: 0 });
    // the same link again later is joined too
    expect((await lc.addText('https://example.org/page/', {})).added).toBe(0);
    expect(w.q.items).toHaveLength(2);
    expect(w.q.items[0].source).toMatchObject({ type: 'link', url: 'https://www.instagram.com/p/SNG456/?igsh=1' });
    expect(w.q.items[0].itemSource).toBe('import-center');
    expect(lc.rows().map((r) => r.state)).toEqual(['waiting', 'waiting']);

    // one link has a page (bookmark), the Instagram post has a picture whose download fails with 403 = failed
    w.webPages.set('https://example.org/page', { status: 200, body: '<html><title>Page</title></html>' });
    await w.q.run();
    const failing = w.q.items.find((i) => i.source.type === 'remote');
    if (failing?.source.type !== 'remote') throw new Error('no remote item');
    w.files.downloads.set(failing.source.url, { status: 403, contentType: null, bytes: new Uint8Array() });
    w.now.t += 3_600_000;
    await w.q.run(); // the first 403 reads the post again (old address); the second one needs attention
    w.now.t += 3_600_000;
    await w.q.run();
    let rows = lc.rows();
    expect(rows[0].state).toBe('failed');
    expect(rows[0].canRetry).toBe(true);
    expect(rows[0].result.length).toBeGreaterThan(5);
    expect(rows[1].state).toBe('sent');
    expect(rows[1].result).toMatch(/Link sent/);
    const sum = lc.summary();
    expect(sum).toMatchObject({ total: 2, failed: 1, sent: 1 });

    // Try again after the cause is gone
    w.files.downloads.set(failing.source.url, { status: 200, contentType: 'image/jpeg', bytes: new TextEncoder().encode('JPEG') });
    expect(await lc.retryAllFailed()).toBe(1);
    await w.q.run();
    rows = lc.rows();
    expect(rows[0].state).toBe('sent');
    expect(rows[0].result).toMatch(/Sent \(picture\)/);

    // the PC adds both
    for (const it of w.q.items) w.server.libraryImport(it.id, 'Lib ' + it.id.slice(-2));
    await w.q.refreshStatus();
    rows = lc.rows();
    expect(rows.map((r) => r.state)).toEqual(['in-library', 'in-library']);
    expect(rows[0].result).toMatch(/Saved in the library: picture/);
    expect(rows[1].result).toMatch(/Link saved in the library/);

    // the list is stored and a finished link can be cleared
    const lc2 = new LinkCenter({ kv: w.kv, queue: w.q, uuid: () => 'x', now: () => 0 });
    await lc2.load();
    expect(lc2.entries).toHaveLength(2);
    expect(await lc2.clearFinished()).toBe(2);
    expect(lc2.entries).toHaveLength(0);
  });

  it('a site that does not answer waits to try again; Remove takes the link out of the queue', async () => {
    const w = world();
    const lc = new LinkCenter({ kv: w.kv, queue: w.q, uuid: () => 'u1', now: () => 0 });
    await lc.addText('https://example.org/offline', {});
    await w.q.run();
    const row = lc.rows()[0];
    expect(row.state).toBe('waiting');
    expect(row.result).toMatch(/Will try again: No connection to the site/);
    await lc.remove(row.entry.id);
    expect(lc.entries).toHaveLength(0);
    expect(w.q.items).toHaveLength(0);
  });

  it('no link in the text adds nothing', async () => {
    const w = world();
    const lc = new LinkCenter({ kv: w.kv, queue: w.q, uuid: () => 'u1', now: () => 0 });
    expect(await lc.addText('hello there', {})).toEqual({ added: 0, joined: 0, invalid: 0 });
  });
});

describe('Photos and Files import (mocked pickers)', () => {
  const picked: Picked[] = [
    { uri: 'file:///tmp/picker/IMG_0001.HEIC', name: 'IMG_0001.HEIC', mime: 'image/heic' },
    { uri: 'file:///tmp/picker/IMG_0002.JPG', name: 'IMG_0002.JPG', mime: 'image/jpeg' },
    { uri: 'file:///tmp/picker/clip.mov', name: 'clip.mov', mime: 'video/quicktime' },
    { uri: 'file:///tmp/picker/notes.pdf', name: 'notes.pdf', mime: 'application/pdf' },
  ];

  it('copies each picked file, queues it, converts HEIC to JPEG before the hash, and uploads', async () => {
    const w = world();
    for (const p of picked) w.files.put(p.uri, 'data of ' + p.name);
    const env = {
      queue: w.q,
      files: { copy: async (from: string, to: string) => w.files.put(to, w.files.files.get(from)!), mkdirs: async () => {}, remove: async (p: string) => w.files.remove(p) },
      mediaDir: '/app/media',
      uuid: (() => { let n = 0; return () => `u${++n}`; })(),
    };
    const rep = await importPicked(env, picked, { tags: ['Imported'], rating: 3, folderId: 'f1', folderPath: ['Refs'] }, 'photos');
    // a PDF is not a picture or video: skipped on the Photos route
    expect(rep.added).toBe(3);
    expect(rep.skipped).toEqual([{ name: 'notes.pdf', reason: 'Not a picture or a video.' }]);
    expect(reportText(rep)).toMatch(/3 item\(s\) added/);
    expect(w.q.items.every((i) => i.itemSource === 'photos' && i.details.tags![0] === 'Imported')).toBe(true);
    await w.q.run();
    expect(w.files.heicConverted).toHaveLength(1);
    const metas = [...w.server.items.values()].map((i) => i.meta);
    expect(metas).toHaveLength(3);
    const heic = metas.find((m) => m.name === 'IMG_0001')!;
    expect(heic.mime).toBe('image/jpeg');
    expect(heic.fileName).toBe('IMG_0001.jpg');
    expect(heic.kind).toBe('image');
    expect(metas.find((m) => m.name === 'clip')!.kind).toBe('video');
    expect(metas.every((m) => m.rating === 3 && m.folderPath[0] === 'Refs' && m.source === 'photos')).toBe(true);
    // the gallery shows them
    const store = new GalleryStore({ kv: w.kv, files: { remove: async () => {} }, thumbs: { make: async () => null }, ops: { applyEdit: async () => 'sent', removeItem: async () => {} } });
    await store.syncFromQueue(w.q.items);
    expect(store.query({ kind: 'video' })).toHaveLength(1);
  });

  it('the Files route accepts any file; a cancelled pick adds nothing; a copy error is reported, not lost', async () => {
    const w = world();
    w.files.put('file:///tmp/picker/notes.pdf', 'pdf');
    const env = {
      queue: w.q,
      files: {
        copy: async (from: string, to: string) => {
          if (from.includes('bad')) throw new Error('disk full');
          w.files.put(to, w.files.files.get(from)!);
        },
        mkdirs: async () => {},
        remove: async () => {},
      },
      mediaDir: '/app/media',
      uuid: () => 'u',
    };
    expect((await importPicked(env, [], {}, 'files')).added).toBe(0);
    const rep = await importPicked(env, [{ uri: 'file:///tmp/picker/notes.pdf', name: 'notes.pdf' }, { uri: 'file:///tmp/bad.png', name: 'bad.png' }], {}, 'files');
    expect(rep.added).toBe(1);
    expect(rep.skipped).toEqual([{ name: 'bad.png', reason: 'Could not copy the file: disk full' }]);
    await w.q.run();
    expect([...w.server.items.values()][0].meta.kind).toBe('file');
  });

  it('gives a stored name an extension when the picker name has none', () => {
    expect(storedName({ uri: 'file:///a/b/abc.heic', name: 'Photo' })).toBe('Photo.heic');
    expect(storedName({ uri: 'file:///a/b/x', name: 'Movie', mime: 'video/quicktime' })).toBe('Movie.mov');
    expect(storedName({ uri: 'file:///a/b/x.png', name: 'a/b:c.png' })).toBe('a_b_c.png');
  });
});

describe('folder and tag helpers', () => {
  const catalog = {
    folders: [
      { id: 'a', parentId: null, name: 'Refs' },
      { id: 'b', parentId: 'a', name: 'Type' },
      { id: 'c', parentId: null, name: 'Work' },
      { id: 'loop1', parentId: 'loop2', name: 'L1' },
      { id: 'loop2', parentId: 'loop1', name: 'L2' },
    ],
    tags: [{ name: 'Halftone', count: 5 }, { name: 'Collage', count: 9 }, { name: 'Halo', count: 1 }],
  };
  it('builds folder paths (also with a loop in the data) and filters them', () => {
    const o = folderOptions(catalog);
    expect(o.find((x) => x.id === 'b')!.text).toBe('Refs / Type');
    expect(o.length).toBe(5);
    expect(filterFolders(o, 'refs type').map((x) => x.id)).toEqual(['b']);
    expect(filterFolders(o, '')).toHaveLength(5);
    expect(folderOptions(null)).toEqual([]);
  });
  it('parses tags and suggests from the catalog', () => {
    expect(parseTags('a, B; #c\n a ,,')).toEqual(['a', 'B', 'c']);
    expect(suggestTags(catalog, 'ha', [])).toEqual(['Halftone', 'Halo']);
    expect(suggestTags(catalog, '', ['collage'])).toEqual(['Halftone', 'Halo']);
    expect(suggestTags(catalog, 'x, ha', ['x'])).toEqual(['Halftone', 'Halo']);
  });
});
