// Phone adapters for the ports of src/core (native modules: runs on the phone only).
import { Directory, File, FileMode, Paths, UploadType } from 'expo-file-system';
import { AppState } from 'react-native';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

import { nativeBackground, nativePort } from '../../modules/tearsheet-background';
import type { PartFiles, Uploader } from '../core/client';
import type { KV, QueueFiles } from '../core/queue';
import { AtomicKV } from '../core/atomicKv';
import { groupDirectory } from './group';
import { BgTransfers, makeBgUploader, TransferError } from '../core/transfer';

/** Background transfers (own native module). Null when the module is not linked: the foreground code runs then. */
export const bgTransfers: BgTransfers | null = nativePort
  ? new BgTransfers({ port: nativePort, sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)) })
  : null;

/**
 * Round 9 (R6d): with the app in front, a download uses the normal foreground session (the share page is in front while the files
 * come). In the simulator the iOS background session gave 2.3 MB/s for an 8 MB file where the upload gave 34 MB/s (measured, run
 * 47070523934). When the app is not in front, the background session is used (it goes on without the app). Setting
 * forceBackgroundDownload = the old way (a test switch for the comparison).
 */
let forceBackgroundDownload = false;
export function setForceBackgroundDownload(v: boolean) {
  forceBackgroundDownload = v;
}

/** Test only (settings.legacyMove): use the JavaScript File.move for moves. */
let legacyMove = false;
export function setLegacyMove(v: boolean) {
  legacyMove = v;
}

export function sniffMime(bytes: Uint8Array): string | null {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return 'video/mp4';
  return null;
}

function fileOf(path: string): File {
  return new File(path);
}

/** Key-value store as small JSON files (safe writes: temp file, .bak, replace; see core/atomicKv.ts). */
export class FileKV extends AtomicKV {
  /** The state lives in the App Group folder (shared with the extension); without a group it falls back to the app folder. */
  constructor(name = 'state') {
    const base: Directory = groupDirectory() ?? Paths.document;
    const dir = new Directory(base, name);
    super(
      {
        exists: async (p) => new File(p).exists,
        read: async (p) => await new File(p).text(),
        write: async (p, text) => {
          if (!dir.exists) dir.create({ intermediates: true });
          const f = new File(p);
          if (!f.exists) f.create();
          await f.write(text);
        },
        move: async (from, to) => {
          const dest = new File(to);
          try {
            if (dest.exists) dest.delete();
          } catch {
            /* the move below replaces or fails */
          }
          try {
            await new File(from).move(dest);
          } catch {
            // last way: copy the text, then remove the source
            const text = await new File(from).text();
            if (!dest.exists) dest.create();
            await dest.write(text);
            try {
              new File(from).delete();
            } catch {
              /* a leftover temp file is harmless */
            }
          }
        },
        remove: async (p) => {
          try {
            const f = new File(p);
            if (f.exists) f.delete();
          } catch {
            /* already gone */
          }
        },
      },
      (key) => new File(dir.uri, key.replace(/[^A-Za-z0-9._-]/g, '_') + '.json').uri,
    );
  }
}

export const nativeFiles: QueueFiles & PartFiles = {
  async exists(p) {
    return fileOf(p).exists;
  },
  async size(p) {
    return fileOf(p).size;
  },
  async sha256(p) {
    return (await fileOf(p).digest('SHA-256')).toLowerCase();
  },
  async remove(p) {
    // a folder or a file
    const dir = new Directory(p);
    if (dir.exists) {
      dir.delete();
      return;
    }
    const asFile = fileOf(p);
    if (asFile.exists) asFile.delete();
  },
  async move(from, to) {
    if (nativeBackground && !legacyMove) {
      await nativeBackground.moveFile(from, to);
      return;
    }
    const dest = fileOf(to);
    if (dest.exists) dest.delete();
    await fileOf(from).move(dest);
  },
  async mkdirs(dir) {
    const d = new Directory(dir);
    if (!d.exists) d.create({ intermediates: true });
  },
  async download(url, dest, headers, opts) {
    const target = fileOf(dest);
    let status = 200;
    let native: string | undefined;
    const foreground = !forceBackgroundDownload && !opts?.preferBackground && AppState.currentState === 'active';
    if (bgTransfers && !foreground) {
      // Background session: the download goes on when the app is suspended or ended, and a second call
      // for the same target attaches to the running task (no double download). The target is not deleted first.
      let r;
      try {
        r = await bgTransfers.run('download', url, dest, headers);
      } catch (e) {
        if (e instanceof TransferError) throw new Error(e.message);
        throw e;
      }
      status = r.status;
      native = JSON.stringify({ status: r.status, contentType: r.contentType, finishedAt: r.finishedAt, retryAfter: r.retryAfter });
      if (status < 200 || status >= 300) return { status, contentType: null, detail: { native } };
    } else {
      if (target.exists) target.delete();
      native = JSON.stringify({ mode: 'foreground' });
      try {
        await File.downloadFileAsync(url, target, { headers, idempotent: true });
      } catch (e) {
        const m = /\b(4\d\d|5\d\d)\b/.exec(String((e as Error)?.message ?? e));
        if (m) return { status: Number(m[1]), contentType: null };
        // Round 12: a lost connection in the foreground session (the app left the front, a network change): one clean retry in the
        // iOS background session, which goes on by itself when the network returns and when the app is suspended.
        if (bgTransfers && /connection was lost|-1005/i.test(String((e as Error)?.message ?? e))) {
          try {
            // the background session goes on by itself and never reports an error for a cut download: stop waiting after 45 s (the
            // native task goes on; the next try attaches to it) so that the queue can count the failure
            const r = await Promise.race([
              bgTransfers.run('download', url, dest, headers),
              new Promise<never>((_, rej) => setTimeout(() => rej(new Error('The network connection was lost (the background retry did not finish in 45 s)')), 45_000)),
            ]);
            if (r.status < 200 || r.status >= 300) return { status: r.status, contentType: null, detail: { native: JSON.stringify({ mode: 'foreground failed, then background', status: r.status }) } };
            native = JSON.stringify({ mode: 'foreground failed, then background', status: r.status });
          } catch (e2) {
            if (e2 instanceof TransferError) throw new Error(e2.message);
            throw e2;
          }
        } else {
          throw e;
        }
      }
    }
    let contentType: string | null = null;
    try {
      const h = target.open(FileMode.ReadOnly);
      try {
        contentType = sniffMime(h.readBytesSync(16));
      } finally {
        h.close();
      }
    } catch {
      contentType = null;
    }
    return { status, contentType };
  },
  async heicToJpeg(path, dest) {
    const out = await manipulateAsync(path, [], { compress: 0.92, format: SaveFormat.JPEG });
    const target = fileOf(dest);
    if (target.exists) target.delete();
    await fileOf(out.uri).move(target);
  },
  async slice(path, offset, length, dest) {
    // A part file of the right size is the same bytes: a running background upload may still read it, so do not write it again.
    const existing = fileOf(dest);
    if (existing.exists && existing.size === length) return;
    if (nativeBackground) {
      // F14: copied by file in the native module (no 50 MB array in JavaScript memory)
      await nativeBackground.sliceFile(path, offset, length, dest);
      return;
    }
    const src = fileOf(path).open(FileMode.ReadOnly);
    try {
      src.offset = offset;
      const bytes = await src.readBytes(length);
      const target = fileOf(dest);
      if (!target.exists) target.create();
      await target.write(bytes);
    } finally {
      src.close();
    }
  },
};

/**
 * Raw-body PUT from a file.
 * With the own native module (TearsheetBackground): always a background URLSession task. The key is the URL, so a
 * second call after an app end attaches to the running task or reads its stored result (no double upload).
 * Without the module: the foreground File.upload of expo-file-system (the simulator test passed this path).
 */
const bgUploader = bgTransfers ? makeBgUploader(bgTransfers) : null;

export const nativeUploader: Uploader = {
  begin: bgUploader?.begin,
  take: bgUploader?.take,
  async put(url, filePath, headers, opts) {
    if (bgUploader) return bgUploader.put(url, filePath, headers, opts);
    const r = await fileOf(filePath).upload(url, {
      httpMethod: 'PUT',
      uploadType: UploadType.BINARY_CONTENT,
      headers,
      sessionType: 'foreground',
    });
    return { status: r.status, body: r.body };
  },
};
