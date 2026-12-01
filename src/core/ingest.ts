// Turns the share records of the extension into queue items. Pure code.
import type { ShareRecord } from '../inbox/record';
import { isInstagramUrl } from '../fetchlab/methods';
import type { Details, ItemSource, QueueItem } from './types';

export interface Add {
  source: QueueItem['source'];
  details: Details;
  itemSource: ItemSource;
  srcKey: string;
  recordDir: string;
  pending?: QueueItem['pending'];
}

export interface IngestResult {
  adds: Add[];
  problems: string[];
}

const URL_RE = /https?:\/\/[^\s"'<>]+/gi;

export function extractUrls(text: string | undefined): string[] {
  if (!text) return [];
  return (text.match(URL_RE) ?? []).map((u) => u.replace(/[).,;]+$/, ''));
}

/** `recordDir` = folder of the record (with the copied files), in the App Group. */
export function recordToAdds(record: ShareRecord, recordDir: string): IngestResult {
  const adds: Add[] = [];
  const problems: string[] = [];
  const details: Details = record.mode === 'auto' ? {} : { ...(record.details ?? {}) };
  const seen = new Set<string>();
  const dir = recordDir.replace(/\/+$/, '');
  const urls: string[] = [];
  for (const a of record.attachments) {
    if (a.error) {
      problems.push(`attachment ${a.itemIndex}.${a.attachmentIndex}: ${a.error}`);
      continue;
    }
    if (a.file) {
      const key = `${record.id}#${a.itemIndex}.${a.attachmentIndex}`;
      adds.push({
        source: { type: 'file', path: `${dir}/${a.file.name}`, originalName: a.file.originalName, mime: undefined },
        details,
        itemSource: 'share',
        srcKey: key,
        recordDir: dir,
      });
      continue;
    }
    if (a.kind === 'url' && a.url && !a.isFileUrl && a.page) {
      // F16: "Save this page" saves the page as a link item (bookmark). The Instagram rule does not apply: the person chose the page.
      adds.push({
        source: { type: 'link', url: a.url, bookmark: true, title: a.suggestedName },
        details,
        itemSource: 'safari',
        srcKey: `${record.id}#page:${a.url}`,
        recordDir: dir,
      });
      continue;
    }
    if (a.kind === 'url' && a.url && !a.isFileUrl && a.direct) {
      // Safari extension, "save picture": the address is the picture; download it, no page to resolve.
      const dkey = `${record.id}#direct:${a.url}`;
      adds.push({
        source: { type: 'remote', url: a.url, pageUrl: a.pageUrl },
        details,
        itemSource: 'safari',
        srcKey: dkey,
        recordDir: dir,
        pending: { pageUrl: a.pageUrl, name: a.suggestedName?.slice(0, 200), sourceUrl: a.url },
      });
      continue;
    }
    if (a.kind === 'url' && a.url && !a.isFileUrl) urls.push(a.url);
    if (a.kind === 'text' && a.text) urls.push(...extractUrls(a.text));
  }
  if (adds.length === 0 && urls.length === 0) {
    for (const it of record.items) urls.push(...extractUrls(it.contentText));
  }
  for (const u of urls) {
    if (seen.has(u)) continue;
    seen.add(u);
    adds.push({
      source: { type: 'link', url: u },
      details,
      itemSource: /safari/i.test(record.extensionBundleId) ? 'safari' : 'share',
      srcKey: `${record.id}#url:${u}`,
      recordDir: dir,
    });
  }
  // A share with several files = one group (contract 5: "one multi-pick").
  const files = adds.filter((a) => a.source.type === 'file');
  if (files.length > 1) {
    files.forEach((a, i) => {
      a.pending = { group: { key: `share:${record.id}`, index: i + 1, count: files.length } };
    });
  }
  if (adds.length === 0) problems.push('the share had no file and no link');
  return { adds, problems };
}

/** Auto Save is the default for Instagram links when the setting says so (GUESS: a default only; the setting changes it). */
export function modeForShare(saveMode: 'details' | 'auto', autoForInstagram: boolean, urls: string[]): 'details' | 'auto' {
  if (autoForInstagram && urls.some((u) => isInstagramUrl(u))) return 'auto';
  return saveMode;
}
