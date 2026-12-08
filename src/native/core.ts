// The app core on the phone: stores, pairing, catalog cache, share ingest and the queue loop.
import * as Application from 'expo-application';
import * as Device from 'expo-device';
import { Directory, File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { AppState } from 'react-native';

import { BUILD_TAG } from '../buildInfo';
import { InboxClient, parsePairingText } from '../core/client';
import { recordToAdds } from '../core/ingest';
import { IPHONE_SAFARI_UA } from '../fetchlab/methods';
import { once } from '../core/once';
import { Queue, type QueueEnv } from '../core/queue';
import { itemsOfRecord } from '../core/shareflow';
import { DEFAULT_SETTINGS, INBOX_MAX_BYTES, type Catalog, type Details, type Pairing, type QueueItem, type Settings } from '../core/types';
import { parseRecord } from '../inbox/record';
import { nativeBackground } from '../../modules/tearsheet-background';
import { groupDirectory } from './group';
import { resolveStoredPath, storePath } from './paths';
import { makeThumb } from './thumbs';
import { setForceBackgroundDownload, setLegacyMove, FileKV, nativeFiles, nativeUploader } from './adapters';
import { forgetShare, igSession, readInstagramPost, testHostAllowed } from './igWeb';

const TOKEN_KEY = 'tearsheet.phoneToken';

/** Time of a record folder from its name `yyyyMMdd-HHmmss-xxxxxxxx` (the extension makes it). 0 when the name does not fit. */
export function recordFolderTime(name: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-/.exec(name);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime() : 0;
}

/** fetch with a time limit: a call that never answers must not block the queue for ever (a stuck tick stops all later ticks). */
export function timedFetch(url: string, init?: Record<string, unknown>, ms = 45_000): Promise<Response> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  return fetch(url, { ...(init ?? {}), signal: ac.signal } as RequestInit).finally(() => clearTimeout(t));
}

export function uuid4(): string {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) out += '-';
    else if (i === 14) out += '4';
    else if (i === 19) out += hex[8 + Math.floor(Math.random() * 4)];
    else out += hex[Math.floor(Math.random() * 16)];
  }
  return out;
}

export interface CoreState {
  paired: Pairing | null;
  settings: Settings;
  summary: ReturnType<Queue['summary']>;
  items: Queue['items'];
  authRequired: boolean;
  catalogFolders: number;
  catalogTags: number;
  lastRun: string;
  lastError: string | null;
  busy: boolean;
}

export class AppCore {
  kv = new FileKV();
  settings: Settings = { ...DEFAULT_SETTINGS };
  pairing: Pairing | null = null;
  token: string | null = null;
  catalog: Catalog | null = null;
  lastRun = '';
  lastError: string | null = null;
  busy = false;
  private busySince = 0;
  queue: Queue;
  private listeners = new Set<() => void>();
  private installId = '';
  /** True after the stored queue is read (the gallery must not sync an empty list before; F2). */
  loaded = false;
  /** The lines of the last "Run self-test" (part of the Share report). */
  lastSelfTest: string[] = [];
  init = once(() => this.doInit());

  constructor() {
    const env: QueueEnv = {
      kv: this.kv,
      files: nativeFiles,
      fetch: (url, init) => timedFetch(this.rewrite(url), init) as unknown as ReturnType<QueueEnv['fetch']>,
      client: () => this.client(),
      now: () => Date.now(),
      uuid: uuid4,
      mediaDir: new Directory(Paths.document, 'media').uri.replace(/\/$/, ''),
      scratchDir: new Directory(Paths.document, 'parts').uri.replace(/\/$/, ''),
      app: { version: Application.nativeApplicationVersion ?? '0', build: BUILD_TAG },
      pause: () => new Promise<void>((r) => setTimeout(r, 3000)),
      resolvePath: resolveStoredPath,
      storePath,
      keepPreview: async (it) => {
        // F9: before the queue deletes the original, make the preview (named after the item id)
        const path = it.localPath ?? (it.source.type === 'file' ? it.source.path : undefined);
        const kind = it.meta?.kind;
        if (path && kind) await makeThumb(path, kind, `${it.id}.jpg`);
      },
      downloadHeaders: { 'User-Agent': IPHONE_SAFARI_UA },
      onChange: () => this.emit(),
      appState: () => String(AppState.currentState),
      kickLog: (line) => void nativeBackground?.log(line).catch(() => undefined),
      maxFileBytes: () => (testHostAllowed() && this.settings.testMaxBytes ? this.settings.testMaxBytes : INBOX_MAX_BYTES),
      igReader: { signedIn: async () => (await igSession.load()).signedIn, read: (u, k, st) => readInstagramPost(u, k, st), forget: (k) => forgetShare(k) },
    };
    this.queue = new Queue(env);
  }

  /** Test only (settings.testHost): page requests to Instagram go to the mock server. Empty setting = no change. */
  private rewrite(url: string): string {
    const host = testHostAllowed() ? this.settings.testHost : '';
    return host && url.startsWith('https://www.instagram.com/') ? host.replace(/\/+$/, '') + url.slice('https://www.instagram.com'.length) : url;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const l of this.listeners) l();
  }

  state(): CoreState {
    return {
      paired: this.pairing,
      settings: this.settings,
      summary: this.queue.summary(),
      items: this.queue.items,
      authRequired: this.queue.authRequired,
      catalogFolders: this.catalog?.folders.length ?? 0,
      catalogTags: this.catalog?.tags.length ?? 0,
      lastRun: this.lastRun,
      lastError: this.lastError,
      busy: this.busy,
    };
  }

  groupDir(): Directory | null {
    return groupDirectory();
  }

  private async doInit(): Promise<void> {
    try {
      const s = await this.kv.get('settings');
      if (s) this.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(s) };
      const p = await this.kv.get('pairing');
      if (p) this.pairing = JSON.parse(p);
      const c = await this.kv.get('catalog');
      if (c) this.catalog = JSON.parse(c);
      let id = await this.kv.get('installId');
      if (!id) {
        id = uuid4();
        await this.kv.set('installId', id);
      }
      this.installId = id;
      this.token = await SecureStore.getItemAsync(TOKEN_KEY);
      if (this.pairing && !this.token) this.pairing = null;
    } catch (e) {
      this.lastError = String(e);
    }
    await this.queue.load();
    this.loaded = true;
    setLegacyMove(this.settings.legacyMove);
    setForceBackgroundDownload(!!this.settings.forceBackgroundDownload);
    // Round 8: these three writes are not needed to show the share page: they run beside it.
    void (async () => {
      await this.writeGroupSettings().catch(() => undefined);
      await this.writeAuthFile();
      try {
        const g = this.groupDir();
        if (g) await nativeBackground?.excludeFromBackup(g.uri + 'state'); // F13
      } catch {
        /* not important */
      }
    })();
    this.emit();
  }

  private uploader = nativeUploader;

  client(): InboxClient | null {
    if (!this.pairing || !this.token) return null;
    return new InboxClient(this.pairing.serverUrl, this.token, (u, i) => timedFetch(u, i) as never, this.uploader, nativeFiles);
  }

  /** The extension reads settings.json and catalog.json from the App Group. */
  private async writeGroupFile(name: string, text: string) {
    const g = this.groupDir();
    if (!g) return;
    const f = new File(g.uri, name);
    if (!f.exists) f.create();
    await f.write(text);
  }
  /** The Share Extension and the Safari extension read bg/auth.json to start the background kick (see BackgroundKick.swift). */
  private async writeAuthFile() {
    try {
      if (this.pairing && this.token) {
        await nativeBackground?.writeAuth(JSON.stringify({ serverUrl: this.pairing.serverUrl, token: this.token }));
      } else {
        await nativeBackground?.clearAuth();
      }
    } catch (e) {
      this.lastError = `auth file: ${String((e as Error)?.message ?? e)}`;
    }
  }

  async writeGroupSettings() {
    await this.writeGroupFile('settings.json', JSON.stringify({ saveMode: this.settings.saveMode, autoForInstagram: this.settings.autoForInstagram }));
  }

  async saveSettings(patch: Partial<Settings>) {
    this.settings = { ...this.settings, ...patch };
    await this.kv.set('settings', JSON.stringify(this.settings));
    await this.writeGroupSettings();
    this.emit();
  }

  /** Pair with the QR text (or the pasted text). The server address comes from the text unless typed. */
  async pair(text: string, serverOverride?: string): Promise<{ ok: boolean; message: string }> {
    const parsed = parsePairingText(text);
    if ('error' in parsed) return { ok: false, message: parsed.error };
    const serverUrl = (serverOverride || parsed.serverUrl).replace(/\/+$/, '');
    const anon = new InboxClient(serverUrl, null, (u, i) => timedFetch(u, i) as never);
    try {
      const r = await anon.pair({
        code: parsed.code,
        installId: this.installId,
        deviceName: (Device.deviceName ?? Device.modelName ?? 'iPhone').slice(0, 60),
        model: Device.modelName ?? 'iPhone',
        osVersion: String(Device.osVersion ?? ''),
        appVersion: `${Application.nativeApplicationVersion ?? ''} ${BUILD_TAG}`.trim(),
      });
      await SecureStore.setItemAsync(TOKEN_KEY, r.phoneToken, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
      this.token = r.phoneToken;
      this.pairing = { serverUrl, phoneId: r.phoneId, personName: r.person.name, pairedAt: Date.now() };
      await this.kv.set('pairing', JSON.stringify(this.pairing));
      await this.writeAuthFile();
      this.queue.authRequired = false;
      await this.saveSettings({ serverUrl });
      this.lastError = null;
      await this.syncCatalog();
      this.emit();
      return { ok: true, message: `Paired as ${r.person.name}.` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  async unpair(): Promise<void> {
    try {
      await this.client()?.unpair();
    } catch {
      /* offline: the token is removed here anyway */
    }
    await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => undefined);
    this.token = null;
    this.pairing = null;
    await this.kv.set('pairing', '');
    await this.writeAuthFile();
    this.emit();
  }

  async syncCatalog(): Promise<void> {
    const c = this.client();
    if (!c) return;
    try {
      const fresh = await c.catalog(this.catalog?.etag);
      if (fresh) {
        this.catalog = fresh;
        await this.kv.set('catalog', JSON.stringify(fresh));
        await this.writeGroupFile('catalog.json', JSON.stringify({ folders: fresh.folders, tags: fresh.tags }));
      }
    } catch (e) {
      this.lastError = `catalog: ${(e as Error).message}`;
    }
  }

  private ingestChain: Promise<number> = Promise.resolve(0);

  /**
   * Reads new share records from the App Group into the queue.
   * Round 9 (R6a): one owner at a time. A second call (the tick and the share page) waits for the first and then finds nothing new,
   * so a record is never taken in by two paths ("record.json couldn't be moved ... already exists").
   */
  ingest(): Promise<number> {
    const next = this.ingestChain.then(
      () => this.ingestOnce(),
      () => this.ingestOnce(),
    );
    this.ingestChain = next.catch(() => 0);
    return next;
  }

  private async ingestOnce(): Promise<number> {
    const g = this.groupDir();
    if (!g) return 0;
    const inbox = new Directory(g.uri, 'inbox');
    if (!inbox.exists) return 0;
    let added = 0;
    for (const entry of inbox.list()) {
      if (!(entry instanceof Directory)) continue;
      const rec = new File(entry.uri, 'record.json');
      if (!rec.exists) {
        // F12: a folder that has no record and is older than a day (the extension ended before it saved) is cleaned up.
        const age = Date.now() - recordFolderTime(entry.name);
        if (!new File(entry.uri, 'record.ingested.json').exists && age > 86_400_000 && age < 3_650 * 86_400_000) {
          try {
            entry.delete();
          } catch {
            /* try again next time */
          }
        }
        continue;
      }
      try {
        const record = parseRecord(await rec.text());
        if (!record) continue;
        // Round 9: the extension writes interactive.flag when it opened the app for a selection page: the items wait for it.
        const interactive = new File(entry.uri, 'interactive.flag').exists;
        const { adds } = recordToAdds(record, entry.uri);
        const made = await this.queue.add(adds.map((a) => ({ ...a, hold: interactive })));
        added += made.length;
        const done = new File(entry.uri, 'record.ingested.json');
        if (done.exists) done.delete();
        await rec.move(done);
      } catch (e) {
        this.lastError = `ingest ${entry.name}: ${(e as Error).message}`;
      }
    }
    return added;
  }

  /** The items of one share record. */
  private recordMatcher(id: string): (it: QueueItem) => boolean {
    return (it) => itemsOfRecord([it], id).length > 0;
  }

  /**
   * Round 9: the selection page. Reads the new records, resolves the links of the record (no download), keeps the items on hold.
   * The page renews the hold while it is open.
   */
  async prepareShare(id: string): Promise<void> {
    await this.init();
    await this.ingest();
    const match = this.recordMatcher(id);
    this.queue.touchHold(match);
    await this.queue.resolveRecord(match);
    this.emit();
  }

  /** Round 10: after the Instagram sign-in the same share goes on: held items that needed attention are read again. */
  async continueShare(id: string): Promise<void> {
    const match = this.recordMatcher(id);
    await this.queue.reopenHeld(match);
    this.queue.touchHold(match);
    await this.queue.resolveRecord(match);
    this.emit();
  }

  keepHold(id: string): void {
    this.queue.touchHold(this.recordMatcher(id));
  }

  /** Save on the selection page: apply the choice (unticked slides go, the details and the group count are set), remember the folder. */
  async saveShare(id: string, selectedIds: string[], details: Details): Promise<void> {
    await this.queue.applySelection(this.recordMatcher(id), selectedIds, details);
    if (details.folderId !== undefined || details.folderPath !== undefined) {
      await this.saveSettings({ lastFolderId: details.folderId ?? null, lastFolderPath: details.folderPath ?? null });
    }
    this.emit();
  }

  /** Cancel on the selection page: the record goes. */
  async cancelShare(id: string): Promise<void> {
    await this.queue.dropRecord(this.recordMatcher(id));
    this.emit();
  }

  /** "Save without asking": everything of the record, no details. */
  async autoShare(id: string): Promise<void> {
    const match = this.recordMatcher(id);
    await this.queue.applySelection(
      match,
      this.queue.items.filter(match).map((i) => i.id),
      {},
    );
    this.emit();
  }

  /**
   * Round 9: runs the items of this record at once, several at the same time, before other queue work. Each item goes download,
   * hash, create, hand the bytes to an iOS background session. Returns when nothing of this record is due.
   */
  async runShare(id: string): Promise<void> {
    await this.init();
    this.emit();
    await this.queue.run(this.recordMatcher(id), { concurrency: this.settings.shareParallel ?? 4 });
    this.emit();
  }

  /** More run time after the app went back to the source app (about 30 s). Returns the id to give to endBackground. */
  async beginBackground(name: string): Promise<number | null> {
    try {
      return (await nativeBackground?.beginBackgroundTask(name)) ?? null;
    } catch {
      return null;
    }
  }

  async endBackground(taskId: number | null): Promise<void> {
    if (taskId === null) return;
    try {
      await nativeBackground?.endBackgroundTask(taskId);
    } catch {
      /* the task ends by itself */
    }
  }

  /** A line in the log of the Share report (kick.log). Never throws. */
  async log(text: string): Promise<void> {
    try {
      await nativeBackground?.log(text);
    } catch {
      /* no log is no fault */
    }
  }

  /** One round: ingest, send, read the status feed. Safe to call often. */
  async tick(): Promise<void> {
    // a tick that has run for more than 10 minutes is taken as stuck: start a new one
    if (this.busy && Date.now() - this.busySince < 600_000) return;
    this.busy = true;
    this.busySince = Date.now();
    this.emit();
    try {
      await this.ingest();
      await this.queue.run();
      await this.queue.refreshStatus();
      this.lastRun = new Date().toISOString();
    } catch (e) {
      this.lastError = String((e as Error)?.message ?? e);
    } finally {
      this.busy = false;
      this.emit();
    }
  }
}

export const core = new AppCore();
