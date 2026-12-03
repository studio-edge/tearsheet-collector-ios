// Upload client of the phone side of INBOX_CONTRACT.md v1. Pure TypeScript: fetch, file access
// and the byte uploader are passed in, so Jest (fake network) and Node (real server) use the same code.
import { CONTRACT_V, PART_SIZE, SINGLE_MAX, type Catalog, type ItemMeta, type ItemState, type UploadInfo } from './types';

export interface HttpResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}
export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<HttpResponse>;

/** Sends one local file (or a slice already copied to a file) as the raw body of a PUT. */
export interface Uploader {
  put(url: string, filePath: string, headers: Record<string, string>, opts?: { background?: boolean }): Promise<{ status: number; body: string; retryAfter?: string | null }>;
  /** Round 9: starts the PUT in an iOS background session and returns at once (iOS sends it, also when the app is not in front). */
  begin?(url: string, filePath: string, headers: Record<string, string>): Promise<void>;
  /** Round 9: the result of a begun PUT, or null while it runs. A transport error is thrown. */
  take?(url: string): Promise<{ status: number; body: string; retryAfter?: string | null; finishedAt?: number; appState?: string } | null>;
}

/** File access needed for parts. */
export interface PartFiles {
  /** Copies bytes [offset, offset+length) of `path` to `dest`. */
  slice(path: string, offset: number, length: number, dest: string): Promise<void>;
  remove(path: string): Promise<void>;
}

/** Files above this size use a background URLSession. */
export const BACKGROUND_FROM = 8 * 1024 * 1024;

export class ApiError extends Error {
  constructor(
    public status: number, // 0 = no answer from the server (network)
    public code: string,
    message: string,
    public extra: Record<string, unknown> = {},
    public retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
  /** Retry later (contract 11): network, 429, 5xx. */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
  /** Stop and ask to pair again (contract 11). */
  get authFailed(): boolean {
    return this.status === 401;
  }
  get phoneRevoked(): boolean {
    return this.code === 'PHONE_REVOKED';
  }
}

export interface PairResult {
  phoneToken: string;
  phoneId: string;
  person: { id: string; name: string };
  serverTime: number;
  limits: Record<string, unknown>;
}

export interface PairInput {
  code: string;
  installId: string;
  deviceName: string;
  model: string;
  osVersion: string;
  appVersion: string;
}

/** `tscollector://pair?v=1&s=<server>&c=<code>` or the same text pasted. */
export function parsePairingText(text: string): { v: number; serverUrl: string; code: string } | { error: string } {
  const trimmed = text.trim();
  const m = /^tscollector:\/\/pair\?(.+)$/i.exec(trimmed);
  if (!m) return { error: 'This is not a TEARSHEET pairing text.' };
  const params = new Map<string, string>();
  for (const pair of m[1].split('&')) {
    const i = pair.indexOf('=');
    if (i < 0) continue;
    params.set(pair.slice(0, i), decodeURIComponent(pair.slice(i + 1)));
  }
  const v = Number(params.get('v'));
  if (v !== CONTRACT_V) return { error: 'Update the app: this pairing text is from a newer version.' };
  const serverUrl = params.get('s') ?? '';
  const code = params.get('c') ?? '';
  if (!/^https?:\/\//i.test(serverUrl) || !code) return { error: 'The pairing text is not complete.' };
  return { v, serverUrl: serverUrl.replace(/\/+$/, ''), code };
}

export class InboxClient {
  constructor(
    public baseUrl: string,
    private token: string | null,
    private fetchFn: FetchLike,
    private uploader?: Uploader,
    private partFiles?: PartFiles,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private headers(extra: Record<string, string> = {}, json = false): Record<string, string> {
    const h: Record<string, string> = { 'X-TS-Inbox-V': String(CONTRACT_V), ...extra };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    if (json) h['Content-Type'] = 'application/json';
    return h;
  }

  private async parse(res: HttpResponse): Promise<{ status: number; json: any; etag: string | null }> {
    const text = await res.text();
    let json: any = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    if (res.status >= 200 && res.status < 300 || res.status === 304) {
      return { status: res.status, json, etag: res.headers.get('etag') };
    }
    const err = json?.error ?? {};
    const { code, message, ...extra } = err;
    const retryAfter = Number(res.headers.get('retry-after'));
    throw new ApiError(
      res.status,
      typeof code === 'string' ? code : `HTTP_${res.status}`,
      typeof message === 'string' ? message : `Server answered ${res.status}`,
      extra,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined,
    );
  }

  private async call(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
    let res: HttpResponse;
    try {
      res = await this.fetchFn(this.baseUrl + path, {
        method,
        headers: this.headers(extraHeaders, body !== undefined),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new ApiError(0, 'NETWORK', `No connection: ${String((e as Error)?.message ?? e)}`);
    }
    return this.parse(res);
  }

  // ---- pairing and identity ----
  async pair(input: PairInput): Promise<PairResult> {
    const { json } = await this.call('POST', '/v1/phone/pair', { v: CONTRACT_V, ...input });
    return json as PairResult;
  }
  async me(): Promise<{ person: { id: string; name: string }; phoneId: string; serverTime: number; limits: Record<string, unknown>; catalogEtag: string | null }> {
    return (await this.call('GET', '/v1/phone/me')).json;
  }
  async unpair(): Promise<void> {
    await this.call('POST', '/v1/phone/unpair', { v: CONTRACT_V });
  }

  /** Returns null on 304 or when no catalog exists yet (404). */
  async catalog(etag?: string): Promise<Catalog | null> {
    try {
      const r = await this.call('GET', '/v1/phone/catalog', undefined, etag ? { 'If-None-Match': etag } : {});
      if (r.status === 304) return null;
      return { ...r.json, etag: r.json?.etag ?? r.etag?.replace(/"/g, '') ?? undefined } as Catalog;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  }

  // ---- items ----
  async createItem(meta: ItemMeta): Promise<{ item: ItemState; upload: UploadInfo; created: boolean }> {
    const r = await this.call('POST', '/v1/phone/items', meta);
    return { item: r.json.item, upload: r.json.upload, created: r.json.created ?? r.status === 201 };
  }
  async getItem(id: string): Promise<{ item: ItemState; upload: UploadInfo }> {
    return (await this.call('GET', `/v1/phone/items/${id}`)).json;
  }
  async patchItem(id: string, fields: Partial<Pick<ItemMeta, 'name' | 'tags' | 'folderId' | 'folderPath' | 'notes' | 'rating'>>): Promise<ItemState> {
    return (await this.call('PATCH', `/v1/phone/items/${id}`, fields)).json.item;
  }
  async deleteItem(id: string): Promise<void> {
    await this.call('DELETE', `/v1/phone/items/${id}`);
  }
  /** The "in the library since ..." feed. `since` = the `next` of the last page. */
  async listItems(since: number, limit = 100): Promise<{ items: ItemState[]; next: number | null; serverTime: number }> {
    const r = await this.call('GET', `/v1/phone/items?since=${since}&limit=${limit}&full=0`);
    return { items: r.json.items ?? [], next: r.json.next ?? null, serverTime: r.json.serverTime };
  }

  // ---- bytes ----
  /** Round 9: can this item's bytes be handed to a background session without waiting (single PUT, up to 50 MB)? */
  canHandOff(meta: ItemMeta): boolean {
    return !!this.uploader?.begin && !!this.uploader?.take && meta.kind !== 'link' && (meta.size ?? 0) <= SINGLE_MAX;
  }

  async beginUpload(meta: ItemMeta, filePath: string): Promise<void> {
    if (!this.uploader?.begin) throw new Error('no background uploader');
    const headers = this.headers({ 'Content-Type': meta.mime || 'application/octet-stream' });
    try {
      await this.uploader.begin(`${this.baseUrl}/v1/phone/items/${meta.id}/file`, filePath, headers);
    } catch (e) {
      throw new ApiError(0, 'NETWORK', `Upload could not start: ${String((e as Error)?.message ?? e)}`);
    }
  }

  /** The result of a begun upload: null while it runs; an ApiError when the server (or the network) refused it. */
  async takeUpload(meta: ItemMeta): Promise<{ finishedAt?: number; appState?: string } | null> {
    if (!this.uploader?.take) return null;
    let res: { status: number; body: string; retryAfter?: string | null; finishedAt?: number; appState?: string } | null;
    try {
      res = await this.uploader.take(`${this.baseUrl}/v1/phone/items/${meta.id}/file`);
    } catch (e) {
      throw new ApiError(0, 'NETWORK', `Upload interrupted: ${String((e as Error)?.message ?? e)}`);
    }
    if (!res) return null;
    if (res.status >= 200 && res.status < 300) return { finishedAt: res.finishedAt, appState: res.appState };
    throw this.uploadError(res);
  }

  private uploadError(res: { status: number; body: string; retryAfter?: string | null }): ApiError {
    let json: any = null;
    try {
      json = JSON.parse(res.body);
    } catch {
      json = null;
    }
    const { code, message, ...extra } = json?.error ?? {};
    const ra = Number(res.retryAfter);
    const retryAfterMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined;
    return new ApiError(res.status, typeof code === 'string' ? code : `HTTP_${res.status}`, typeof message === 'string' ? message : `Upload answered ${res.status}`, extra, retryAfterMs);
  }

  private async putBytes(path: string, filePath: string, mime: string | undefined, background: boolean) {
    if (!this.uploader) throw new Error('no uploader');
    const headers = this.headers({ 'Content-Type': mime || 'application/octet-stream' });
    let res: { status: number; body: string; retryAfter?: string | null };
    try {
      res = await this.uploader.put(this.baseUrl + path, filePath, headers, { background });
    } catch (e) {
      throw new ApiError(0, 'NETWORK', `Upload interrupted: ${String((e as Error)?.message ?? e)}`);
    }
    if (res.status >= 200 && res.status < 300) return;
    let json: any = null;
    try {
      json = JSON.parse(res.body);
    } catch {
      json = null;
    }
    const { code, message, ...extra } = json?.error ?? {};
    // C17: the PUT answer carries Retry-After (seconds) too
    const ra = Number(res.retryAfter);
    const retryAfterMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined;
    throw new ApiError(res.status, typeof code === 'string' ? code : `HTTP_${res.status}`, typeof message === 'string' ? message : `Upload answered ${res.status}`, extra, retryAfterMs);
  }

  async listParts(id: string): Promise<{ parts: { n: number; size: number }[]; partSize: number; partCount: number }> {
    return (await this.call('GET', `/v1/phone/items/${id}/file/parts`)).json;
  }

  /**
   * Sends the bytes of a created item. One call for a file of 50 MB or less; else parts, only the missing ones.
   * `scratchDir` is a folder for the part files.
   */
  async uploadBytes(
    meta: ItemMeta,
    upload: UploadInfo,
    filePath: string,
    scratchDir: string,
    onProgress?: (done: number, total: number) => void,
  ): Promise<void> {
    if (upload.mode === 'none' || upload.mode === 'done' || meta.kind === 'link') return;
    const size = meta.size ?? 0;
    if (size <= SINGLE_MAX) {
      // Small files go in the foreground (fast, simple); large ones in an iOS background session.
      await this.putBytes(`/v1/phone/items/${meta.id}/file`, filePath, meta.mime, size > BACKGROUND_FROM);
      onProgress?.(size, size);
      return;
    }
    if (!this.partFiles) throw new Error('no part file access');
    await this.call('POST', `/v1/phone/items/${meta.id}/file/start`, { v: CONTRACT_V });
    const have = new Map<number, number>();
    try {
      for (const p of (await this.listParts(meta.id)).parts) have.set(p.n, p.size);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 404) throw e;
    }
    const count = Math.ceil(size / PART_SIZE);
    for (let n = 1; n <= count; n++) {
      const offset = (n - 1) * PART_SIZE;
      const length = Math.min(PART_SIZE, size - offset);
      if (have.get(n) === length) {
        onProgress?.(Math.min(size, offset + length), size);
        continue;
      }
      const dest = `${scratchDir.replace(/\/+$/, '')}/${meta.id}.part${n}`;
      await this.partFiles.slice(filePath, offset, length, dest);
      try {
        await this.putBytes(`/v1/phone/items/${meta.id}/file/parts/${n}`, dest, 'application/octet-stream', true);
      } finally {
        await this.partFiles.remove(dest).catch(() => undefined);
      }
      onProgress?.(offset + length, size);
    }
    await this.call('POST', `/v1/phone/items/${meta.id}/file/complete`, { v: CONTRACT_V });
  }
}
