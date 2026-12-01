// The phone's own store of what it saved (DECISIONS item 10: the PC library is the store of record;
// this store is what the phone remembers). Built from the queue items; keeps its own copy of folder,
// tags, stars and note. Pure TypeScript: storage, files, thumbnails and the queue are ports.
import { describeItem } from '../core/describe';
import { typeFromName } from '../core/mime';
import type { KV } from '../core/queue';
import type { QueueItem } from '../core/types';
import { GalleryIndex, folderText } from './index';
import type { EditPatch, EditResult, GalleryKind, GalleryQuery, GalleryRecord, GalleryState, Tile } from './types';

export interface GalleryOps {
  /** Applies an edit to the queue item and the server. Never throws. */
  applyEdit(id: string, patch: EditPatch): Promise<EditResult>;
  /** Removes the item from the queue and its local files. */
  removeItem(id: string): Promise<void>;
}

export interface GalleryEnv {
  kv: KV;
  files: { remove(path: string): Promise<void> };
  thumbs: {
    make(path: string, kind: GalleryKind): Promise<string | null>;
    /** F9: a preview that the queue made before it deleted the original (named after the item id). */
    existing?(id: string): Promise<string | null>;
  };
  ops: GalleryOps;
}

const KEY = 'gallery.v1';
export const PHONE_ONLY_NOTE = 'This item is already in the library. The change stays on this phone only.';

export function stateOf(it: QueueItem): GalleryState {
  if (it.status === 'done') return 'in-library';
  if (it.status === 'attention') return 'failed';
  if (it.phase === 'created') return 'uploading';
  return 'waiting';
}

function kindOf(it: QueueItem): GalleryKind {
  if (it.meta?.kind) return it.meta.kind;
  if (it.pending?.kind) return it.pending.kind;
  if (it.source.type === 'link') return 'link';
  if (it.source.type === 'file') return typeFromName(it.source.originalName ?? it.source.path).kind;
  return typeFromName(it.source.url).kind === 'video' ? 'video' : 'image';
}

/** A record built from a queue item. */
export function recordFromQueue(it: QueueItem): GalleryRecord {
  const m = it.meta;
  const p = it.pending ?? {};
  const d = it.details;
  const desc = describeItem(it);
  const mediaPath = it.localPath ?? (it.source.type === 'file' ? it.source.path : null);
  const done = it.status === 'done';
  return {
    id: it.id,
    createdAt: it.createdAt,
    name: desc.title,
    kind: kindOf(it),
    state: stateOf(it),
    stateText: desc.state,
    reason: it.status === 'attention' || it.status === 'retry' ? it.reason : undefined,
    libraryAt: it.libraryAt ?? null,
    libraryName: it.libraryName ?? null,
    folderId: m?.folderId ?? d.folderId ?? null,
    folderPath: m?.folderPath ?? d.folderPath ?? null,
    tags: [...(m?.tags ?? d.tags ?? [])],
    rating: m?.rating ?? d.rating ?? 0,
    notes: m?.notes ?? d.notes ?? '',
    sourceUrl: m?.sourceUrl ?? p.sourceUrl ?? (it.source.type === 'remote' || it.source.type === 'link' ? it.source.url : null),
    pageUrl: m?.pageUrl ?? p.pageUrl ?? null,
    author: m?.author ?? p.author ?? null,
    caption: m?.caption ?? p.caption ?? null,
    group: m?.group ?? p.group ?? null,
    width: m?.width,
    height: m?.height,
    duration: m?.duration,
    mediaPath,
    mediaGone: done || undefined,
    source: it.itemSource,
  };
}

function signature(r: GalleryRecord): string {
  return JSON.stringify([r.name, r.kind, r.state, r.stateText, r.reason, r.libraryAt, r.libraryName, r.group, r.sourceUrl, r.pageUrl, r.author, r.caption, r.width, r.height, r.duration, r.mediaPath, r.mediaGone]);
}

export class GalleryStore {
  records: GalleryRecord[] = [];
  private byId = new Map<string, GalleryRecord>();
  private idx: GalleryIndex | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();

  constructor(private env: GalleryEnv) {}

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    this.idx = null;
    for (const l of this.listeners) l();
  }

  async load(): Promise<void> {
    const raw = await this.env.kv.get(KEY);
    try {
      this.records = raw ? (JSON.parse(raw) as GalleryRecord[]) : [];
    } catch {
      this.records = [];
    }
    this.byId = new Map(this.records.map((r) => [r.id, r]));
    this.emit();
  }

  private save(): Promise<void> {
    const run = () => this.env.kv.set(KEY, JSON.stringify(this.records));
    this.chain = this.chain.then(run, run);
    return this.chain as Promise<void>;
  }

  index(): GalleryIndex {
    if (!this.idx) this.idx = new GalleryIndex(this.records);
    return this.idx;
  }
  query(q: GalleryQuery = {}): Tile[] {
    return this.index().query(q);
  }
  get(id: string): GalleryRecord | undefined {
    return this.byId.get(id);
  }

  /**
   * Brings the store in line with the queue. New queue items get a record. Records keep the person's own
   * edits. A record whose queue item is gone and which is not in the library was removed by the person: it goes.
   * `loaded` must be true only after `queue.load()` (an empty list at start must not clear the store).
   */
  async syncFromQueue(items: QueueItem[], opts: { loaded?: boolean; maxThumbs?: number } = {}): Promise<number> {
    if (opts.loaded === false) return 0;
    let changed = 0;
    const seen = new Set<string>();
    let thumbBudget = opts.maxThumbs ?? 20;
    for (const it of items) {
      seen.add(it.id);
      const fresh = recordFromQueue(it);
      let old = this.byId.get(it.id);
      if (!old) {
        fresh.sig = signature(fresh);
        this.records.push(fresh);
        this.byId.set(fresh.id, fresh);
        old = fresh;
        changed++;
      } else {
        const sig = signature(fresh);
        if (sig !== old.sig) {
          old.name = fresh.name;
          old.kind = fresh.kind;
          old.state = fresh.state;
          old.stateText = fresh.stateText;
          old.reason = fresh.reason;
          old.libraryAt = fresh.libraryAt;
          old.libraryName = fresh.libraryName;
          old.group = fresh.group;
          old.sourceUrl = fresh.sourceUrl;
          old.pageUrl = fresh.pageUrl;
          old.author = fresh.author;
          old.caption = fresh.caption;
          old.width = fresh.width;
          old.height = fresh.height;
          old.duration = fresh.duration;
          old.mediaPath = fresh.mediaPath ?? old.mediaPath;
          old.mediaGone = fresh.mediaGone ?? old.mediaGone;
          if (!old.userEdited) {
            old.folderId = fresh.folderId;
            old.folderPath = fresh.folderPath;
            old.tags = fresh.tags;
            old.rating = fresh.rating;
            old.notes = fresh.notes || old.notes;
          }
          old.sig = sig;
          changed++;
        }
      }
      // F9: the queue made a preview before it deleted the original
      if (!old.thumbPath && this.env.thumbs.existing) {
        const e = await this.env.thumbs.existing(old.id).catch(() => null);
        if (e) {
          old.thumbPath = e;
          old.thumbTried = true;
          old.mediaGone = old.mediaGone ?? true;
          changed++;
        }
      }
      // a thumbnail while the phone still has the file
      if (!old.thumbTried && !old.mediaGone && old.mediaPath && (old.kind === 'image' || old.kind === 'video') && thumbBudget > 0) {
        thumbBudget--;
        old.thumbTried = true;
        try {
          old.thumbPath = await this.env.thumbs.make(old.mediaPath, old.kind);
        } catch {
          old.thumbPath = null;
        }
        changed++;
      }
      // an edit that could not be sent yet
      if (old.pendingPatch && old.state === 'in-library') {
        old.pendingPatch = null;
        old.editNote = PHONE_ONLY_NOTE;
        changed++;
      } else if (old.pendingPatch && it.phase !== 'new' && it.phase !== 'prepared') {
        const r = await this.env.ops.applyEdit(old.id, old.pendingPatch);
        if (r === 'sent') {
          old.pendingPatch = null;
          changed++;
        } else if (r === 'phone-only' || r === 'missing') {
          old.pendingPatch = null;
          old.editNote = PHONE_ONLY_NOTE;
          changed++;
        }
      }
    }
    const gone = this.records.filter((r) => !seen.has(r.id) && r.state !== 'in-library');
    if (gone.length) {
      for (const r of gone) {
        this.byId.delete(r.id);
        if (r.thumbPath) await this.env.files.remove(r.thumbPath).catch(() => undefined);
      }
      this.records = this.records.filter((r) => this.byId.has(r.id));
      changed += gone.length;
    }
    if (changed) {
      await this.save();
      this.emit();
    }
    return changed;
  }

  /** Changes folder, tags, stars or note of one item. */
  async edit(id: string, patch: EditPatch): Promise<EditResult> {
    const r = this.byId.get(id);
    if (!r) return 'missing';
    this.apply(r, patch);
    const result = await this.env.ops.applyEdit(id, patch);
    this.settle(r, patch, result);
    await this.save();
    this.emit();
    return result;
  }

  /** The same change for many items. `addTags` adds to each item's own tags. */
  async editMany(
    ids: string[],
    change: { folder?: { folderId: string | null; folderPath: string[] | null }; addTags?: string[]; rating?: number },
  ): Promise<{ sent: number; phoneOnly: number; pending: number }> {
    const out = { sent: 0, phoneOnly: 0, pending: 0 };
    for (const id of ids) {
      const r = this.byId.get(id);
      if (!r) continue;
      const patch: EditPatch = {};
      if (change.folder) {
        patch.folderId = change.folder.folderId;
        patch.folderPath = change.folder.folderPath;
      }
      if (change.addTags?.length) {
        const have = new Set(r.tags.map((t) => t.toLowerCase()));
        patch.tags = [...r.tags, ...change.addTags.filter((t) => !have.has(t.toLowerCase()))];
      }
      if (typeof change.rating === 'number') patch.rating = change.rating;
      this.apply(r, patch);
      const res = await this.env.ops.applyEdit(id, patch);
      this.settle(r, patch, res);
      if (res === 'sent') out.sent++;
      else if (res === 'pending') out.pending++;
      else out.phoneOnly++;
    }
    await this.save();
    this.emit();
    return out;
  }

  private apply(r: GalleryRecord, p: EditPatch) {
    if ('folderId' in p) r.folderId = p.folderId ?? null;
    if ('folderPath' in p) r.folderPath = p.folderPath ?? null;
    if (p.tags) r.tags = [...p.tags];
    if (typeof p.rating === 'number') r.rating = Math.max(0, Math.min(5, Math.round(p.rating)));
    if (typeof p.notes === 'string') r.notes = p.notes;
    r.userEdited = true;
  }

  private settle(r: GalleryRecord, p: EditPatch, res: EditResult) {
    if (res === 'sent') {
      r.pendingPatch = null;
      r.editNote = null;
    } else if (res === 'pending') {
      r.pendingPatch = { ...(r.pendingPatch ?? {}), ...p };
      r.editNote = null;
    } else {
      r.pendingPatch = null;
      r.editNote = PHONE_ONLY_NOTE;
    }
  }

  /** Deletes items from the phone (queue entry, local files, record). The PC library is not touched. */
  async remove(ids: string[]): Promise<void> {
    for (const id of ids) {
      const r = this.byId.get(id);
      await this.env.ops.removeItem(id);
      if (!r) continue;
      if (r.thumbPath) await this.env.files.remove(r.thumbPath).catch(() => undefined);
      this.byId.delete(id);
    }
    this.records = this.records.filter((r) => this.byId.has(r.id));
    await this.save();
    this.emit();
  }

  /** Test tool: makes `n` fake records (state "in the library") so a screen can be tried with a big list. */
  async seedFake(n: number): Promise<void> {
    const tags = ['Halftone', 'Collage', 'Anatomy', 'Aircraft', 'Diagram', 'Kinetic Type', 'Model', 'Luxury'];
    const folders = [['Refs'], ['Refs', 'Type'], ['Work', 'Client A'], ['Work', 'Client B'], ['Inbox']];
    const kinds: GalleryKind[] = ['image', 'image', 'image', 'video', 'link'];
    const base = Date.now();
    const start = this.records.filter((r) => r.id.startsWith('fake-')).length;
    for (let i = start; i < start + n; i++) {
      const group = i % 10 === 0 ? { key: `fake-g${i}`, index: 1, count: 3 } : i % 10 === 1 && i > 0 ? { key: `fake-g${i - 1}`, index: 2, count: 3 } : i % 10 === 2 && i > 1 ? { key: `fake-g${i - 2}`, index: 3, count: 3 } : null;
      const rec: GalleryRecord = {
        id: `fake-${i}`,
        createdAt: base - i * 60_000,
        name: `Test item ${i}`,
        kind: kinds[i % kinds.length],
        state: 'in-library',
        stateText: 'In the library',
        libraryAt: base,
        libraryName: `Test item ${i}`,
        folderId: null,
        folderPath: folders[i % folders.length],
        tags: [tags[i % tags.length], tags[(i * 3) % tags.length]].filter((t, k, a) => a.indexOf(t) === k),
        rating: i % 6,
        notes: i % 7 === 0 ? `note for item ${i}` : '',
        sourceUrl: i % 3 === 0 ? `https://example.org/post/${i}` : null,
        group,
        duration: kinds[i % kinds.length] === 'video' ? 5 + (i % 50) : undefined,
        mediaGone: true,
        thumbTried: true,
        source: 'files',
      };
      this.records.push(rec);
      this.byId.set(rec.id, rec);
    }
    await this.save();
    this.emit();
  }

  async removeFake(): Promise<void> {
    this.records = this.records.filter((r) => !r.id.startsWith('fake-'));
    this.byId = new Map(this.records.map((r) => [r.id, r]));
    await this.save();
    this.emit();
  }

  folderCount(path: string): number {
    return this.records.filter((r) => folderText(r.folderPath) === path).length;
  }
}
