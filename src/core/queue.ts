// The work queue of the app. Pure TypeScript: storage, files, network and clock are ports.
// Rules (SPEC J12): stored on disk after every step; retry with the waits of contract 11;
// the local copy is never deleted before `in-library`; a 4xx answer = "needs attention".
import { ApiError, InboxClient } from './client';
import { pathVariants } from './paths';
import { cleanMime, extFromContentType, isHeic, stripExtension, typeFromName } from './mime';
import { diagText, itemErrorFor, outcomeText, readerDecision, type ReaderResult } from './igReader';
import { resolveLink, type CoverOnlyHook, type Pause } from './resolver';
import { sharedSlideOfX } from './xresolver';
import {
  INBOX_MAX_BYTES,
  RETRY_WAITS_MS,
  type Details,
  type GroupInfo,
  type ItemKind,
  type ItemMeta,
  type ItemSource,
  type HistoryLine,
  type QueueItem,
  type UploadInfo,
} from './types';
import { isInstagramUrl, type FetchFn } from '../fetchlab/methods';

export interface KV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

export interface QueueFiles {
  exists(path: string): Promise<boolean>;
  size(path: string): Promise<number>;
  sha256(path: string): Promise<string>;
  remove(path: string): Promise<void>;
  move(from: string, to: string): Promise<void>;
  mkdirs(dir: string): Promise<void>;
  /** Downloads to `dest`. Returns the status and the content type. Follows redirects. */
  download(url: string, dest: string, headers: Record<string, string>, opts?: { preferBackground?: boolean }): Promise<{ status: number; contentType: string | null; detail?: { native?: string; wrote?: string } }>;
  /** HEIC to JPEG (quality 0.92). Writes `dest`. */
  heicToJpeg(path: string, dest: string): Promise<void>;
}

export interface QueueEnv {
  kv: KV;
  files: QueueFiles;
  fetch: FetchFn;
  /** Null when the phone is not paired. */
  client(): InboxClient | null;
  now(): number;
  uuid(): string;
  mediaDir: string;
  scratchDir: string;
  app: { version: string; build: string };
  pause: Pause;
  /** Instagram CDN downloads need this user agent (GUESS: it works without; the study used it for pages). */
  downloadHeaders?: Record<string, string>;
  /** F9: called before the local copy is deleted at in-library; the gallery makes its preview picture here. */
  keepPreview?(it: QueueItem): Promise<void>;
  /** Fix round 3: moves a stored absolute path to the containers of the current run (see core/paths.ts). */
  resolvePath?(path: string): string;
  /** Fix round 3: the form to store for a path (no container id), see core/paths.ts toStoredPath. */
  storePath?(path: string): string;
  /** Round 8: called after every history line and every save, so a page can show the progress. */
  onChange?(): void;
  /** Round 9: the state of the app now: 'active', 'inactive', 'background' (for the upload log). */
  appState?(): string;
  /** Round 13: a line for the kick log of the Share report (native). */
  kickLog?(line: string): void;
  /** Round 13: the largest file that the inbox accepts (default INBOX_MAX_BYTES; a test build can lower it). */
  maxFileBytes?(): number;
  /**
   * Round 10 (B82): the signed-in page reader. Used only for an Instagram post that the public route did not give, while the
   * app is in front (a page load needs a web view), once for one share. Not given = never used.
   */
  igReader?: { signedIn(): Promise<boolean>; read(pageUrl: string, shareKey: string, step: 'public' | 'signed'): Promise<ReaderResult>; /** "Try again" is a new act of his: the share may be read once more. */ forget?(shareKey: string): void };
}

const HOLD_MS = 120_000;
const KEY = 'queue.v1';
const FEED_KEY = 'feed.since.v1';
const SRC_KEY = 'ingested.v1';

/** A failure that is not an HTTP answer of the inbox server. */
/** Round 12: what a download error text says (words only). */
export function downloadErrorInfo(text: string): { code: 'connection-lost' | 'offline' | 'timeout' | 'other'; http: number | null } {
  const m = /\b([45]\d\d)\b/.exec(text);
  const code = /connection was lost|-1005/i.test(text) ? 'connection-lost' : /offline|not connected|-1009/i.test(text) ? 'offline' : /timed out|-1001/i.test(text) ? 'timeout' : 'other';
  return { code, http: m ? Number(m[1]) : null };
}

export class ItemError extends Error {
  constructor(message: string, public retryable: boolean, public retryAfterMs?: number) {
    super(message);
    this.name = 'ItemError';
  }
}

export function retryDelay(retries: number, retryAfterMs?: number): number {
  const base = retries <= 0 ? RETRY_WAITS_MS[0] : RETRY_WAITS_MS[Math.min(retries - 1, RETRY_WAITS_MS.length - 1)];
  const waits = retries > RETRY_WAITS_MS.length ? RETRY_WAITS_MS[RETRY_WAITS_MS.length - 1] : base;
  return Math.max(waits, retryAfterMs ?? 0);
}

export interface RunSummary {
  processed: number;
  failed: number;
  authRequired: boolean;
}

export class Queue {
  items: QueueItem[] = [];
  authRequired = false;
  private chain: Promise<unknown> = Promise.resolve();
  private ingested = new Set<string>();
  /** After a 429 on a status call: no status call before this time (C17, F5). */
  statusNextAt = 0;
  private lastAsk = new Map<string, number>();
  private lastIgAt = 0;

  constructor(private env: QueueEnv) {}

  /** A stored path in the containers of this run. */
  private store(p: string): string {
    return this.env.storePath ? this.env.storePath(p) : p;
  }

  /** Items that a step works on now (G4): two runs never work on one item. */
  private busyIds = new Set<string>();
  /** Items that `create` made in this process a moment ago (the server state is known; no check before the upload). */
  private justCreated = new Set<string>();

  private res(p: string): string {
    return this.env.resolvePath ? this.env.resolvePath(p) : p;
  }

  /** The file port with every path resolved (a path of an earlier install still finds its file). */
  private get fs(): QueueFiles {
    const f = this.env.files;
    const r = (p: string) => this.res(p);
    return {
      exists: (p) => f.exists(r(p)),
      size: (p) => f.size(r(p)),
      sha256: (p) => f.sha256(r(p)),
      remove: (p) => f.remove(r(p)),
      move: (a, b) => f.move(r(a), r(b)),
      mkdirs: (d) => f.mkdirs(r(d)),
      download: (u, d, h, o) => f.download(u, r(d), h, o),
      heicToJpeg: (a, b) => f.heicToJpeg(r(a), r(b)),
    };
  }

  /** A stored path as a path of this run (for a preview on the selection page). */
  resolvePath(p: string): string {
    return this.res(p);
  }

  /** For a diagnostic: does the file exist in each spelling of its path? */
  private async spellings(p: string): Promise<string> {
    const out: string[] = [];
    for (const v of pathVariants(this.res(p))) {
      out.push(`${v.length > 60 ? '...' + v.slice(-50) : v}=${await this.env.files.exists(v).catch(() => 'error')}`);
    }
    return out.join('; ');
  }

  async load(): Promise<void> {
    const raw = await this.env.kv.get(KEY);
    try {
      this.items = raw ? (JSON.parse(raw) as QueueItem[]) : [];
    } catch {
      this.items = [];
    }
    try {
      const src = await this.env.kv.get(SRC_KEY);
      this.ingested = new Set(src ? (JSON.parse(src) as string[]) : []);
    } catch {
      this.ingested = new Set();
    }
    // A step that was cut by a restart is simply done again (all steps are repeatable).
    for (const i of this.items) if (i.status === 'queued' || i.status === 'retry') i.nextAt = Math.min(i.nextAt, this.env.now());
  }

  /** Adds one line to the history of an item (cap 40). Never throws. */
  note(it: QueueItem, step: string, result: string, extra: Partial<HistoryLine> = {}): void {
    const list = (it.history ??= []);
    list.push({ t: this.env.now(), step, result, ...extra });
    if (list.length > 40) list.splice(0, list.length - 40);
    this.env.onChange?.();
  }

  /** The id the server knows (a re-created item gets a new one; the queue id stays for the gallery). */
  private sid(it: QueueItem): string {
    return it.meta?.id ?? it.id;
  }

  private save(): Promise<void> {
    const run = async () => {
      // F15: the queue first, then the "ingested" list. A kill between the two writes makes a duplicate (the server and
      // the PC remove it), never a lost item.
      await this.env.kv.set(KEY, JSON.stringify(this.items));
      await this.env.kv.set(SRC_KEY, JSON.stringify([...this.ingested].slice(-5000)));
    };
    this.chain = this.chain.then(run, run);
    return this.chain as Promise<void>;
  }

  hasIngested(srcKey: string): boolean {
    return this.ingested.has(srcKey);
  }

  /** Adds new items. `srcKey` (record id + attachment) makes a second add of the same share a no-op. */
  async add(
    list: { source: QueueItem['source']; details: Details; itemSource: ItemSource; srcKey?: string; recordDir?: string; pending?: QueueItem['pending']; hold?: boolean }[],
  ): Promise<QueueItem[]> {
    const made: QueueItem[] = [];
    for (const l0 of list) {
      let l = l0;
      if (l.srcKey && this.ingested.has(l.srcKey)) continue;
      if (l.srcKey) this.ingested.add(l.srcKey);
      if (l.source.type === 'file') l = { ...l, source: { ...l.source, path: this.store(l.source.path) } };
      if (l.recordDir) l = { ...l, recordDir: this.store(l.recordDir) };
      const item: QueueItem = {
        id: this.env.uuid(),
        createdAt: this.env.now(),
        phase: 'new',
        status: 'queued',
        source: l.source,
        details: l.details,
        itemSource: l.itemSource,
        pending: l.pending,
        retries: 0,
        nextAt: this.env.now(),
        recordDir: l.recordDir,
        linkUrl: l.source.type === 'link' ? l.source.url : undefined,
        hold: l.hold ? true : undefined,
        holdAt: l.hold ? this.env.now() : undefined,
      };
      this.items.push(item);
      made.push(item);
    }
    await this.save();
    return made;
  }

  /** The user pressed "Try again" on an item that needs attention. */
  async retry(id: string): Promise<void> {
    const it = this.items.find((i) => i.id === id);
    if (!it || it.status !== 'attention') return;
    if (it.gone && it.meta) {
      // The server dropped the item (expired or deleted): create answers the same tombstone for the same id. Use a new id.
      it.meta = { ...it.meta, id: this.env.uuid() };
      it.gone = false;
      it.phase = 'prepared';
      it.upload = undefined;
    } else if (it.phase === 'uploaded') {
      // Rejected by the PC (or a state that the PC changed): ask the server, then follow it (F6).
      try {
        const c = this.env.client();
        if (c) await this.applyServerState(it, (await c.getItem(this.sid(it))).item);
      } catch (e) {
        this.noteError(e);
      }
      if (it.status === 'attention') {
        const why = it.reason ?? 'The PC could not add this item.';
        it.reason = why.startsWith('Still:') ? why : `Still: ${why} Try it again on the PC, or remove it here.`;
      }
      await this.save();
      return;
    }
    this.env.igReader?.forget?.(it.recordDir ?? it.id);
    // Fix round 2: Try again starts the whole chain again from the link (resolve, download, upload), not only the failed step.
    if (it.linkUrl && !it.pending?.group) {
      it.source = { type: 'link', url: it.linkUrl };
      it.phase = 'new';
      it.meta = undefined;
      it.upload = undefined;
      it.urlRefreshed = false;
      it.pending = undefined;
      for (const p of [it.localPath]) if (p) await this.fs.remove(p).catch(() => undefined);
      it.localPath = undefined;
    }
    this.note(it, 'retry', it.linkUrl ? 'again from the link' : 'again');
    it.status = 'queued';
    it.reason = undefined;
    it.retries = 0;
    it.hashFails = 0;
    it.nextAt = this.env.now();
    await this.save();
  }

  /** The user removes an item from the queue (and from the server when it is not claimed). */
  async remove(id: string): Promise<void> {
    const it = this.items.find((i) => i.id === id);
    if (!it) return;
    if (it.phase === 'created' || it.phase === 'uploaded' || it.phase === 'sending') {
      try {
        await this.env.client()?.deleteItem(this.sid(it));
      } catch {
        /* not reachable or claimed: the server cleans up later */
      }
    }
    // F1: remove only the files of THIS item. The record folder goes with the last item that uses it.
    for (const p of [it.localPath, it.source.type === 'file' ? it.source.path : undefined]) {
      if (p) await this.fs.remove(p).catch(() => undefined);
    }
    this.items = this.items.filter((i) => i.id !== id);
    await this.releaseRecordDir(it);
    await this.save();
  }

  /** F1: the record folder is shared by all items of one share. Remove it only when no other item that is not done uses it. */
  private async releaseRecordDir(it: QueueItem): Promise<void> {
    const dir = it.recordDir;
    if (!dir) return;
    if (this.items.some((o) => o !== it && o.recordDir === dir && o.phase !== 'done')) return;
    await this.fs.remove(dir).catch(() => undefined);
  }

  /** True while the item waits for its selection page. A hold that no page has renewed for 2 minutes ends (fall-back: the old automatic path). */
  private held(i: QueueItem): boolean {
    return !!i.hold && this.env.now() - (i.holdAt ?? 0) < HOLD_MS;
  }

  /** The page of a share renews its holds while it is open. */
  touchHold(match: (it: QueueItem) => boolean): void {
    for (const i of this.items) if (i.hold && match(i)) i.holdAt = this.env.now();
  }

  private findDue(only?: (it: QueueItem) => boolean): QueueItem | undefined {
    const now = this.env.now();
    return this.items.find(
      (i) =>
        (!only || only(i)) &&
        (i.status === 'queued' || i.status === 'retry') &&
        i.nextAt <= now &&
        i.phase !== 'uploaded' &&
        i.phase !== 'sending' &&
        !this.busyIds.has(i.id) &&
        !this.held(i),
    );
  }

  /** One pass over everything that is due. Returns when nothing is due. `concurrency` items run at the same time (default 1). */
  async run(only?: (it: QueueItem) => boolean, opts: { concurrency?: number } = {}): Promise<RunSummary> {
    const summary: RunSummary = { processed: 0, failed: 0, authRequired: false };
    const conc = Math.max(1, opts.concurrency ?? 1);
    await this.reap();
    const inflight = new Set<Promise<void>>();
    for (let guard = 0; guard < 100_000; guard++) {
      if (this.authRequired) break;
      while (inflight.size < conc) {
        const due = this.findDue(only);
        if (!due) break;
        this.busyIds.add(due.id);
        const p: Promise<void> = this.step(due)
          .then((ok) => {
            summary.processed++;
            if (!ok) summary.failed++;
          })
          .finally(() => {
            this.busyIds.delete(due.id);
            inflight.delete(p);
          });
        inflight.add(p);
      }
      if (inflight.size === 0) break;
      await Promise.race(inflight);
    }
    if (inflight.size > 0) await Promise.allSettled([...inflight]);
    await this.reap();
    summary.authRequired = this.authRequired;
    return summary;
  }

  /**
   * Round 9: reads the finished background uploads. An item in phase `sending` was handed to an iOS background session; the
   * result file says how it ended. A long wait with no result: ask the server.
   */
  async reap(): Promise<void> {
    const client = this.env.client();
    if (!client) return;
    let changed = false;
    for (const it of this.items.filter((i) => i.phase === 'sending' && !this.busyIds.has(i.id))) {
      if (!it.meta) {
        it.phase = 'prepared';
        changed = true;
        continue;
      }
      try {
        const r = await client.takeUpload(it.meta);
        if (!r) {
          if (this.env.now() - (it.handedAt ?? 0) > 30 * 60_000) {
            const g = await client.getItem(this.sid(it));
            if (['ready', 'claimed', 'in-library'].includes(g.item.status)) {
              it.phase = 'uploaded';
              await this.applyServerState(it, g.item);
            } else {
              it.phase = 'created';
              it.nextAt = this.env.now();
            }
            changed = true;
          }
          continue;
        }
        const end = r.finishedAt ?? this.env.now();
        const secs = Math.max(0.001, (end - (it.handedAt ?? end)) / 1000);
        const bytes = it.meta.size ?? 0;
        it.phase = 'uploaded';
        this.note(it, 'upload', 'bytes sent', {
          bytes,
          mbps: Math.round((bytes / 1_000_000 / secs) * 100) / 100,
          native: JSON.stringify({ handedAt: it.handedAt, endedAt: end, appStateAtEnd: r.appState ?? null }),
        });
        changed = true;
      } catch (e) {
        it.phase = 'created';
        await this.fail(it, e);
        changed = true;
      }
    }
    if (changed) await this.save();
  }

  /** Reads the "in the library since ..." feed and closes finished items. */
  async refreshStatus(): Promise<void> {
    const client = this.env.client();
    if (!client) return;
    const now = this.env.now();
    if (now < this.statusNextAt) return;
    const waiting = this.items.filter((i) => (i.phase === 'uploaded' || i.phase === 'sending') && i.status !== 'done');
    if (waiting.length === 0) return;
    try {
      let since = Number((await this.env.kv.get(FEED_KEY)) ?? '0') || 0;
      // The feed is per phone and ordered by update time; items we still wait for are matched by their server id.
      for (let page = 0; page < 50; page++) {
        const r = await client.listItems(since, 100);
        for (const s of r.items) {
          const it = this.items.find((i) => this.sid(i) === s.id);
          if (!it) continue;
          await this.applyServerState(it, s);
        }
        if (r.next === null) break;
        since = r.next;
        await this.env.kv.set(FEED_KEY, String(since));
      }
      // F5: a direct ask only for a few items that wait very long (the feed cursor can be ahead after a re-pair):
      // at most 3 a round, each at most every 30 minutes.
      const old = this.items
        .filter((i) => i.phase === 'uploaded' && i.status === 'queued' && now - i.createdAt > 600_000 && now - (this.lastAsk.get(i.id) ?? 0) > 1_800_000)
        .slice(0, 3);
      for (const it of old) {
        this.lastAsk.set(it.id, now);
        try {
          const g = await client.getItem(this.sid(it));
          await this.applyServerState(it, g.item);
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) {
            it.phase = 'prepared';
            it.status = 'queued';
            it.nextAt = this.env.now();
          } else throw e;
        }
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) this.statusNextAt = now + Math.max(e.retryAfterMs ?? 0, 60_000); // C17: wait, no error state
      else this.noteError(e);
    }
    await this.save();
  }

  private async applyServerState(it: QueueItem, s: { status: string; libraryAt: number | null; libraryName: string | null; message: string | null }) {
    if (s.status === 'in-library') {
      it.phase = 'done';
      it.status = 'done';
      it.libraryAt = s.libraryAt;
      it.libraryName = s.libraryName;
      it.reason = undefined;
      await this.cleanup(it);
    } else if (s.status === 'rejected') {
      it.status = 'attention';
      it.reason = s.message || 'The PC could not add this item.';
    } else if (s.status === 'expired' || s.status === 'deleted') {
      // F5: the server keeps a tombstone for this id. Do not resend it for ever: ask the person ("Try again" makes a new id).
      it.status = 'attention';
      it.gone = true;
      it.reason = 'The server no longer has this item (it was not collected in time). Try again sends it as a new item.';
    } else if (s.status === 'ready' || s.status === 'claimed') {
      // F6: after a retry on the PC the item is ready again. Also the answer to a locked PUT: the bytes are there.
      if (it.phase === 'created' || it.phase === 'prepared' || it.phase === 'sending') it.phase = 'uploaded';
      if (it.phase === 'uploaded' && it.status === 'attention') {
        it.status = 'queued';
        it.reason = undefined;
      }
    } else if (s.status === 'uploading' && it.phase === 'uploaded') {
      // The server has no bytes: send them again.
      it.phase = 'prepared';
      it.status = 'queued';
      it.nextAt = this.env.now();
    }
  }

  /** Only after in-library: delete the local copy and the record folder (when no other item of the share needs it). */
  private async cleanup(it: QueueItem): Promise<void> {
    if (it.phase !== 'done') return;
    try {
      await this.env.keepPreview?.(it); // F9: the preview picture exists before the original goes
    } catch {
      /* no preview: the gallery shows a placeholder */
    }
    for (const p of [it.localPath, it.source.type === 'file' ? it.source.path : undefined]) {
      if (p) await this.fs.remove(p).catch(() => undefined);
    }
    it.localPath = undefined;
    await this.releaseRecordDir(it);
  }

  private noteError(e: unknown): void {
    if (e instanceof ApiError && e.authFailed) this.authRequired = true;
  }

  private async step(it: QueueItem): Promise<boolean> {
    try {
      switch (it.phase) {
        case 'new':
          await this.stepNew(it);
          break;
        case 'prepared':
          await this.stepCreate(it);
          break;
        case 'created':
          await this.stepUpload(it);
          break;
        default:
          break;
      }
      if (it.phase !== 'done' && it.status !== 'attention') {
        it.status = 'queued';
        it.retries = 0;
        it.reason = undefined;
        it.nextAt = this.env.now();
      }
      await this.save();
      return true;
    } catch (e) {
      await this.fail(it, e);
      await this.save();
      return false;
    }
  }

  private async fail(it: QueueItem, e: unknown): Promise<void> {
    this.note(it, 'error', e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200), { http: e instanceof ApiError ? e.status : undefined });
    if (e instanceof ApiError && e.status === 413 && it.source.type === 'remote' && it.source.alt && it.source.alt.length > 0) {
      // Round 13: the inbox refused the file (over 200 MB). The file is deleted from the phone, the next lower variant is downloaded.
      const src = it.source;
      for (const p of [it.localPath, `${this.env.mediaDir}/${it.id}.download`]) if (p) await this.fs.remove(p).catch(() => undefined);
      let host = '';
      try {
        host = new URL(src.url).host;
      } catch {
        host = '';
      }
      this.note(it, 'variant', 'the inbox refused the file (over the limit), next lower variant', { http: 413, bytes: it.meta?.size, native: JSON.stringify({ host, left: src.alt!.length - 1 }) });
      it.source = { ...src, url: src.alt![0], alt: src.alt!.slice(1), bitrate: undefined };
      it.phase = 'new';
      it.meta = undefined;
      it.upload = undefined;
      it.localPath = undefined;
      it.status = 'queued';
      it.reason = undefined;
      it.nextAt = this.env.now();
      return;
    }
    if (e instanceof ApiError) {
      if (e.authFailed) {
        this.authRequired = true;
        it.reason = e.phoneRevoked ? 'This phone was removed. Pair again.' : 'Pair again: the phone token is not valid.';
        it.status = 'queued'; // keep the queue; it waits for pairing
        it.nextAt = this.env.now() + RETRY_WAITS_MS[0];
        return;
      }
      if (e.code === 'ITEM_LOCKED') {
        // F7a: the PC claimed the item or it expired. Read it and follow its state.
        try {
          const g = await this.requireClient().getItem(this.sid(it));
          await this.applyServerState(it, g.item);
          if (it.phase === 'uploaded' || it.phase === 'done' || it.status === 'attention') return;
        } catch (e2) {
          if (!(e2 instanceof ApiError) || e2.retryable) {
            this.scheduleRetry(it, e.message);
            return;
          }
        }
        it.status = 'attention';
        it.reason = e.message;
        return;
      }
      if (e.code === 'BAD_HASH') {
        // F7c: three tries, then ask the person.
        it.hashFails = (it.hashFails ?? 0) + 1;
        if (it.hashFails >= 3) {
          it.status = 'attention';
          it.reason = 'The server got different bytes three times. The file on the phone may be damaged.';
          return;
        }
        this.scheduleRetry(it, e.message);
        return;
      }
      if (e.code === 'UPLOAD_INCOMPLETE') {
        this.scheduleRetry(it, e.message);
        return;
      }
      if (e.retryable) {
        this.scheduleRetry(it, e.message, e.retryAfterMs);
        return;
      }
      it.status = 'attention';
      it.reason = e.message;
      return;
    }
    if (e instanceof ItemError && e.retryable) {
      this.scheduleRetry(it, e.message, e.retryAfterMs);
      return;
    }
    it.status = 'attention';
    it.reason = e instanceof Error ? e.message : String(e);
  }

  private scheduleRetry(it: QueueItem, reason: string, retryAfterMs?: number): void {
    it.retries += 1;
    it.status = 'retry';
    it.reason = reason;
    it.nextAt = this.env.now() + retryDelay(it.retries, retryAfterMs);
  }

  // ---- phase new ----
  private async stepNew(it: QueueItem): Promise<void> {
    const src = it.source;
    if (src.type === 'link' && src.bookmark) {
      // F16: "Save this page" from the Safari extension: a bookmark, not the picture of the page.
      it.pending = { ...(it.pending ?? {}), pageUrl: src.url, name: (src.title || urlName(src.url)).slice(0, 200) };
      it.meta = this.buildMeta(it, { kind: 'link' });
      it.meta.pageUrl = src.url;
      it.phase = 'prepared';
      return;
    }
    if (src.type === 'link') return this.resolveAndExpand(it, src.url);
    if (src.type === 'remote') {
      await this.fs.mkdirs(this.env.mediaDir);
      const tmp = `${this.env.mediaDir}/${it.id}.download`;
      await this.pickVariantUnderLimit(it);
      const src2 = it.source.type === 'remote' ? it.source : src;
      let res;
      this.note(it, 'download', 'start', { path: tmp });
      const dlStart = this.env.now();
      try {
        res = await this.fs.download(src2.url, tmp, { ...(this.env.downloadHeaders ?? {}), ...(src2.headers ?? {}) }, undefined);
      } catch (e) {
        const text = String((e as Error)?.message ?? e);
        const info = downloadErrorInfo(text);
        let host = '';
        try {
          host = new URL(src.url).host;
        } catch {
          /* keep empty */
        }
        const have = await this.fs.exists(tmp).catch(() => false);
        const got = have ? await this.fs.size(tmp).catch(() => 0) : 0;
        // the error record: code, HTTP status (none: no answer), bytes received, host, nominal bitrate. No account name, no path of the post.
        this.note(it, 'download', 'error', { path: tmp, error: text, native: JSON.stringify({ code: info.code, http: info.http, bytes: got, host, bitrate: src.bitrate ?? null, tryNo: it.retries + 1 }) });
        // a lost connection: the third failure goes to the next lower variant; the fifth ends the item with the reason
        // any failure without an answer (not HTTP, not offline) of a video: variants and an end
        if (info.code !== 'offline' && (it.pending?.kind === 'video' || (src.alt && src.alt.length > 0))) {
          if (it.retries >= 4) throw new ItemError(`The download failed after ${it.retries + 1} tries (connection lost, ${got} bytes received from ${host}). Try again later or open the post in the app.`, false);
          if (it.retries >= 2 && src.alt && src.alt.length > 0) {
            it.source = { ...src, url: src.alt[0], alt: src.alt.slice(1), bitrate: undefined };
            this.note(it, 'download', 'lower variant', { native: JSON.stringify({ host, left: src.alt.length - 1 }) });
          }
        }
        // a failed download without an answer: short waits (3, 10, 30, 60 s) so that the retry page and the end come soon
        throw new ItemError(`Download interrupted: ${text}`, true, info.code === 'offline' ? undefined : [3000, 10000, 30000, 60000][Math.min(it.retries, 3)]);
      }
      const wrote = await this.fs.exists(tmp).catch(() => false);
      const wroteBytes = wrote ? await this.fs.size(tmp).catch(() => undefined) : undefined;
      const dlSecs = Math.max(0.001, (this.env.now() - dlStart) / 1000);
      this.note(it, 'download', `HTTP ${res.status}, ${res.contentType ?? 'no picture type'}`, { http: res.status, bytes: wroteBytes, mbps: wroteBytes ? Math.round((wroteBytes / 1_000_000 / dlSecs) * 100) / 100 : undefined, path: tmp, exists: wrote, native: wrote ? res.detail?.native : `${res.detail?.native ?? ''} spellings: ${await this.spellings(tmp)}` });
      if (res.status >= 500 || res.status === 429) throw new ItemError(`Download failed (HTTP ${res.status}).`, true, res.status === 429 ? 600_000 : undefined);
      if ([401, 403, 404, 410].includes(res.status) && src.pageUrl && !it.urlRefreshed) {
        // F7b: the CDN address has a time limit. Read the post again and take the same slide.
        it.urlRefreshed = true;
        const again = await resolveLink(src.pageUrl, this.env.fetch, this.env.pause);
        const slide = again.slides[Math.max(0, (it.pending?.group?.index ?? 1) - 1)];
        if (again.ok && slide) {
          it.source = { ...src, url: slide.url };
          throw new ItemError('The picture address was old. Trying the new address.', true);
        }
      }
      if (res.status < 200 || res.status >= 300) throw new ItemError(`The address no longer gives the file (HTTP ${res.status}).`, false);
      if (res.contentType === null && isInstagramUrl(src.pageUrl ?? src.url)) {
        // F8: an error page with HTTP 200 must not be saved as a picture.
        await this.fs.remove(tmp).catch(() => undefined);
        throw new ItemError('The address gave no picture or video (maybe a login page).', true, 600_000);
      }
      if (!wrote) {
        // The download says it worked but there is no file where it was asked to write (fix round 2): look again later.
        throw new ItemError(`The download finished (HTTP ${res.status}) but no file is at ${tmp}.`, true);
      }
      const ext = typeFromName(src.url).ext || extFromContentType(res.contentType) || (it.pending?.kind === 'video' ? 'mp4' : 'jpg');
      const dest = `${this.env.mediaDir}/${it.id}.${ext}`;
      await this.fs.move(tmp, dest);
      this.note(it, 'move', 'to the media folder', { path: dest, exists: await this.fs.exists(dest).catch(() => false) });
      await this.prepareFile(it, dest, it.pending?.name ?? `${it.id}.${ext}`, res.contentType ?? undefined);
      return;
    }
    // local file from the share extension
    await this.fs.mkdirs(this.env.mediaDir);
    const stored = src.path.split('/').pop() || 'file';
    await this.prepareFile(it, src.path, src.originalName ?? stored, src.mime);
  }

  /** Measures a local file, converts HEIC, hashes it and builds the meta. `displayName` gives the name; the type comes from the stored path. */
  private async prepareFile(it: QueueItem, path: string, displayName: string, mimeHint?: string): Promise<void> {
    let file = path;
    const t = typeFromName(path);
    const origExt = isHeic(displayName) ? 'heic' : t.ext;
    let kind: ItemKind = t.kind;
    let mime = t.mime !== 'application/octet-stream' ? t.mime : (mimeHint ?? t.mime);
    if (kind === 'file' && mime.startsWith('image/')) kind = 'image';
    if (kind === 'file' && mime.startsWith('video/')) kind = 'video';
    let ext = t.ext || 'bin';
    if (isHeic(path) || origExt === 'heic' || origExt === 'heif') {
      const jpg = `${this.env.mediaDir}/${it.id}.jpg`;
      await this.fs.heicToJpeg(file, jpg);
      file = jpg;
      ext = 'jpg';
      mime = 'image/jpeg';
      kind = 'image';
    }
    if (!(await this.fs.exists(file))) {
      this.note(it, 'prepare', 'file missing', { path: file, exists: false, native: await this.spellings(file) });
      // G6: for an item that came from a link the file can be fetched again: start again from the link (twice at most)
      if (it.linkUrl && !it.pending?.group && (it.refetches ?? 0) < 2) {
        it.refetches = (it.refetches ?? 0) + 1;
        it.source = { type: 'link', url: it.linkUrl };
        it.phase = 'new';
        it.meta = undefined;
        it.localPath = undefined;
        throw new ItemError('The saved file was missing. The phone fetches it again.', true);
      }
      throw new ItemError(`The saved file is missing on the phone (${file.split('/').slice(-2).join('/')}).`, false);
    }
    const size = await this.fs.size(file);
    if (size <= 0) throw new ItemError('The file is empty.', false);
    const sha256 = await this.fs.sha256(file);
    const base = stripExtension(displayName).replace(/[\/:*?"<>|]/g, '_').slice(0, 150) || it.id.slice(0, 8);
    it.localPath = this.store(file);
    it.meta = this.buildMeta(it, { kind, fileName: `${base}.${ext}`, mime, size, sha256 });
    it.phase = 'prepared';
  }

  private baseName(it: QueueItem, fileName?: string): string {
    if (it.pending?.name) return it.pending.name;
    if (fileName) return stripExtension(fileName);
    return it.id.slice(0, 8);
  }

  private buildMeta(it: QueueItem, f: { kind: ItemKind; fileName?: string; mime?: string; size?: number; sha256?: string }): ItemMeta {
    const p = it.pending ?? {};
    const d = it.details;
    const notes = d.notes?.trim() ? d.notes.trim() : undefined;
    const meta: ItemMeta = {
      v: 1,
      id: it.id,
      kind: f.kind,
      name: this.baseName(it, f.fileName).slice(0, 200),
      capturedAt: it.createdAt,
      source: it.itemSource,
      app: this.env.app,
    };
    if (f.kind !== 'link') {
      meta.fileName = f.fileName;
      meta.mime = cleanMime(f.mime);
      meta.size = f.size;
      meta.sha256 = f.sha256;
    }
    if (it.source.type === 'remote') meta.sourceUrl = it.source.url.slice(0, 8192);
    if (p.pageUrl) meta.pageUrl = p.pageUrl;
    if (p.author) meta.author = p.author;
    if (p.caption) meta.caption = p.caption.slice(0, 20000);
    if (p.group) meta.group = p.group;
    if (d.tags?.length) meta.tags = d.tags.slice(0, 100);
    if (d.folderId) meta.folderId = d.folderId;
    if (d.folderPath?.length) meta.folderPath = d.folderPath;
    // Round 9 (R6b): a single Instagram post gets the same notes line as the slides of a post (the PC writes it only for a group)
    let allNotes = notes;
    if (!p.group && p.pageUrl && /(instagram|x|twitter)\.com\//i.test(p.pageUrl) && (p.author || p.caption)) {
      const line = `${/instagram/i.test(p.pageUrl) ? 'Instagram post' : 'Post'} ${p.pageUrl}${p.author ? ` by ${p.author}` : ''}`;
      allNotes = [notes, line, p.caption?.trim() || undefined].filter(Boolean).join('\n\n');
    }
    if (allNotes) meta.notes = allNotes;
    if (typeof d.rating === 'number' && d.rating > 0) meta.rating = Math.min(5, Math.round(d.rating));
    return meta;
  }

  // ---- round 9: the selection page ----

  /** The held items of a share record. */
  private ofRecord(match: (it: QueueItem) => boolean): QueueItem[] {
    return this.items.filter(match);
  }

  /** Resolves the held link items of a record (links become slides) without downloading anything. */
  async resolveRecord(match: (it: QueueItem) => boolean): Promise<void> {
    for (const it of this.ofRecord(match)) {
      if (!it.hold || it.phase !== 'new' || it.source.type !== 'link' || this.busyIds.has(it.id)) continue;
      this.busyIds.add(it.id);
      try {
        await this.stepNew(it);
        await this.save();
      } catch (e) {
        await this.fail(it, e);
        await this.save();
      } finally {
        this.busyIds.delete(it.id);
      }
    }
  }

  /**
   * Save on the selection page: the unticked items go away, the ticked ones get the details and are released.
   * K of M slides: the group that goes to the server has count K and index 1..K in slide order (the PC does not wait for
   * slides that never come); the name keeps the real slide number, and a note says "Slide a of M".
   */
  async applySelection(match: (it: QueueItem) => boolean, selectedIds: string[], details: Details): Promise<QueueItem[]> {
    const mine = this.ofRecord(match);
    const chosen = new Set(selectedIds);
    const keep = mine.filter((i) => chosen.has(i.id)).sort((a, b) => (a.pending?.slideNo ?? 0) - (b.pending?.slideNo ?? 0));
    const drop = mine.filter((i) => !chosen.has(i.id));
    this.items = this.items.filter((i) => !drop.includes(i));
    const total = Math.max(0, ...keep.map((i) => i.pending?.slideCount ?? 0), ...drop.map((i) => i.pending?.slideCount ?? 0));
    const groupKey = keep.find((i) => i.pending?.group)?.pending?.group?.key;
    keep.forEach((it, n) => {
      const slideNo = it.pending?.slideNo;
      let notes = details.notes;
      if (slideNo && total > keep.length) notes = joinNotes(notes, `Slide ${slideNo} of ${total}`);
      it.details = { ...details, notes };
      if (it.pending && groupKey) {
        it.pending = { ...it.pending, group: keep.length > 1 ? { key: groupKey, index: n + 1, count: keep.length } : undefined };
      }
      it.hold = false;
      it.holdAt = undefined;
      it.nextAt = this.env.now();
    });
    const dirs = new Set(drop.map((i) => i.recordDir).filter((d): d is string => !!d));
    for (const d of dirs) if (!this.items.some((i) => i.recordDir === d)) await this.fs.remove(d).catch(() => undefined);
    await this.save();
    return keep;
  }

  /** Cancel on the selection page: everything of the record goes, the record folder too. */
  async dropRecord(match: (it: QueueItem) => boolean): Promise<void> {
    await this.applySelection(match, [], {});
  }

  /**
   * Round 10 (B82): the public route gave no media for an Instagram post. With his sign-in and the app in front, ONE page load
   * of the signed-in reader gives the slides (same `Resolved` shape). Never runs in the background. An outcome that is not
   * "done" ends the item with a fixed text (no error text of the page).
   */
  private async signedInRead(it: QueueItem, url: string, r: Awaited<ReturnType<typeof resolveLink>>, pageStep: ReaderResult | null = null, signedStep: ReaderResult | null = null): Promise<Awaited<ReturnType<typeof resolveLink>>> {
    const reader = this.env.igReader;
    if (!reader || !isInstagramUrl(url)) return r;
    if (signedStep && signedStep.code === 'done') return r;
    if (signedStep) {
      // the signed-in step already ran (it replaced the public steps); it gave no media: its fixed text
      const e = itemErrorFor(signedStep.code);
      throw new ItemError(e.text, e.retryable, e.retryAfterMs);
    }
    // after the checks of the public route that are not about a sign-in: 429, server error, no connection
    if (r.tried.some((t) => t.status === 429)) return r;
    if (r.tried.length > 0 && r.tried.every((t) => t.status === null || t.status >= 500)) return r;
    // an item that waits for its selection page is held while that page is open: the page IS the proof that the app is in front
    const state = it.hold ? 'active' : (this.env.appState?.() ?? 'active');
    const d = readerDecision({ isInstagram: true, resolved: r, appState: state, alreadyRead: false });
    if (d.use === false) {
      // a share from the background drain: the reader waits until the app is open
      if (d.why === 'background') throw new ItemError('The post page needs the app to be open. The phone reads it when the app is open.', true, 30_000);
      return r;
    }
    const key = it.recordDir ?? it.id;
    const step = async (which: 'public' | 'signed') => {
      const t0 = this.env.now();
      const res = await reader.read(r.pageUrl || url, key, which);
      this.note(it, which === 'public' ? 'public page step' : 'signed-in step', `${res.code}, ${res.items} item(s), ${res.route ?? 'no route'}, ${this.env.now() - t0} ms${res.code === 'done' ? '' : '; page: ' + diagText(res.diag)}`);
      return res;
    };
    // 1. PUBLIC PAGE STEP: no sign-in needed. The page itself may hold the media.
    // the public page step may have run already, inside the resolver (round 11: it replaces the next public method)
    const pub = pageStep ?? (await step('public'));
    if (pub.code === 'done' && pub.resolved) return pub.resolved;
    if (pub.code === 'rate-limited') {
      const e = itemErrorFor(pub.code);
      throw new ItemError(e.text, e.retryable, e.retryAfterMs);
    }
    // 2. no sign-in: stop, with the offer
    if (!(await reader.signedIn())) throw new ItemError(outcomeText('not-signed-in'), false);
    // 3. SIGNED-IN STEP
    const res = await step('signed');
    if (res.code === 'done' && res.resolved) return res.resolved;
    const e = itemErrorFor(res.code);
    throw new ItemError(e.text, e.retryable, e.retryAfterMs);
  }

  /** After a sign-in: held items that needed attention wait for the selection page again. */
  async reopenHeld(match: (it: QueueItem) => boolean): Promise<void> {
    for (const it of this.ofRecord(match)) {
      if (it.hold && it.phase === 'new' && it.status === 'attention') {
        it.status = 'queued';
        it.reason = undefined;
        it.retries = 0;
        it.holdAt = this.env.now();
      }
    }
    await this.save();
  }

  /**
   * Round 13: the inbox refuses a file over 200 MB (HTTP 413 TOO_LARGE). A video with lower variants asks the media host for the size of
   * the chosen variant first (ONE HEAD request per variant; the answer needs a Content-Length) and takes the next lower variant while
   * the size is over the limit. When the size is not known the download goes on, and a 413 of the inbox takes the next lower variant (see `fail`).
   */
  private async pickVariantUnderLimit(it: QueueItem): Promise<void> {
    for (let guard = 0; guard < 6; guard++) {
      const src = it.source;
      if (src.type !== 'remote' || !src.alt || src.alt.length === 0) return;
      let size: number | null = null;
      try {
        const r = await this.env.fetch(src.url, { method: 'HEAD', headers: { ...(this.env.downloadHeaders ?? {}) } });
        const len = r.status >= 200 && r.status < 300 ? Number(r.headers?.get('content-length') ?? '') : NaN;
        size = Number.isFinite(len) && len > 0 ? len : null;
      } catch {
        size = null;
      }
      const limit = this.env.maxFileBytes?.() ?? INBOX_MAX_BYTES;
      if (size === null || size <= limit) return;
      let host = '';
      try {
        host = new URL(src.url).host;
      } catch {
        host = '';
      }
      this.note(it, 'variant', 'over the inbox limit, next lower variant', { native: JSON.stringify({ bytes: size, limit, host, left: src.alt.length - 1 }) });
      it.source = { ...src, url: src.alt[0], alt: src.alt.slice(1), bitrate: undefined };
    }
  }

  /** A link: resolve to media (becomes 1..N remote items), or keep it as a bookmark. */
  private async resolveAndExpand(it: QueueItem, url: string): Promise<void> {
    // F8: study step 8, 3 seconds between two posts of Instagram.
    if (isInstagramUrl(url)) {
      if (this.lastIgAt && this.env.now() - this.lastIgAt < 3000) await this.env.pause();
      this.lastIgAt = this.env.now();
    }
    // Round 11: a video post that a public method shows with the cover only goes to the public page step AT ONCE, before the other
    // public methods and their pauses. The step runs only under the same rules as before (app in front or a held item).
    let pageStep: ReaderResult | null = null;
    let signedStep: ReaderResult | null = null;
    const hook: CoverOnlyHook | undefined =
      this.env.igReader && isInstagramUrl(url)
        ? async (pageUrl: string) => {
            const reader = this.env.igReader!;
            const state = it.hold ? 'active' : (this.env.appState?.() ?? 'active');
            const d = readerDecision({ isInstagram: true, resolved: { ok: false, slides: [], videoWithheld: true }, appState: state, alreadyRead: false });
            if (d.use === false) return null;
            const t0 = this.env.now();
            // Round 12: signed in: the signed-in step at once (no public page step, no other public methods before it); one page load
            if (await reader.signedIn()) {
              const sres = await reader.read(pageUrl, it.recordDir ?? it.id, 'signed');
              signedStep = sres;
              this.note(it, 'signed-in step', `${sres.code}, ${sres.items} item(s), ${sres.route ?? 'no route'}, ${this.env.now() - t0} ms (first, signed in)${sres.code === 'done' ? '' : ', ' + diagText(sres.diag)}`);
              return sres.code === 'done' && sres.resolved ? sres.resolved : 'stop';
            }
            const res = await reader.read(pageUrl, it.recordDir ?? it.id, 'public');
            pageStep = res;
            this.note(it, 'public page step', `${res.code}, ${res.items} item(s), ${res.route ?? 'no route'}, ${this.env.now() - t0} ms (before the other public methods); page: ${diagText(res.diag)}`);
            return res.code === 'done' && res.resolved ? res.resolved : null;
          }
        : undefined;
    let r = await resolveLink(url, this.env.fetch, this.env.pause, hook);
    if (isInstagramUrl(url)) this.lastIgAt = this.env.now();
    r = await this.signedInRead(it, url, r, r.pageStepTried ? pageStep : null, signedStep);
    this.note(it, 'resolve', r.ok ? `${r.slides.length} slide(s)` : `no media (${r.note ?? 'none'})`, { native: JSON.stringify(r.tried).slice(0, 400) });
    if (r.videoWithheld) {
      // Round 6: a video post must give the video. The cover picture is never saved as if it were the post.
      throw new ItemError(outcomeText('not-signed-in'), false);
    }
    if (r.blocked) throw new ItemError(r.blocked, false);
    if (!r.ok && r.tried.some((t) => t.status === 429)) {
      throw new ItemError('Instagram asks to wait (429). The phone tries again later.', true, 600_000);
    }
    if (!r.ok || r.slides.length === 0) {
      // Contract 5.1 rule 4: no media -> a link item (the PC saves a bookmark).
      if (r.tried.length > 0 && r.tried.every((t) => t.status !== null && t.status >= 500)) {
        throw new ItemError('The site did not answer (server error).', true);
      }
      if (r.tried.length > 0 && r.tried.every((t) => t.status === null)) {
        throw new ItemError('No connection to the site.', true);
      }
      it.pending = { ...(it.pending ?? {}), pageUrl: r.pageUrl, name: (r.title ?? urlName(r.pageUrl)).slice(0, 200), author: r.author, caption: r.caption };
      it.meta = this.buildMeta(it, { kind: 'link' });
      it.meta.pageUrl = r.pageUrl;
      it.phase = 'prepared';
      return;
    }
    const count = r.slides.length;
    // the slide the person shared from (Instagram: ?img_index=4, counts from 1)
    const idx = /[?&]img_index=(\d+)/.exec(url);
    const sharedIndex = idx ? Number(idx[1]) : sharedSlideOfX(url);
    const groupKey = r.groupKey ?? (r.code ? `ig:${r.code}` : `web:${hashText(r.pageUrl)}`);
    const makeGroup = (index: number): GroupInfo | undefined => (count > 1 ? { key: groupKey, index, count } : undefined);
    const pendingFor = (index: number, slide: (typeof r.slides)[number]) => {
      const author = r.author ?? '';
      let name: string;
      if (r.code) name = count > 1 ? `${author} ${r.code} ${index} of ${count}`.trim() : `${author} ${r.code}`.trim();
      else name = (r.title ?? urlName(r.pageUrl)).slice(0, 200) + (count > 1 ? ` ${index} of ${count}` : '');
      return {
        group: makeGroup(index),
        author: r.author,
        caption: r.caption,
        pageUrl: r.pageUrl,
        name,
        sourceUrl: slide.url,
        kind: slide.kind as ItemKind,
        cover: slide.cover,
        duration: slide.duration,
        slideNo: index,
        slideCount: count,
        sharedIndex,
      };
    };
    // This item becomes slide 1; the other slides are new items next to it.
    it.source = { type: 'remote', url: r.slides[0].url, pageUrl: r.pageUrl, alt: r.slides[0].alt, bitrate: r.slides[0].bitrate };
    it.pending = pendingFor(1, r.slides[0]);
    if (r.slides[0].coverOnly && r.code) it.details = { ...it.details, notes: joinNotes(it.details.notes, 'video not available (cover picture only)') };
    for (let i = 1; i < r.slides.length; i++) {
      const slide = r.slides[i];
      const details = { ...it.details };
      this.items.push({
        id: this.env.uuid(),
        createdAt: it.createdAt,
        phase: 'new',
        status: 'queued',
        source: { type: 'remote', url: slide.url, pageUrl: r.pageUrl, alt: slide.alt, bitrate: slide.bitrate },
        details: slide.coverOnly ? { ...details, notes: joinNotes(details.notes, 'video not available (cover picture only)') } : details,
        itemSource: it.itemSource,
        pending: pendingFor(i + 1, slide),
        retries: 0,
        nextAt: this.env.now(),
        recordDir: it.recordDir,
        hold: it.hold,
        holdAt: it.holdAt,
      });
    }
    // stays phase 'new': the next step downloads slide 1
  }

  // ---- phase prepared / created ----
  private requireClient(): InboxClient {
    const c = this.env.client();
    if (!c) {
      this.authRequired = true;
      throw new ApiError(401, 'UNAUTHORIZED', 'This phone is not paired yet.');
    }
    return c;
  }

  private async stepCreate(it: QueueItem): Promise<void> {
    const client = this.requireClient();
    if (!it.meta) throw new ItemError('Internal error: no item data.', false);
    const r = await client.createItem(it.meta);
    this.note(it, 'create', `server says ${r.item.status}, upload ${r.upload.mode}`);
    this.justCreated.add(it.id);
    it.upload = r.upload;
    if (r.item.status === 'in-library') {
      await this.applyServerState(it, r.item);
      return;
    }
    if (it.meta.kind === 'link' || r.upload.mode === 'none' || r.upload.mode === 'done' || r.item.status === 'ready') {
      it.phase = 'uploaded';
      return;
    }
    it.phase = 'created';
  }

  private async stepUpload(it: QueueItem): Promise<void> {
    const client = this.requireClient();
    if (!it.meta || !it.localPath) throw new ItemError('Internal error: no local file.', false);
    if (!(await this.fs.exists(it.localPath))) {
      if (it.linkUrl && !it.pending?.group && (it.refetches ?? 0) < 2) {
        it.refetches = (it.refetches ?? 0) + 1;
        it.source = { type: 'link', url: it.linkUrl };
        it.phase = 'new';
        it.meta = undefined;
        it.localPath = undefined;
        throw new ItemError('The local copy was missing. The phone fetches it again.', true);
      }
      throw new ItemError('The local copy is missing, so the file cannot be sent.', false);
    }
    // F11: a stored event of an earlier upload may arrive late. If the server has the bytes, do not send them again.
    // Round 9: not for an item that was created a moment ago (the check costs one round trip per file).
    const fresh = this.justCreated.delete(it.id);
    try {
      if (fresh) throw new ApiError(0, 'SKIP', 'fresh');
      const g = await client.getItem(this.sid(it));
      if (['ready', 'claimed', 'in-library'].includes(g.item.status)) {
        it.phase = 'uploaded';
        await this.applyServerState(it, g.item);
        return;
      }
    } catch (e) {
      if (e instanceof ApiError && e.authFailed) throw e;
    }
    if (client.canHandOff(it.meta)) {
      // Round 9: hand the bytes to an iOS background session and go on. iOS sends them (the app may be in the background);
      // `reap` reads the result later. The server makes the item `ready` itself when the bytes are complete (P10).
      try {
        await client.beginUpload(it.meta, this.res(it.localPath));
      } catch (e) {
        this.env.kickLog?.(`upload hand-over FAILED: item ${it.id.slice(0, 8)}, app state ${this.env.appState?.() ?? 'unknown'}, ${String((e as Error)?.message ?? e).slice(0, 80).replace(/[^A-Za-z0-9 :,.()-]/g, '?')}`);
        throw e;
      }
      it.phase = 'sending';
      it.handedAt = this.env.now();
      this.note(it, 'upload', 'handed to iOS', { bytes: it.meta.size, native: JSON.stringify({ appState: this.env.appState?.() ?? null }) });
      return;
    }
    await this.fs.mkdirs(this.env.scratchDir);
    const info = it.upload as UploadInfo | undefined;
    await client.uploadBytes(it.meta, info ?? { mode: 'single', partSize: null, partCount: null, parts: null }, this.res(it.localPath), this.env.scratchDir);
    it.phase = 'uploaded';
    this.note(it, 'upload', 'bytes sent', { bytes: it.meta.size });
  }

  summary(): { total: number; queued: number; retry: number; attention: number; waiting: number; done: number } {
    const c = { total: this.items.length, queued: 0, retry: 0, attention: 0, waiting: 0, done: 0 };
    for (const i of this.items) {
      if (i.status === 'done') c.done++;
      else if (i.status === 'attention') c.attention++;
      else if (i.status === 'retry') c.retry++;
      else if (i.phase === 'uploaded' || i.phase === 'sending') c.waiting++;
      else c.queued++;
    }
    return c;
  }
}

export function joinNotes(a: string | undefined, b: string): string {
  return [a?.trim(), b].filter(Boolean).join('\n');
}

export function urlName(url: string): string {
  try {
    const m = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(url);
    if (!m) return url.slice(0, 80);
    const path = m[2].replace(/\/+$/, '');
    return (m[1] + path).slice(0, 120);
  } catch {
    return url.slice(0, 80);
  }
}

export function hashText(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}
