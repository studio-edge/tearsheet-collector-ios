// Fakes for the queue and client tests: memory file system, memory key-value store, and a fake inbox
// server that follows INBOX_CONTRACT.md v1 (pairing, items, single and part uploads, hash check, feed).
import { createHash } from 'node:crypto';

import type { FetchLike, HttpResponse, PartFiles, Uploader } from '../../src/core/client';
import type { KV, QueueFiles } from '../../src/core/queue';
import { PART_SIZE } from '../../src/core/types';

export class MemKV implements KV {
  data = new Map<string, string>();
  async get(k: string) {
    return this.data.get(k) ?? null;
  }
  async set(k: string, v: string) {
    this.data.set(k, v);
  }
}

export class MemFiles implements QueueFiles, PartFiles {
  files = new Map<string, Uint8Array>();
  downloads = new Map<string, { status: number; contentType: string | null; bytes: Uint8Array }>();
  heicConverted: string[] = [];
  downloadCalls: string[] = [];
  put(path: string, bytes: Uint8Array | string) {
    this.files.set(path, typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes);
  }
  async exists(p: string) {
    return this.files.has(p);
  }
  async size(p: string) {
    const f = this.files.get(p);
    if (!f) throw new Error('no file ' + p);
    return f.length;
  }
  async sha256(p: string) {
    const f = this.files.get(p);
    if (!f) throw new Error('no file ' + p);
    return createHash('sha256').update(f).digest('hex');
  }
  async remove(p: string) {
    this.files.delete(p);
    for (const k of [...this.files.keys()]) if (k.startsWith(p + '/')) this.files.delete(k);
  }
  async move(a: string, b: string) {
    const f = this.files.get(a);
    if (!f) throw new Error('no file ' + a);
    this.files.delete(a);
    this.files.set(b, f);
  }
  async mkdirs() {}
  async download(url: string, dest: string) {
    this.downloadCalls.push(url);
    const d = this.downloads.get(url);
    if (!d) throw new Error('network down');
    if (d.status >= 200 && d.status < 300) this.files.set(dest, d.bytes);
    return { status: d.status, contentType: d.contentType };
  }
  async heicToJpeg(path: string, dest: string) {
    this.heicConverted.push(path);
    this.files.set(dest, new TextEncoder().encode('JPEGDATA-' + path));
  }
  async slice(path: string, offset: number, length: number, dest: string) {
    const f = this.files.get(path);
    if (!f) throw new Error('no file');
    this.files.set(dest, f.slice(offset, offset + length));
  }
}

interface ServerItem {
  meta: any;
  status: string;
  attempts: number;
  message: string | null;
  libraryAt: number | null;
  libraryName: string | null;
  updatedAt: number;
  bytes?: Uint8Array;
  parts: Map<number, Uint8Array>;
}

export class FakeServer {
  token = 'tsp1_' + 'a'.repeat(43);
  items = new Map<string, ServerItem>();
  clock = 1_000;
  /** Set to make the next N calls fail with the given HTTP status (0 = network error). */
  failNext: { status: number; count: number; match?: RegExp } | null = null;
  calls: string[] = [];
  revoked = false;
  pairCodes = new Set<string>(['GOODCODE']);
  catalog: any = null;
  maxParts = 0;
  sizeLimit = 209_715_200;
  online = true;

  private tick() {
    return ++this.clock;
  }

  private json(status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
    const h: Record<string, string> = { 'x-ts-inbox-v': '1', ...headers };
    return {
      status,
      headers: { get: (n: string) => h[n.toLowerCase()] ?? null },
      text: async () => (body === undefined ? '' : JSON.stringify(body)),
    };
  }
  private err(status: number, code: string, message: string, extra: object = {}) {
    return this.json(status, { error: { code, message, ...extra } });
  }

  private status(it: ServerItem) {
    return {
      id: it.meta.id,
      status: it.status,
      attempts: it.attempts,
      message: it.message,
      libraryAt: it.libraryAt,
      libraryName: it.libraryName,
      assetId: null,
      updatedAt: it.updatedAt,
    };
  }
  private uploadInfo(it: ServerItem) {
    const size = it.meta.size ?? 0;
    if (it.meta.kind === 'link') return { mode: 'none', partSize: null, partCount: null, parts: null };
    if (it.status === 'ready') return { mode: 'done', partSize: null, partCount: null, parts: null };
    if (size <= PART_SIZE) return { mode: 'single', partSize: null, partCount: null, parts: null };
    return { mode: 'multipart', partSize: PART_SIZE, partCount: Math.ceil(size / PART_SIZE), parts: [...it.parts].map(([n, b]) => ({ n, size: b.length })) };
  }

  private maybeFail(path: string): HttpResponse | null {
    if (!this.online) throw new Error('offline');
    if (this.failNext && this.failNext.count > 0 && (!this.failNext.match || this.failNext.match.test(path))) {
      this.failNext.count--;
      if (this.failNext.status === 0) throw new Error('network lost');
      return this.err(this.failNext.status, this.failNext.status === 429 ? 'RATE_LIMITED' : 'SERVER_ERROR', 'fail');
    }
    return null;
  }

  /** Mark an item as imported by the desktop (what the collect job does). */
  libraryImport(id: string, name = 'Imported') {
    const it = this.items.get(id)!;
    it.status = 'in-library';
    it.libraryAt = this.clock;
    it.libraryName = name;
    it.updatedAt = this.tick();
    it.bytes = undefined;
  }

  fetch: FetchLike = async (url, init) => {
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const method = init?.method ?? 'GET';
    this.calls.push(`${method} ${path}`);
    const failed = this.maybeFail(path);
    if (failed) return failed;
    const auth = init?.headers?.Authorization;
    const body = init?.body ? JSON.parse(init.body) : undefined;
    if (path === '/v1/phone/pair' && method === 'POST') {
      if (!this.pairCodes.has(body.code)) return this.err(400, 'PAIRING_INVALID', 'The code is wrong or used.');
      this.pairCodes.delete(body.code);
      return this.json(200, { v: 1, phoneToken: this.token, phoneId: 'p'.repeat(32), person: { id: 'u1', name: 'Test Person' }, serverTime: this.clock, limits: { singleMax: 52428800 } });
    }
    if (auth !== `Bearer ${this.token}`) return this.err(401, 'UNAUTHORIZED', 'no');
    if (this.revoked) return this.err(401, 'PHONE_REVOKED', 'This phone was removed.');
    if (path === '/v1/phone/me') return this.json(200, { v: 1, person: { id: 'u1', name: 'Test Person' }, phoneId: 'p'.repeat(32), serverTime: this.clock, limits: {}, catalogEtag: this.catalog?.etag ?? null });
    if (path === '/v1/phone/catalog') {
      if (!this.catalog) return this.err(404, 'NOT_FOUND', 'none');
      if (init?.headers?.['If-None-Match'] === `"${this.catalog.etag}"` || init?.headers?.['If-None-Match'] === this.catalog.etag) return this.json(304, undefined, { etag: `"${this.catalog.etag}"` });
      return this.json(200, this.catalog, { etag: `"${this.catalog.etag}"` });
    }
    if (path === '/v1/phone/items' && method === 'POST') {
      if (body.size > this.sizeLimit) return this.err(413, 'TOO_LARGE', 'too large');
      if (!body.id || !body.name) return this.err(400, 'BAD_REQUEST', 'field missing', { field: 'name' });
      const old = this.items.get(body.id);
      if (old) {
        if (old.meta.sha256 !== body.sha256 || old.meta.size !== body.size) return this.err(409, 'CONFLICT', 'conflict');
        return this.json(200, { v: 1, item: this.status(old), upload: this.uploadInfo(old), created: false });
      }
      const it: ServerItem = { meta: body, status: 'uploading', attempts: 0, message: null, libraryAt: null, libraryName: null, updatedAt: this.tick(), parts: new Map() };
      if (body.kind === 'link') it.status = 'ready';
      else {
        for (const o of this.items.values()) if (o.bytes && o.meta.sha256 === body.sha256) { it.bytes = o.bytes; it.status = 'ready'; }
      }
      this.items.set(body.id, it);
      return this.json(201, { v: 1, item: this.status(it), upload: this.uploadInfo(it), created: true });
    }
    let m = /^\/v1\/phone\/items\/([0-9a-f-]{36})(\/.*)?$/.exec(path.split('?')[0]);
    if (m) {
      const it = this.items.get(m[1]);
      if (!it) return this.err(404, 'NOT_FOUND', 'no item');
      const rest = m[2] ?? '';
      if (rest === '' && method === 'GET') return this.json(200, { v: 1, item: this.status(it), upload: this.uploadInfo(it) });
      if (rest === '' && method === 'DELETE') {
        if (it.status === 'claimed') return this.err(409, 'ITEM_LOCKED', 'locked');
        this.items.delete(m[1]);
        return this.json(200, { ok: true });
      }
      if (rest === '/file/start') {
        if ((it.meta.size ?? 0) <= PART_SIZE) return this.err(400, 'BAD_REQUEST', 'single upload only');
        return this.json(200, { ok: true, partSize: PART_SIZE, partCount: Math.ceil(it.meta.size / PART_SIZE) });
      }
      if (rest === '/file/parts') return this.json(200, { v: 1, parts: [...it.parts].map(([n, b]) => ({ n, size: b.length })), partSize: PART_SIZE, partCount: Math.ceil(it.meta.size / PART_SIZE) });
      if (rest === '/file/complete') {
        const count = Math.ceil(it.meta.size / PART_SIZE);
        const missing = [];
        for (let n = 1; n <= count; n++) if (!it.parts.has(n)) missing.push(n);
        if (missing.length) return this.err(409, 'UPLOAD_INCOMPLETE', 'parts missing', { missing });
        const all = Buffer.concat([...it.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => Buffer.from(b)));
        if (createHash('sha256').update(all).digest('hex') !== it.meta.sha256 || all.length !== it.meta.size) {
          it.parts.clear();
          return this.err(422, 'BAD_HASH', 'The bytes do not match.');
        }
        it.bytes = all;
        it.status = 'ready';
        it.updatedAt = this.tick();
        return this.json(200, { ok: true, status: 'ready' });
      }
    }
    if (path.startsWith('/v1/phone/items?')) {
      const since = Number(/since=(\d+)/.exec(path)?.[1] ?? 0);
      const list = [...this.items.values()].filter((i) => i.updatedAt > since).sort((a, b) => a.updatedAt - b.updatedAt);
      return this.json(200, { v: 1, items: list.map((i) => this.status(i)), next: list.length ? list[list.length - 1].updatedAt : null, serverTime: this.clock });
    }
    return this.err(404, 'NOT_FOUND', 'route ' + path);
  };

  uploader: (files: MemFiles) => Uploader = (files) => ({
    put: async (url, filePath, headers) => {
      const path = url.replace(/^https?:\/\/[^/]+/, '');
      this.calls.push(`PUT ${path}`);
      const failed = this.maybeFail(path);
      if (failed) return { status: failed.status, body: await failed.text() };
      if (headers.Authorization !== `Bearer ${this.token}`) return { status: 401, body: JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'no' } }) };
      const bytes = files.files.get(filePath);
      if (!bytes) throw new Error('no local file for upload');
      const single = /^\/v1\/phone\/items\/([0-9a-f-]{36})\/file$/.exec(path);
      const part = /^\/v1\/phone\/items\/([0-9a-f-]{36})\/file\/parts\/(\d+)$/.exec(path);
      if (single) {
        const it = this.items.get(single[1]);
        if (!it) return { status: 404, body: JSON.stringify({ error: { code: 'NOT_FOUND', message: 'x' } }) };
        if (it.status === 'ready') return { status: 200, body: '{"ok":true}' };
        if (createHash('sha256').update(bytes).digest('hex') !== it.meta.sha256 || bytes.length !== it.meta.size) {
          return { status: 422, body: JSON.stringify({ error: { code: 'BAD_HASH', message: 'The bytes do not match.' } }) };
        }
        it.bytes = bytes;
        it.status = 'ready';
        it.updatedAt = this.tick();
        return { status: 200, body: '{"ok":true,"status":"ready"}' };
      }
      if (part) {
        const it = this.items.get(part[1]);
        if (!it) return { status: 404, body: JSON.stringify({ error: { code: 'NOT_FOUND', message: 'x' } }) };
        this.maxParts++;
        it.parts.set(Number(part[2]), bytes);
        return { status: 200, body: '{"ok":true}' };
      }
      return { status: 404, body: '{}' };
    },
  });
}
