// Round 8 and 9: the share flow as pages. The Share Extension saves the record, opens the app with the link
//   tearsheetcollector://share?id=<record folder name>&src=<instagram|photos|other>&host=<bundle id of the host app>
// and the app shows the selection page (what to take), then the progress, then goes back to the source app.
// Pure logic (no React, no native calls), so it is tested with Jest.
import type { QueueItem } from './types';
import { signInCodeOf, type ReaderCode } from './igReader';

export type ShareSource = 'instagram' | 'photos' | 'other';

export interface ShareLink {
  id: string;
  src: ShareSource;
  /** The bundle id of the app he shared from, when the extension could read it. */
  host?: string;
}

/** The deep link of the extension. Null when the text is not a share link. */
export function parseShareLink(url: string | null | undefined): ShareLink | null {
  if (!url) return null;
  const m = /^tearsheetcollector:\/\/share\/?\?(.*)$/i.exec(url.trim());
  if (!m) return null;
  const params: Record<string, string> = {};
  for (const part of m[1].split('&')) {
    const [k, v = ''] = part.split('=');
    try {
      params[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch {
      /* ignore a broken pair */
    }
  }
  const id = params.id ?? '';
  // The id is a folder name made by the extension: letters, digits and dashes only.
  if (!/^[0-9A-Za-z-]{8,64}$/.test(id)) return null;
  const src: ShareSource = params.src === 'instagram' || params.src === 'photos' ? params.src : 'other';
  const host = /^[A-Za-z0-9][A-Za-z0-9.\-_]{2,120}$/.test(params.host ?? '') ? params.host : undefined;
  return { id, src, host };
}

export function sourceName(src: ShareSource, host?: string): string {
  if (host) {
    const known: Record<string, string> = {
      'com.burbn.instagram': 'Instagram',
      'com.atebits.Tweetie2': 'X',
      'com.apple.mobileslideshow': 'Photos',
      'com.apple.mobilesafari': 'Safari',
      'com.burbn.barcelona': 'Threads',
      pinterest: 'Pinterest',
      'com.reddit.Reddit': 'Reddit',
      'com.google.ios.youtube': 'YouTube',
    };
    if (known[host]) return known[host];
  }
  return src === 'instagram' ? 'Instagram' : src === 'photos' ? 'Photos' : 'the other app';
}

/** The items of one share record (the items of a carousel share the record folder). */
export function itemsOfRecord(items: QueueItem[], id: string): QueueItem[] {
  return items.filter((i) => !!i.recordDir && i.recordDir.replace(/\/+$/, '').endsWith('/' + id));
}

// ---- the selection page ----

export interface SlideRow {
  id: string;
  /** The real slide number in the post (counts from 1) and the slide count of the post; 0 when the share is not a post. */
  slideNo: number;
  slideCount: number;
  kind: 'image' | 'video' | 'file' | 'link';
  /** A picture address to show (the cover of a video), or a local path; null = show a mark only. */
  preview: string | null;
  previewIsPath: boolean;
  duration?: number;
  /** The slide he shared from. */
  shared: boolean;
  name: string;
}

export function slideRows(items: QueueItem[], id: string): SlideRow[] {
  const mine = itemsOfRecord(items, id);
  const rows = mine.map((it, n): SlideRow => {
    const p = it.pending ?? {};
    const remote = it.source.type === 'remote';
    const kind = (p.kind as SlideRow['kind'] | undefined) ?? (it.meta?.kind as SlideRow['kind'] | undefined) ?? (it.source.type === 'link' ? 'link' : 'file');
    let preview: string | null = null;
    let previewIsPath = false;
    if (remote) preview = p.cover ?? (kind === 'image' ? ((it.source as { url: string }).url ?? null) : null);
    else if (it.source.type === 'file') {
      preview = it.source.path;
      previewIsPath = true;
    }
    return {
      id: it.id,
      slideNo: p.slideNo ?? n + 1,
      slideCount: p.slideCount ?? mine.length,
      kind,
      preview,
      previewIsPath,
      duration: p.duration,
      shared: !!p.sharedIndex && p.sharedIndex === (p.slideNo ?? -1),
      name: p.name ?? it.meta?.name ?? `item ${n + 1}`,
    };
  });
  return rows.sort((a, b) => a.slideNo - b.slideNo);
}

export function selectionText(selected: number, total: number): string {
  return `${selected} of ${total} selected`;
}

export function saveButtonText(selected: number): string {
  return selected === 0 ? 'Save' : `Save ${selected}`;
}

export function toggled(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** "1:05" for 65 seconds. */
export function durationText(seconds: number | undefined): string {
  if (!seconds || seconds <= 0 || !Number.isFinite(seconds)) return '';
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// ---- the progress ----

/** Round 10: a held item of this share ended with "needs your Instagram sign-in" (or a security check): the page offers the sign-in. */
export function needsIgSignIn(items: QueueItem[], id: string): ReaderCode | null {
  for (const i of itemsOfRecord(items, id)) {
    if (i.status !== 'attention') continue;
    const c = signInCodeOf(i.reason);
    if (c) return c;
  }
  return null;
}

export type ShareState = 'waiting' | 'working' | 'done' | 'attention';

export interface ShareProgress {
  state: ShareState;
  /** 0 to 1 over all items of the record (weighted by size where it is known). */
  fraction: number;
  title: string;
  detail: string;
  reason?: string;
  count: number;
  /** All files are on the phone: the page may go back to the source app. */
  onPhone: boolean;
  /** Round 12: an item of this share is in a retry (the page offers "Back to ..." and "Open the queue"). */
  retrying?: boolean;
  /** Round 12: every file of the share is sent to the PC (the background task of the page can end). */
  allSent?: boolean;
  /** Round 13: every file of the share is handed to the iOS background session or sent (the page may open the source app). */
  handedOff?: boolean;
}

/** Share of the page work done by one item. The page ends when the file is on the phone (prepared); the upload runs after it. */
export function itemFraction(it: QueueItem): number {
  if (['prepared', 'created', 'sending', 'uploaded', 'done'].includes(it.phase)) return 1;
  // phase 'new': a link is resolved first, then the file is downloaded
  // a download that failed and waits for its retry has no bytes: the bar must not say 50 % at 0 of 1
  if (it.source.type === 'remote') return it.status === 'retry' ? 0.05 : it.history?.some((h) => h.step === 'download' && h.result === 'start') ? 0.4 : 0.15;
  if (it.source.type === 'link') return 0.05;
  return 0.3;
}

/** True when the item is on the phone and its queue record exists. */
export function onPhone(it: QueueItem): boolean {
  return ['prepared', 'created', 'sending', 'uploaded', 'done'].includes(it.phase);
}

export function shareProgress(items: QueueItem[], id: string, src: ShareSource, paired: boolean): ShareProgress {
  const mine = itemsOfRecord(items, id);
  const from = src === 'instagram' ? 'Instagram' : src === 'photos' ? 'Photos' : '';
  if (!paired) {
    return { state: 'attention', fraction: 0, title: 'Pair this phone first', detail: 'The item is saved on this phone. Pair it in Settings, then it is sent.', reason: 'This phone is not paired.', count: mine.length, onPhone: false };
  }
  if (mine.length === 0) {
    return { state: 'waiting', fraction: 0, title: from === 'Instagram' ? 'Downloading from Instagram' : 'Reading the share', detail: 'Starting...', count: 0, onPhone: false };
  }
  const bad = mine.find((i) => i.status === 'attention');
  // weight by size: finished files count by their bytes, the others by the mean size of the finished ones
  const known = mine.filter((i) => i.meta?.size).map((i) => i.meta!.size!);
  const mean = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
  let weightSum = 0;
  let doneSum = 0;
  for (const i of mine) {
    const w = i.meta?.size ?? mean;
    weightSum += w;
    doneSum += w * itemFraction(i);
  }
  const fraction = weightSum > 0 ? doneSum / weightSum : 0;
  if (bad) {
    return { state: 'attention', fraction, title: 'This item needs attention', detail: '', reason: bad.reason ?? 'The item could not be sent.', count: mine.length, onPhone: false };
  }
  if (mine.every(onPhone)) {
    const sent = mine.filter((i) => i.phase === 'uploaded' || i.phase === 'done').length;
    // What is true now: the files are on the phone; the upload runs in the background (never "sent" before the bytes are sent)
    const title = sent === mine.length ? 'Sent to your PC' : 'Saved on the phone';
    const detail = sent === mine.length ? (mine.length > 1 ? `${mine.length} items sent to your PC` : 'Sent to your PC') : `The upload to your PC runs in the background (${sent} of ${mine.length} sent).`;
    return { state: 'done', fraction: 1, title, detail, count: mine.length, onPhone: true, allSent: sent === mine.length, handedOff: mine.every((i) => ['sending', 'uploaded', 'done'].includes(i.phase)) };
  }
  const retry = mine.find((i) => i.status === 'retry');
  const isLink = mine.some((i) => i.source.type === 'link');
  const title = src === 'instagram' && (isLink || mine.some((i) => i.source.type === 'remote')) ? 'Downloading from Instagram' : mine.some((i) => i.source.type === 'remote' || isLink) ? 'Downloading' : 'Saving your share';
  const have = mine.filter(onPhone).length;
  const detail = `${have} of ${mine.length} on the phone` + (retry ? ' (trying again: ' + (retry.reason ?? 'waiting') + ')' : '');
  return { state: 'working', fraction, title, detail, count: mine.length, onPhone: false, retrying: !!retry };
}
