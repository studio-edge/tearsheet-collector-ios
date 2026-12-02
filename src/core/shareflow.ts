// Round 8: the share flow as a full page. The Share Extension saves the record, opens the app with the link
//   tearsheetcollector://share?id=<record folder name>&src=<instagram|photos|other>
// and the app shows one progress page for that record, then goes back to the source app.
// Pure logic (no React, no native calls), so it is tested with Jest.
import type { QueueItem } from './types';

export type ShareSource = 'instagram' | 'photos' | 'other';

export interface ShareLink {
  id: string;
  src: ShareSource;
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
  return { id, src };
}

/** The address that brings the person back to the source app. Null: stay in this app. */
export function returnUrl(src: ShareSource): string | null {
  if (src === 'instagram') return 'instagram://app';
  if (src === 'photos') return 'photos-redirect://';
  return null;
}

export function sourceName(src: ShareSource): string {
  return src === 'instagram' ? 'Instagram' : src === 'photos' ? 'Photos' : 'the other app';
}

/** The items of one share record (the items of a carousel share the record folder). */
export function itemsOfRecord(items: QueueItem[], id: string): QueueItem[] {
  return items.filter((i) => !!i.recordDir && i.recordDir.replace(/\/+$/, '').endsWith('/' + id));
}

export type ShareState = 'waiting' | 'working' | 'done' | 'attention';

export interface ShareProgress {
  state: ShareState;
  /** 0 to 1 over all items of the record. */
  fraction: number;
  title: string;
  detail: string;
  reason?: string;
  count: number;
}

/** Share of the work done by one item: resolve and download 0 to 0.45, create 0.45 to 0.6, upload 0.6 to 1. */
export function itemFraction(it: QueueItem): number {
  if (it.phase === 'uploaded' || it.phase === 'done') return 1;
  if (it.phase === 'created') return 0.65;
  if (it.phase === 'prepared') return 0.5;
  // phase 'new': a link is resolved first, then downloaded
  if (it.source.type === 'remote') return it.history?.some((h) => h.step === 'download') ? 0.4 : 0.25;
  if (it.source.type === 'link') return 0.1;
  return 0.3;
}

export function shareProgress(items: QueueItem[], id: string, src: ShareSource, paired: boolean): ShareProgress {
  const mine = itemsOfRecord(items, id);
  const from = src === 'instagram' ? 'Instagram' : src === 'photos' ? 'Photos' : '';
  if (!paired) {
    return { state: 'attention', fraction: 0, title: 'Pair this phone first', detail: 'The item is saved on this phone. Pair it in Settings, then it is sent.', reason: 'This phone is not paired.', count: mine.length };
  }
  if (mine.length === 0) {
    return { state: 'waiting', fraction: 0, title: from === 'Instagram' ? 'Downloading from Instagram' : 'Reading the share', detail: 'Starting...', count: 0 };
  }
  const bad = mine.find((i) => i.status === 'attention');
  const fraction = mine.reduce((sum, i) => sum + itemFraction(i), 0) / mine.length;
  if (bad) {
    return { state: 'attention', fraction, title: 'This item needs attention', detail: '', reason: bad.reason ?? 'The item could not be sent.', count: mine.length };
  }
  if (mine.every((i) => i.phase === 'uploaded' || i.phase === 'done')) {
    return { state: 'done', fraction: 1, title: 'Saved', detail: mine.length > 1 ? `${mine.length} items sent to your PC` : 'Sent to your PC', count: mine.length };
  }
  const retry = mine.find((i) => i.status === 'retry');
  const isLink = mine.some((i) => i.source.type === 'link' || (i.source.type === 'remote' && i.phase === 'new'));
  const title = src === 'instagram' && isLink ? 'Downloading from Instagram' : isLink ? 'Downloading from the link' : mine.some((i) => i.phase === 'created') ? 'Sending to your PC' : 'Saving your share';
  const step = mine.some((i) => i.phase === 'created') ? 'Uploading' : mine.some((i) => i.phase === 'prepared') ? 'Preparing' : mine.some((i) => i.source.type === 'remote') ? 'Downloading' : 'Looking up the post';
  const detail = (mine.length > 1 ? `${mine.length} items. ` : '') + step + (retry ? ' (trying again: ' + (retry.reason ?? 'waiting') + ')' : '');
  return { state: retry ? 'working' : 'working', fraction, title, detail, count: mine.length };
}

/** Time the share flow takes, for the report. */
export interface ShareTimes {
  linkAt: number;
  firstStepAt?: number;
  doneAt?: number;
}
