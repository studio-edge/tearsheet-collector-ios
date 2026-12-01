// Photos and Files import: copies picked files into the app folder and puts them in the queue.
// The pickers are ports (native modules); this code is pure.
import { typeFromName } from '../core/mime';
import type { Queue } from '../core/queue';
import type { Details, ItemSource } from '../core/types';

export interface Picked {
  /** Where the picker left the file (a temp copy is fine). */
  uri: string;
  /** The name to show and the type to guess from. */
  name: string;
  mime?: string;
  size?: number;
  width?: number;
  height?: number;
  /** Video length in seconds. */
  duration?: number;
}

export interface MediaPicker {
  /** Pictures and videos from the Photos library (many). Empty list = the person cancelled. */
  pickPhotos(): Promise<Picked[]>;
  /** Files from the Files app (many). */
  pickFiles(): Promise<Picked[]>;
}

export interface ImportEnv {
  queue: Pick<Queue, 'add'>;
  files: { copy(from: string, to: string): Promise<void>; mkdirs(dir: string): Promise<void>; remove(path: string): Promise<void> };
  mediaDir: string;
  uuid(): string;
}

export interface ImportReport {
  added: number;
  skipped: { name: string; reason: string }[];
  ids: string[];
}

function safeName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return cleaned.slice(-120) || 'file';
}

/** Gives the stored file a name with the right extension (picker names can lack one). */
export function storedName(p: Picked): string {
  const n = safeName(p.name);
  if (/\.[A-Za-z0-9]{2,5}$/.test(n)) return n;
  const fromUri = /\.([A-Za-z0-9]{2,5})(?:\?|#|$)/.exec(p.uri)?.[1];
  if (fromUri) return `${n}.${fromUri.toLowerCase()}`;
  if (p.mime) {
    const ext = p.mime.split('/')[1]?.replace('quicktime', 'mov').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
    if (ext) return `${n}.${ext}`;
  }
  return n;
}

/**
 * One call for one pick. Each file gets an own copy in the app folder (the queue deletes it after the PC
 * added the item). HEIC becomes JPEG inside the queue, before the hash (contract 5.1).
 */
export async function importPicked(env: ImportEnv, picked: Picked[], details: Details, source: Extract<ItemSource, 'photos' | 'files'>): Promise<ImportReport> {
  const report: ImportReport = { added: 0, skipped: [], ids: [] };
  if (picked.length === 0) return report;
  await env.files.mkdirs(env.mediaDir);
  const adds = [];
  for (const p of picked) {
    const stored = storedName(p);
    if (typeFromName(stored).kind === 'file' && source === 'photos' && !(p.mime ?? '').match(/^(image|video)\//)) {
      report.skipped.push({ name: p.name, reason: 'Not a picture or a video.' });
      continue;
    }
    const dest = `${env.mediaDir}/pick-${env.uuid()}-${stored}`;
    try {
      await env.files.copy(p.uri, dest);
    } catch (e) {
      report.skipped.push({ name: p.name, reason: `Could not copy the file: ${(e as Error).message}` });
      continue;
    }
    adds.push({ source: { type: 'file' as const, path: dest, originalName: p.name, mime: p.mime }, details: { ...details }, itemSource: source as ItemSource });
  }
  if (adds.length) {
    const made = await env.queue.add(adds);
    report.added = made.length;
    report.ids = made.map((m) => m.id);
  }
  return report;
}

/** Words for the screen after an import. */
export function reportText(r: ImportReport): string {
  const parts = [`${r.added} item(s) added to the queue.`];
  if (r.skipped.length) parts.push(`${r.skipped.length} skipped: ${r.skipped.map((s) => `${s.name} (${s.reason})`).join('; ')}`);
  return parts.join(' ');
}

export class PickerUnavailable extends Error {
  constructor(public adapter: string) {
    super(`The ${adapter} picker is not in this build yet.`);
    this.name = 'PickerUnavailable';
  }
}
