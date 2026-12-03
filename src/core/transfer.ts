// Background transfers: the logic around the native module. Pure TypeScript, the native side is a port.
//
// Design (BUILD_M3A.md):
// - Every transfer has a KEY (upload: the URL of the PUT; download: the target path). The native side starts
//   no second task for a key that runs or has a stored result ("start or attach").
// - A finished task leaves a result file in the App Group. It survives an app end and a restart.
// - `run` starts (or attaches), waits for the result (poll + event), reads it, removes it, returns it.
// - The same key twice at the same time shares one wait (no double read, no double upload).

import type { Uploader } from './client';

export interface BgResult {
  key: string;
  kind: 'upload' | 'download';
  /** HTTP status; 0 = no answer. */
  status: number;
  body?: string;
  contentType?: string;
  /** The Retry-After header of the answer (seconds), when there was one (C17). */
  retryAfter?: string | null;
  error?: string;
  errorCode?: number;
  cancelled?: boolean;
  finishedAt: number;
}

export interface BgPort {
  start(kind: 'upload' | 'download', key: string, url: string, path: string, headers: Record<string, string>): Promise<void>;
  /** The stored result as JSON text, or null while the task runs. */
  getResult(key: string): Promise<string | null>;
  consume(key: string): Promise<void>;
  /** Result events (a faster wake-up than the poll). Returns the unsubscribe function. */
  subscribe?(cb: (json: string) => void): () => void;
}

export class TransferError extends Error {
  constructor(message: string, public retryable: boolean) {
    super(message);
    this.name = 'TransferError';
  }
}

export interface TransferDeps {
  port: BgPort;
  sleep(ms: number): Promise<void>;
  pollMs?: number;
}

export function uploadKey(url: string): string {
  return `up:${url}`;
}
export function downloadKey(dest: string): string {
  return `dl:${dest}`;
}

export class BgTransfers {
  private inflight = new Map<string, Promise<BgResult>>();

  constructor(private deps: TransferDeps) {}

  /** Round 9: starts (or attaches to) the transfer and returns at once. */
  async begin(kind: 'upload' | 'download', url: string, path: string, headers: Record<string, string>): Promise<void> {
    const key = kind === 'upload' ? uploadKey(url) : downloadKey(path);
    await this.deps.port.start(kind, key, url, path, headers);
  }

  /** Round 9: the finished result of a begun transfer (read once), or null while it runs. */
  async take(kind: 'upload' | 'download', url: string, path = ''): Promise<(BgResult & { appState?: string }) | null> {
    const key = kind === 'upload' ? uploadKey(url) : downloadKey(path);
    const raw = await this.deps.port.getResult(key);
    if (raw === null) return null;
    await this.deps.port.consume(key);
    let r: BgResult;
    try {
      r = JSON.parse(raw) as BgResult;
    } catch {
      throw new TransferError('The transfer result could not be read.', true);
    }
    if (r.cancelled) throw new TransferError('The transfer was cancelled.', true);
    if (r.error) throw new TransferError(r.error, true);
    return r;
  }

  /** Starts (or attaches to) the transfer and returns its result. A transport error is thrown as TransferError. */
  run(kind: 'upload' | 'download', url: string, path: string, headers: Record<string, string>): Promise<BgResult> {
    const key = kind === 'upload' ? uploadKey(url) : downloadKey(path);
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.runOnce(kind, key, url, path, headers).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async runOnce(kind: 'upload' | 'download', key: string, url: string, path: string, headers: Record<string, string>): Promise<BgResult> {
    const { port, sleep } = this.deps;
    const pollMs = this.deps.pollMs ?? 1500;
    await port.start(kind, key, url, path, headers);
    let wake: (() => void) | null = null;
    const off = port.subscribe?.((json) => {
      try {
        if ((JSON.parse(json) as BgResult).key === key) wake?.();
      } catch {
        /* a broken event: the poll finds the result anyway */
      }
    });
    try {
      for (;;) {
        const raw = await port.getResult(key);
        if (raw !== null) {
          await port.consume(key);
          let r: BgResult;
          try {
            r = JSON.parse(raw) as BgResult;
          } catch {
            throw new TransferError('The transfer result could not be read.', true);
          }
          if (r.cancelled) throw new TransferError('The transfer was cancelled.', true);
          if (r.error) throw new TransferError(r.error, true);
          return r;
        }
        await Promise.race([sleep(pollMs), new Promise<void>((res) => (wake = res))]);
        wake = null;
      }
    } finally {
      off?.();
    }
  }
}

/** The Uploader of the client on top of the background transfers. A transport error becomes a plain Error (the client turns it into a retryable network error). */
export function makeBgUploader(bg: BgTransfers): Uploader {
  return {
    async put(url, filePath, headers) {
      try {
        const r = await bg.run('upload', url, filePath, headers);
        return { status: r.status, body: r.body ?? '', retryAfter: r.retryAfter ?? null };
      } catch (e) {
        if (e instanceof TransferError) throw new Error(e.message);
        throw e;
      }
    },
    async begin(url, filePath, headers) {
      await bg.begin('upload', url, filePath, headers);
    },
    async take(url) {
      try {
        const r = await bg.take('upload', url);
        return r ? { status: r.status, body: r.body ?? '', retryAfter: r.retryAfter ?? null, finishedAt: r.finishedAt, appState: r.appState } : null;
      } catch (e) {
        if (e instanceof TransferError) throw new Error(e.message);
        throw e;
      }
    },
  };
}
