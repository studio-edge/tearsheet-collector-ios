// File kind and mime from a name. Pure code.
import type { ItemKind } from './types';

const MAP: Record<string, { mime: string; kind: ItemKind }> = {
  jpg: { mime: 'image/jpeg', kind: 'image' },
  jpeg: { mime: 'image/jpeg', kind: 'image' },
  png: { mime: 'image/png', kind: 'image' },
  gif: { mime: 'image/gif', kind: 'image' },
  webp: { mime: 'image/webp', kind: 'image' },
  heic: { mime: 'image/heic', kind: 'image' },
  heif: { mime: 'image/heif', kind: 'image' },
  avif: { mime: 'image/avif', kind: 'image' },
  tif: { mime: 'image/tiff', kind: 'image' },
  tiff: { mime: 'image/tiff', kind: 'image' },
  bmp: { mime: 'image/bmp', kind: 'image' },
  svg: { mime: 'image/svg+xml', kind: 'image' },
  mp4: { mime: 'video/mp4', kind: 'video' },
  m4v: { mime: 'video/x-m4v', kind: 'video' },
  mov: { mime: 'video/quicktime', kind: 'video' },
  webm: { mime: 'video/webm', kind: 'video' },
  pdf: { mime: 'application/pdf', kind: 'file' },
  mp3: { mime: 'audio/mpeg', kind: 'file' },
  m4a: { mime: 'audio/mp4', kind: 'file' },
  wav: { mime: 'audio/wav', kind: 'file' },
  zip: { mime: 'application/zip', kind: 'file' },
  txt: { mime: 'text/plain', kind: 'file' },
};

export function extensionOf(name: string): string {
  const clean = name.split('?')[0].split('#')[0];
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(clean);
  return m ? m[1].toLowerCase() : '';
}

export function typeFromName(name: string): { ext: string; mime: string; kind: ItemKind } {
  const ext = extensionOf(name);
  const hit = MAP[ext];
  return hit ? { ext, ...hit } : { ext, mime: 'application/octet-stream', kind: 'file' };
}

export function isHeic(name: string): boolean {
  const ext = extensionOf(name);
  return ext === 'heic' || ext === 'heif';
}

export function stripExtension(name: string): string {
  return name.replace(/\.[A-Za-z0-9]{1,8}$/, '');
}

/** Extension from a content-type header (used when a CDN address has no extension). */
export function extFromContentType(contentType: string | null | undefined): string {
  const ct = (contentType ?? '').split(';')[0].trim().toLowerCase();
  for (const [ext, v] of Object.entries(MAP)) if (v.mime === ct) return ext === 'jpeg' ? 'jpg' : ext;
  return '';
}

/** Contract C15: `mime` is type/subtype only, no parameters, no control characters. Anything else becomes application/octet-stream. */
export function cleanMime(value: string | null | undefined): string {
  const head = String(value ?? '').split(';')[0].trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(head) ? head : 'application/octet-stream';
}
