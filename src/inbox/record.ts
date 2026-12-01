// Shape of the record.json that the Swift share extension writes.
// Pure code: no native module, so Jest can test it on any PC.

export type AttachmentKind = 'file' | 'url' | 'text' | 'other' | 'empty' | 'unknown';

export interface FileInfo {
  name: string;
  originalName: string;
  size: number;
}

export interface Attachment {
  itemIndex: number;
  attachmentIndex: number;
  kind: AttachmentKind;
  registeredTypeIdentifiers: string[];
  loadedTypeIdentifier?: string;
  suggestedName?: string;
  url?: string;
  isFileUrl?: boolean;
  /** Safari extension: the address is the picture itself (no page to resolve). */
  direct?: boolean;
  /** Safari extension "Save this page": save the page address as a link item (a bookmark). */
  page?: boolean;
  /** Safari extension: the page the picture came from. */
  pageUrl?: string;
  text?: string;
  file?: FileInfo;
  error?: string;
}

export interface ShareItem {
  index: number;
  contentText?: string;
  title?: string;
  userInfoKeys?: string[];
}

export interface ShareRecord {
  id: string;
  savedAt: string;
  extensionBundleId: string;
  appGroup: string;
  items: ShareItem[];
  attachments: Attachment[];
  diag?: unknown;
  /** Written by the extension: 'details' | 'auto', and what the user chose in Add Details. */
  mode?: string;
  details?: { folderId?: string | null; folderPath?: string[] | null; tags?: string[]; rating?: number; notes?: string };
}

const KINDS: AttachmentKind[] = ['file', 'url', 'text', 'other', 'empty'];

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function parseFile(value: unknown): FileInfo | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  const name = asString(v.name);
  if (!name) return undefined;
  return {
    name,
    originalName: asString(v.originalName) ?? name,
    size: typeof v.size === 'number' ? v.size : -1,
  };
}

function parseAttachment(value: unknown): Attachment {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const kind = KINDS.find((k) => k === v.kind) ?? 'unknown';
  return {
    itemIndex: typeof v.itemIndex === 'number' ? v.itemIndex : 0,
    attachmentIndex: typeof v.attachmentIndex === 'number' ? v.attachmentIndex : 0,
    kind,
    registeredTypeIdentifiers: asStringList(v.registeredTypeIdentifiers),
    loadedTypeIdentifier: asString(v.loadedTypeIdentifier),
    suggestedName: asString(v.suggestedName) || undefined,
    url: asString(v.url),
    isFileUrl: typeof v.isFileUrl === 'boolean' ? v.isFileUrl : undefined,
    direct: v.direct === true ? true : undefined,
    page: v.page === true ? true : undefined,
    pageUrl: asString(v.pageUrl),
    text: asString(v.text),
    file: parseFile(v.file),
    error: asString(v.error),
  };
}

function parseDetails(value: unknown): ShareRecord['details'] {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  return {
    folderId: asString(v.folderId) ?? null,
    folderPath: Array.isArray(v.folderPath) ? asStringList(v.folderPath) : null,
    tags: asStringList(v.tags),
    rating: typeof v.rating === 'number' ? v.rating : undefined,
    notes: asString(v.notes),
  };
}

/** Parse the text of one record.json. Returns null when it is not a record. */
export function parseRecord(jsonText: string): ShareRecord | null {
  let data: unknown;
  try {
    data = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const v = data as Record<string, unknown>;
  const id = asString(v.id);
  if (!id) return null;
  const items = Array.isArray(v.items)
    ? v.items.map((raw, index) => {
        const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        return {
          index: typeof r.index === 'number' ? r.index : index,
          contentText: asString(r.contentText),
          title: asString(r.title),
          userInfoKeys: asStringList(r.userInfoKeys),
        } satisfies ShareItem;
      })
    : [];
  const attachments = Array.isArray(v.attachments) ? v.attachments.map(parseAttachment) : [];
  return {
    id,
    savedAt: asString(v.savedAt) ?? '',
    extensionBundleId: asString(v.extensionBundleId) ?? '',
    appGroup: asString(v.appGroup) ?? '',
    items,
    attachments,
    diag: v.diag,
    mode: asString(v.mode),
    details: parseDetails(v.details),
  };
}

/** One line per attachment for the Probe screen. */
export function describeAttachment(a: Attachment): string {
  const parts = [`#${a.itemIndex}.${a.attachmentIndex} ${a.kind}`];
  if (a.url) parts.push(`url=${a.url}`);
  if (a.text) parts.push(`text=${a.text.length > 200 ? a.text.slice(0, 200) + '...' : a.text}`);
  if (a.file) parts.push(`file=${a.file.name} (${a.file.size} bytes, was ${a.file.originalName})`);
  if (a.error) parts.push(`ERROR ${a.error}`);
  parts.push(`types=[${a.registeredTypeIdentifiers.join(', ')}]`);
  return parts.join(' | ');
}

/** URLs of instagram.com found in a record (URL attachments, text, and content text). */
export function findInstagramUrls(record: ShareRecord): string[] {
  const found = new Set<string>();
  const re = /https?:\/\/(?:www\.)?instagram\.com\/[^\s"'<>]+/gi;
  const scan = (s?: string) => {
    if (!s) return;
    for (const m of s.match(re) ?? []) found.add(m);
  };
  for (const a of record.attachments) {
    scan(a.url);
    scan(a.text);
  }
  for (const i of record.items) scan(i.contentText);
  return [...found];
}
