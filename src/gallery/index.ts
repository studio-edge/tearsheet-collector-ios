// Filter, sort and search over the gallery records. Pure code, built to stay fast with 5,000 items.
import type { GalleryKind, GalleryQuery, GalleryRecord, GalleryState, Tile } from './types';

export function folderText(path: string[] | null | undefined): string {
  return path && path.length ? path.join(' / ') : '';
}

/** Lower-case text that the search looks in: name, note, tags, source address and more. */
export function haystack(r: GalleryRecord): string {
  return [r.name, r.notes, r.tags.join(' '), r.sourceUrl, r.pageUrl, r.author, r.caption, folderText(r.folderPath), r.libraryName]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
}

const STATE_RANK: Record<GalleryState, number> = { failed: 3, uploading: 2, waiting: 1, 'in-library': 0 };

export class GalleryIndex {
  private hay = new Map<string, string>();
  constructor(public records: GalleryRecord[]) {
    for (const r of records) this.hay.set(r.id, haystack(r));
  }

  query(q: GalleryQuery = {}): Tile[] {
    const words = (q.search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const folder = q.folder ? q.folder.toLowerCase() : null;
    const tag = q.tag ? q.tag.toLowerCase() : null;
    const minStars = q.minStars ?? 0;
    const matched: GalleryRecord[] = [];
    for (const r of this.records) {
      if (q.kind && r.kind !== q.kind) continue;
      if (q.state && r.state !== q.state) continue;
      if (minStars > 0 && r.rating < minStars) continue;
      if (folder) {
        const f = folderText(r.folderPath).toLowerCase();
        if (f !== folder && !f.startsWith(folder + ' / ')) continue;
      }
      if (tag && !r.tags.some((t) => t.toLowerCase() === tag)) continue;
      if (words.length) {
        const h = this.hay.get(r.id) ?? '';
        let ok = true;
        for (const w of words) {
          if (!h.includes(w)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
      }
      matched.push(r);
    }
    const tiles = new Map<string, Tile>();
    for (const r of matched) {
      const key = r.group && r.group.count > 1 ? `g:${r.group.key}` : `i:${r.id}`;
      const t = tiles.get(key);
      if (!t) tiles.set(key, { key, cover: r, records: [r], count: 1, state: r.state });
      else {
        t.records.push(r);
        t.count++;
        if (STATE_RANK[r.state] > STATE_RANK[t.state]) t.state = r.state;
        if ((r.group?.index ?? 0) < (t.cover.group?.index ?? 0)) t.cover = r;
      }
    }
    const out = [...tiles.values()];
    for (const t of out) if (t.records.length > 1) t.records.sort((a, b) => (a.group?.index ?? 0) - (b.group?.index ?? 0));
    const sort = q.sort ?? 'newest';
    if (sort === 'newest') out.sort((a, b) => b.cover.createdAt - a.cover.createdAt || (a.cover.group?.index ?? 0) - (b.cover.group?.index ?? 0));
    else if (sort === 'oldest') out.sort((a, b) => a.cover.createdAt - b.cover.createdAt || (a.cover.group?.index ?? 0) - (b.cover.group?.index ?? 0));
    else out.sort((a, b) => a.cover.name.localeCompare(b.cover.name, undefined, { sensitivity: 'base', numeric: true }));
    return out;
  }

  /** All slides of a carousel, in order, whatever the filter says. */
  members(groupKey: string): GalleryRecord[] {
    return this.records.filter((r) => r.group?.key === groupKey).sort((a, b) => (a.group?.index ?? 0) - (b.group?.index ?? 0));
  }

  folders(): { path: string; count: number }[] {
    const m = new Map<string, number>();
    for (const r of this.records) {
      const f = folderText(r.folderPath);
      if (f) m.set(f, (m.get(f) ?? 0) + 1);
    }
    return [...m].map(([path, count]) => ({ path, count })).sort((a, b) => a.path.localeCompare(b.path));
  }

  tags(): { name: string; count: number }[] {
    const m = new Map<string, { name: string; count: number }>();
    for (const r of this.records) {
      for (const t of r.tags) {
        const k = t.toLowerCase();
        const e = m.get(k);
        if (e) e.count++;
        else m.set(k, { name: t, count: 1 });
      }
    }
    return [...m.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  counts(): Record<GalleryState, number> & Record<GalleryKind, number> {
    const c = { waiting: 0, uploading: 0, 'in-library': 0, failed: 0, image: 0, video: 0, link: 0, file: 0 };
    for (const r of this.records) {
      c[r.state]++;
      c[r.kind]++;
    }
    return c;
  }
}

/** "0:12" for a video length in seconds. */
export function formatDuration(sec: number | undefined | null): string {
  if (!sec || sec < 0) return '';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}
