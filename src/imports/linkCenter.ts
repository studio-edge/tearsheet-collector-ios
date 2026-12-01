// The Import Center: a batch of pasted links, each with its state and result. Pure code.
import type { KV, Queue } from '../core/queue';
import type { Details, QueueItem } from '../core/types';
import { normalizeKey, parseLinks } from './links';

export type LinkState = 'waiting' | 'working' | 'sent' | 'in-library' | 'failed';

export interface LinkEntry {
  id: string;
  url: string;
  key: string;
  queueId: string;
  addedAt: number;
}

export interface LinkRow {
  entry: LinkEntry;
  state: LinkState;
  /** One line of words: "Saved: carousel of 5 pictures", "Link saved (no picture found)", the failure reason. */
  result: string;
  canRetry: boolean;
}

export interface AddReport {
  added: number;
  /** Repeats inside the pasted text, and links that were already in the list. */
  joined: number;
  invalid: number;
}

const KEY = 'linkcenter.v1';

/** F10: all slides of a carousel (same group key) belong to one row. */
export function slidesOf(item: QueueItem, all: QueueItem[]): QueueItem[] {
  const key = item.meta?.group?.key ?? item.pending?.group?.key;
  if (!key) return [item];
  const list = all.filter((i) => (i.meta?.group?.key ?? i.pending?.group?.key) === key);
  return list.length ? list : [item];
}

export function rowFor(entry: LinkEntry, item: QueueItem | undefined, all: QueueItem[] = []): LinkRow {
  if (item) {
    const sl = slidesOf(item, all);
    if (sl.length > 1) {
      const n = sl.length;
      const bad = sl.find((i) => i.status === 'attention');
      if (bad) return { entry, state: 'failed', result: `Slide ${sl.indexOf(bad) + 1} of ${n} failed: ${bad.reason ?? 'Failed.'}`, canRetry: true };
      if (sl.every((i) => i.status === 'done')) return { entry, state: 'in-library', result: `Saved in the library: carousel of ${n}`, canRetry: false };
      const sent = sl.filter((i) => i.phase === 'uploaded' || i.phase === 'done').length;
      if (sent === n) return { entry, state: 'sent', result: `Sent (carousel of ${n}). Waiting for the PC.`, canRetry: false };
      if (sl.some((i) => i.status === 'retry')) return { entry, state: 'waiting', result: `Will try again: ${sl.find((i) => i.status === 'retry')?.reason ?? ''}`.trim(), canRetry: true };
      return { entry, state: 'working', result: `Sending carousel: ${sent} of ${n} slides sent`, canRetry: false };
    }
  }
  if (!item) return { entry, state: 'failed', result: 'The item is not in the queue any more.', canRetry: false };
  const slides = item.meta?.group?.count ?? item.pending?.group?.count ?? 1;
  const what = slides > 1 ? `carousel of ${slides}` : item.meta?.kind === 'video' || item.pending?.kind === 'video' ? 'video' : 'picture';
  const isBookmark = item.meta?.kind === 'link' && item.phase !== 'new';
  if (item.status === 'attention') return { entry, state: 'failed', result: item.reason ?? 'Failed.', canRetry: true };
  if (item.status === 'done') {
    const where = item.libraryName ? ` (${item.libraryName})` : '';
    return { entry, state: 'in-library', result: isBookmark ? `Link saved in the library${where}` : `Saved in the library: ${what}${where}`, canRetry: false };
  }
  if (item.status === 'retry') return { entry, state: 'waiting', result: `Will try again: ${item.reason ?? ''}`.trim(), canRetry: true };
  if (item.phase === 'uploaded') return { entry, state: 'sent', result: isBookmark ? 'Link sent. Waiting for the PC.' : `Sent (${what}). Waiting for the PC.`, canRetry: false };
  if (item.phase === 'new') {
    const others = all.filter((i) => i.id !== item.id && item.pending?.pageUrl && i.pending?.pageUrl === item.pending.pageUrl).length;
    return { entry, state: 'waiting', result: others ? 'Reading the link' : 'Waiting to start', canRetry: false };
  }
  return { entry, state: 'working', result: isBookmark ? 'Sending the link' : `Sending (${what})`, canRetry: false };
}

export class LinkCenter {
  entries: LinkEntry[] = [];
  constructor(
    private env: { kv: KV; queue: Pick<Queue, 'items' | 'add' | 'remove' | 'retry'>; uuid(): string; now(): number },
  ) {}

  async load(): Promise<void> {
    const raw = await this.env.kv.get(KEY);
    try {
      this.entries = raw ? (JSON.parse(raw) as LinkEntry[]) : [];
    } catch {
      this.entries = [];
    }
  }

  private save(): Promise<void> {
    return this.env.kv.set(KEY, JSON.stringify(this.entries));
  }

  /** Takes the links of the text and puts each one in the queue, in order. Doubles are joined. */
  async addText(text: string, details: Details = {}): Promise<AddReport> {
    const parsed = parseLinks(text);
    const known = new Set(this.entries.map((e) => e.key));
    const fresh = parsed.links.filter((l) => !known.has(l.key));
    const joined = parsed.doubles + (parsed.links.length - fresh.length);
    if (fresh.length) {
      const made = await this.env.queue.add(fresh.map((l) => ({ source: { type: 'link' as const, url: l.url }, details, itemSource: 'import-center' as const })));
      made.forEach((it, i) => this.entries.push({ id: this.env.uuid(), url: fresh[i].url, key: fresh[i].key, queueId: it.id, addedAt: this.env.now() }));
      await this.save();
    }
    return { added: fresh.length, joined, invalid: parsed.invalid.length };
  }

  rows(): LinkRow[] {
    const items = this.env.queue.items;
    const byId = new Map(items.map((i) => [i.id, i]));
    return this.entries.map((e) => rowFor(e, byId.get(e.queueId), items));
  }

  summary(): { total: number } & Record<LinkState, number> {
    const s = { total: 0, waiting: 0, working: 0, sent: 0, 'in-library': 0, failed: 0 };
    for (const r of this.rows()) {
      s.total++;
      s[r.state]++;
    }
    return s;
  }

  async retry(entryId: string): Promise<void> {
    const e = this.entries.find((x) => x.id === entryId);
    if (!e) return;
    await this.retryGroup(e.queueId);
  }

  private async retryGroup(queueId: string): Promise<void> {
    const it = this.env.queue.items.find((i) => i.id === queueId);
    const ids = it ? slidesOf(it, this.env.queue.items).map((i) => i.id) : [queueId];
    for (const id of ids) await this.env.queue.retry(id);
  }

  async retryAllFailed(): Promise<number> {
    let n = 0;
    for (const r of this.rows()) {
      if (r.state === 'failed' && r.canRetry) {
        await this.retryGroup(r.entry.queueId);
        n++;
      }
    }
    return n;
  }

  /** Takes a link off the list (and off the queue unless it is in the library). */
  async remove(entryId: string): Promise<void> {
    const e = this.entries.find((x) => x.id === entryId);
    if (!e) return;
    const it = this.env.queue.items.find((i) => i.id === e.queueId);
    if (it) {
      // F10: the whole carousel goes, not slide 1 only (slides that are in the library stay in it)
      for (const sl of slidesOf(it, this.env.queue.items)) if (sl.status !== 'done') await this.env.queue.remove(sl.id);
    }
    this.entries = this.entries.filter((x) => x.id !== entryId);
    await this.save();
  }

  /** Clears the finished links from the list. */
  async clearFinished(): Promise<number> {
    const done = this.rows().filter((r) => r.state === 'in-library').map((r) => r.entry.id);
    this.entries = this.entries.filter((e) => !done.includes(e.id));
    await this.save();
    return done.length;
  }

  has(url: string): boolean {
    const key = normalizeKey(url);
    return this.entries.some((e) => e.key === key);
  }
}
