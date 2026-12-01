// A small test world for the M3b tests: real Queue, fake server (with PATCH), memory files and storage.
import fs from 'node:fs';
import path from 'node:path';

import { InboxClient } from '../../src/core/client';
import { Queue, type QueueEnv } from '../../src/core/queue';
import { makeQueueOps } from '../../src/gallery/queueOps';
import { GalleryStore } from '../../src/gallery/store';
import type { GalleryKind } from '../../src/gallery/types';
import { FakeServer, MemFiles, MemKV } from './fakes';

export const fixture = (name: string) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8');
export const embedUrl = (code: string) => `https://www.instagram.com/p/${code}/embed/captioned/`;

/** The fake server of the M2 tests knows no PATCH route; this one does (contract P7). */
export class PatchServer extends FakeServer {
  patches: { id: string; body: any }[] = [];
  constructor() {
    super();
    const base = this.fetch;
    this.fetch = async (url, init) => {
      const p = url.replace(/^https?:\/\/[^/]+/, '');
      const m = /^\/v1\/phone\/items\/([0-9a-f-]{36})$/.exec(p);
      if (m && init?.method === 'PATCH') {
        this.calls.push(`PATCH ${p}`);
        if (!this.online) throw new Error('offline');
        const it = this.items.get(m[1]);
        const h = (b: unknown, status = 200) => ({ status, headers: { get: (n: string) => (n.toLowerCase() === 'x-ts-inbox-v' ? '1' : null) }, text: async () => JSON.stringify(b) });
        if (!it) return h({ error: { code: 'NOT_FOUND', message: 'no item' } }, 404);
        if (it.status !== 'uploading' && it.status !== 'ready') return h({ error: { code: 'ITEM_LOCKED', message: 'locked' } }, 409);
        const body = JSON.parse(init.body as string);
        this.patches.push({ id: m[1], body });
        Object.assign(it.meta, body);
        return h({ v: 1, item: { id: m[1], status: it.status, attempts: 0, message: null, libraryAt: null, libraryName: null, assetId: null } });
      }
      return base(url, init);
    };
  }
  /** Marks an item as held by a desktop (a lease). */
  claim(id: string) {
    this.items.get(id)!.status = 'claimed';
  }
}

export interface World {
  kv: MemKV;
  files: MemFiles;
  server: PatchServer;
  now: { t: number };
  q: Queue;
  store: GalleryStore;
  webPages: Map<string, { status: number; body: string; ct?: string }>;
  thumbsMade: string[];
  removedFiles: string[];
  env: QueueEnv;
}

export function world(): World {
  const kv = new MemKV();
  const files = new MemFiles();
  const server = new PatchServer();
  const now = { t: 1_000_000 };
  const webPages = new Map<string, { status: number; body: string; ct?: string }>();
  let n = 0;
  const env: QueueEnv = {
    kv,
    files,
    fetch: async (url) => {
      const page = webPages.get(url.split('?')[0]) ?? webPages.get(url);
      if (!page) throw new Error('offline web');
      return { status: page.status, text: async () => page.body, headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? (page.ct ?? 'text/html') : null) } };
    },
    client: () => new InboxClient('https://team.test', server.token, server.fetch, server.uploader(files), files),
    now: () => now.t,
    uuid: () => {
      n++;
      return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    },
    mediaDir: '/app/media',
    scratchDir: '/app/scratch',
    app: { version: '0.1.0', build: 'build-9' },
    pause: async () => {},
  };
  const q = new Queue(env);
  const thumbsMade: string[] = [];
  const removedFiles: string[] = [];
  const store = new GalleryStore({
    kv,
    files: {
      remove: async (p) => {
        removedFiles.push(p);
        await files.remove(p);
      },
    },
    thumbs: {
      make: async (p: string, kind: GalleryKind) => {
        if (kind !== 'image') return null;
        thumbsMade.push(p);
        return `/thumbs/${thumbsMade.length}.jpg`;
      },
    },
    ops: makeQueueOps({ queue: q, client: env.client, files: { remove: (p) => files.remove(p) } }),
  });
  return { kv, files, server, now, q, store, webPages, thumbsMade, removedFiles, env };
}
