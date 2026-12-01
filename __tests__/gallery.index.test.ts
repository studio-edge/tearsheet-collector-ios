import { GalleryIndex, formatDuration, haystack } from '../src/gallery';
import { GalleryStore } from '../src/gallery/store';
import type { GalleryRecord, GalleryKind, GalleryState } from '../src/gallery/types';
import type { QueueItem } from '../src/core/types';
import { MemKV } from './helpers/fakes';

const TAGS = ['Halftone', 'Collage', 'Anatomy', 'Aircraft', 'Diagram', 'Kinetic Type', 'Model', 'Luxury'];
const FOLDERS = [['Refs'], ['Refs', 'Type'], ['Work', 'Client A'], ['Work', 'Client B'], ['Inbox']];
const KINDS: GalleryKind[] = ['image', 'image', 'image', 'video', 'link'];
const STATES: GalleryState[] = ['in-library', 'in-library', 'waiting', 'uploading', 'failed'];

function makeRecords(n: number): GalleryRecord[] {
  const out: GalleryRecord[] = [];
  for (let i = 0; i < n; i++) {
    const grouped = i % 10 < 3 && i > 2;
    const g = Math.floor(i / 10) * 10;
    out.push({
      id: `r${i}`,
      createdAt: 1_700_000_000_000 + i * 1000,
      name: `Item number ${i} ${['alpha', 'bravo', 'charlie'][i % 3]}`,
      kind: KINDS[i % 5],
      state: STATES[i % 5],
      stateText: '',
      folderPath: FOLDERS[i % 5],
      tags: [TAGS[i % 8], TAGS[(i * 3) % 8]],
      rating: i % 6,
      notes: i % 7 === 0 ? `a note about ${i}` : '',
      sourceUrl: i % 3 === 0 ? `https://example.org/post/${i}` : null,
      group: grouped ? { key: `g${g}`, index: (i % 10) + 1, count: 3 } : null,
      source: 'files',
    });
  }
  return out;
}

const ms = (f: () => void) => {
  const t = process.hrtime.bigint();
  f();
  return Number(process.hrtime.bigint() - t) / 1e6;
};

describe('gallery index: 5,000 items', () => {
  const records = makeRecords(5000);
  const lines: string[] = [];
  let index!: GalleryIndex;

  it('builds the index and answers every query fast (prints the milliseconds)', () => {
    lines.push(`build index 5000 items: ${ms(() => (index = new GalleryIndex(records))).toFixed(1)} ms`);
    const cases: [string, () => unknown][] = [
      ['all, newest', () => index.query({})],
      ['all, by name', () => index.query({ sort: 'name' })],
      ['search "alpha 12"', () => index.query({ search: 'alpha 12' })],
      ['search in note "note about 70"', () => index.query({ search: 'note about 70' })],
      ['search in address "example.org/post/9"', () => index.query({ search: 'example.org/post/9' })],
      ['filter folder "Work"', () => index.query({ folder: 'Work' })],
      ['filter tag Halftone + 3 stars + video', () => index.query({ tag: 'Halftone', minStars: 3, kind: 'video' })],
      ['filter state failed', () => index.query({ state: 'failed' })],
      ['facets: folders, tags, counts', () => [index.folders(), index.tags(), index.counts()]],
    ];
    for (const [label, f] of cases) {
      const t = ms(() => f());
      lines.push(`${label}: ${t.toFixed(1)} ms`);
      expect(t).toBeLessThan(250);
    }
    // eslint-disable-next-line no-console
    console.log('GALLERY MEASURED\n' + lines.join('\n'));
  });

  it('filters by folder (sub-folders count), tag, stars, kind and state', () => {
    const work = index.query({ folder: 'Work' }).flatMap((t) => t.records);
    expect(work.length).toBe(2000);
    expect(work.every((r) => r.folderPath![0] === 'Work')).toBe(true);
    expect(index.query({ folder: 'Work / Client A' }).flatMap((t) => t.records).length).toBe(1000);
    expect(index.query({ folder: 'Refs' }).flatMap((t) => t.records).length).toBe(2000); // Refs + Refs / Type
    const star = index.query({ minStars: 5 }).flatMap((t) => t.records);
    expect(star.every((r) => r.rating === 5)).toBe(true);
    expect(index.query({ kind: 'link' }).flatMap((t) => t.records).length).toBe(1000);
    expect(index.query({ state: 'failed' }).flatMap((t) => t.records).every((r) => r.state === 'failed')).toBe(true);
    const tag = index.query({ tag: 'halftone' }).flatMap((t) => t.records);
    expect(tag.length).toBeGreaterThan(0);
    expect(tag.every((r) => r.tags.includes('Halftone'))).toBe(true);
  });

  it('searches name, note, tags and source address; all words must match', () => {
    expect(index.query({ search: 'bravo' }).flatMap((t) => t.records).every((r) => r.name.includes('bravo'))).toBe(true);
    const note = index.query({ search: 'note about 7' }).flatMap((t) => t.records);
    expect(note.map((r) => r.id)).toContain('r7');
    const tagHit = index.query({ search: 'kinetic type' }).flatMap((t) => t.records);
    expect(tagHit.length).toBeGreaterThan(0);
    const url = index.query({ search: 'example.org/post/3003' }).flatMap((t) => t.records);
    expect(url.map((r) => r.id)).toEqual(['r3003']);
    expect(index.query({ search: 'zzzz-nothing' })).toHaveLength(0);
    expect(index.query({ search: 'alpha charlie' })).toHaveLength(0); // both words in one item: none
  });

  it('shows a carousel as one tile with the slide count', () => {
    const tiles = index.query({});
    const carousel = tiles.filter((t) => t.count > 1);
    expect(carousel.length).toBeGreaterThan(0);
    const t = carousel[0];
    expect(t.count).toBe(3);
    expect(t.records.map((r) => r.group!.index)).toEqual([1, 2, 3]);
    expect(t.cover.group!.index).toBe(1);
    // 5000 records; blocks 1..499 have one group of 3 (1,497 records in 499 tiles): 5000 - 1497 + 499
    expect(tiles.length).toBe(4002);
  });

  it('sorts by date and by name', () => {
    const newest = index.query({ sort: 'newest' }).map((t) => t.cover.createdAt);
    expect([...newest].sort((a, b) => b - a)).toEqual(newest);
    const oldest = index.query({ sort: 'oldest' }).map((t) => t.cover.createdAt);
    expect([...oldest].sort((a, b) => a - b)).toEqual(oldest);
    const names = index.query({ sort: 'name' }).map((t) => t.cover.name);
    expect(names[0]).toMatch(/^Item number 0 /);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })));
  });

  it('a tile shows the worst state of its slides', () => {
    const recs = makeRecords(3).map((r, i) => ({ ...r, group: { key: 'x', index: i + 1, count: 3 }, state: (['in-library', 'failed', 'uploading'] as GalleryState[])[i] }));
    const tiles = new GalleryIndex(recs).query({});
    expect(tiles).toHaveLength(1);
    expect(tiles[0].state).toBe('failed');
  });

  it('formats a video length and builds the search text', () => {
    expect(formatDuration(12)).toBe('0:12');
    expect(formatDuration(75)).toBe('1:15');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatDuration(0)).toBe('');
    expect(haystack(records[0])).toContain('item number 0');
  });
});

describe('gallery store: 5,000 queue items', () => {
  it('syncs 5,000 queue items and a repeated sync with no change is fast (prints the milliseconds)', async () => {
    const kv = new MemKV();
    const store = new GalleryStore({ kv, files: { remove: async () => {} }, thumbs: { make: async () => null }, ops: { applyEdit: async () => 'sent', removeItem: async () => {} } });
    const items: QueueItem[] = [];
    for (let i = 0; i < 5000; i++) {
      items.push({
        id: `q${i}`,
        createdAt: 1_000_000 + i,
        phase: 'uploaded',
        status: 'queued',
        source: { type: 'file', path: `/m/${i}.jpg`, originalName: `IMG_${i}.jpg` },
        details: { tags: ['T' + (i % 20)], rating: i % 6 },
        itemSource: 'photos',
        retries: 0,
        nextAt: 0,
        meta: { v: 1, id: `q${i}`, kind: 'image', name: `IMG_${i}`, capturedAt: 1, source: 'photos', app: { version: '1', build: 'b' }, tags: ['T' + (i % 20)], rating: i % 6 },
      });
    }
    const t1 = Date.now();
    const first = await store.syncFromQueue(items, { maxThumbs: 0 });
    const d1 = Date.now() - t1;
    const t2 = Date.now();
    const second = await store.syncFromQueue(items, { maxThumbs: 0 });
    const d2 = Date.now() - t2;
    const t3 = Date.now();
    const tiles = store.query({ search: 'img_49', tag: 'T9' });
    const d3 = Date.now() - t3;
    // eslint-disable-next-line no-console
    console.log(`GALLERY MEASURED\nstore first sync 5000 items: ${d1} ms (changed ${first})\nstore repeat sync, no change: ${d2} ms (changed ${second})\nstore query after sync (index build + search + tag): ${d3} ms (${tiles.length} tiles)`);
    expect(first).toBe(5000);
    expect(second).toBe(0);
    expect(d1).toBeLessThan(3000);
    expect(d2).toBeLessThan(500);
    expect(d3).toBeLessThan(500);
    expect(JSON.parse((await kv.get('gallery.v1'))!)).toHaveLength(5000);
  });
});
