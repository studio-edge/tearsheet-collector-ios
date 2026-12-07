// The signed-in page reader (round 10, B82): logic only, no native code. A "page host" (a hidden web view on the phone,
// a fake in the tests) loads ONE post page, the page script sends ONE message, and this file turns it into the same
// `Resolved` shape as the public resolver. Hard rules (tested in __tests__/igsignin.test.ts):
//  - the message is validated against a fixed list of fields; every other field is dropped;
//  - every media address must be https (or the test host) on an Instagram CDN host;
//  - a log line holds only words and numbers (safeLine); an error is a fixed code, never the error text;
//  - one page load for one share; stop at once on a security check, an ended session or a 429.
import { isInstagramHost, postRefFromUrl } from './igParse';
import type { Resolved, ResolvedSlide } from './resolver';

export type ReaderCode = 'done' | 'public-no-media' | 'not-signed-in' | 'session-ended' | 'challenge' | 'unknown-shape' | 'no-video' | 'timeout' | 'load-error' | 'rate-limited' | 'bad-address' | 'not-allowed';

export class ReaderLoadError extends Error {
  constructor(public code: 'timeout' | 'load-error' | 'rate-limited') {
    super(code);
    this.name = 'ReaderLoadError';
  }
}

export interface RawLoad {
  /** What the page script posted (a JSON text or an object). Untrusted. */
  message: unknown;
}

export interface PageHost {
  /** Loads the page, runs the page script and gives its ONE message. Rejects with ReaderLoadError. */
  load(url: string, mode: 'post' | 'probe' | 'public', timeoutMs: number): Promise<RawLoad>;
}

export const IG_ORIGIN = 'https://www.instagram.com';

/** The origin of the pages. A test host counts only in a development build and only when it is this PC (loopback). */
export function igOrigin(testHost: string, allowTestHost: boolean): string {
  if (allowTestHost && /^http:\/\/(127\.0\.0\.1|localhost)(:\d{2,5})?\/?$/.test(testHost.trim())) return testHost.trim().replace(/\/+$/, '');
  return IG_ORIGIN;
}

// ---- the message of the page script ----

export interface ReaderSlide {
  kind: 'image' | 'video';
  url: string;
  width: number;
  height: number;
  cover?: string;
  duration?: number;
  /** Round 12: lower renditions of a video (the fallback after repeated download failures). */
  alt?: string[];
}
export interface ReaderDiag {
  jsonBlocks: number;
  hasMediaBlock: boolean;
  mediaKeys: string[];
  requestStatus: number | null;
  ms: number;
  /** Round 12: what the page held (counts and words only). */
  videoTags?: number;
  wall?: boolean;
  pathKind?: string;
}
export interface ReaderMessage {
  state: 'done' | 'login' | 'challenge' | 'nodata' | 'novideo' | 'other';
  route?: 'page-data' | 'media-info' | 'page-meta' | 'video-element';
  code?: string;
  author?: string;
  caption?: string;
  unreadable: number;
  slides: ReaderSlide[];
  diag?: ReaderDiag;
}

const STATES = new Set(['done', 'login', 'challenge', 'nodata', 'novideo', 'other']);
const ROUTES = new Set(['page-data', 'media-info', 'page-meta', 'video-element']);
const piece = (...p: string[]) => p.join('');
const CDN_SUFFIXES = [piece('cdn', 'instagram.com'), piece('fb', 'cdn.net'), '.cdn.example.com'];

/** An address of a media file that the app accepts: https on an Instagram CDN host, or the test host (loopback, development build). */
export function isMediaUrl(url: unknown, testOrigin: string | null): url is string {
  if (typeof url !== 'string' || url.length > 4000) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (testOrigin) {
    try {
      if (u.origin === new URL(testOrigin).origin) return true;
    } catch {
      /* ignore */
    }
  }
  if (u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  return CDN_SUFFIXES.some((s) => (s.startsWith('.') ? h.endsWith(s) : h === s || h.endsWith('.' + s)));
}

const num = (v: unknown, max = 100000) => (typeof v === 'number' && isFinite(v) && v >= 0 ? Math.min(Math.round(v), max) : 0);

/** Takes the raw message and returns only the fields of the contract, or null. Unknown fields are dropped. */
export function validateMessage(raw: unknown, testOrigin: string | null = null): ReaderMessage | null {
  let o: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.length > 400_000) return null;
    try {
      o = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!o || typeof o !== 'object') return null;
  const m = o as Record<string, unknown>;
  if (m.v !== 1 || typeof m.state !== 'string' || !STATES.has(m.state)) return null;
  const out: ReaderMessage = { state: m.state as ReaderMessage['state'], unreadable: num(m.unreadable, 1000), slides: [] };
  if (typeof m.route === 'string' && ROUTES.has(m.route)) out.route = m.route as ReaderMessage['route'];
  if (typeof m.code === 'string' && /^[A-Za-z0-9_-]{5,40}$/.test(m.code)) out.code = m.code;
  if (typeof m.author === 'string' && /^[A-Za-z0-9._]{1,40}$/.test(m.author)) out.author = m.author;
  if (typeof m.caption === 'string') out.caption = m.caption.slice(0, 5000);
  if (Array.isArray(m.slides)) {
    for (const s of m.slides.slice(0, 60)) {
      if (!s || typeof s !== 'object') return null;
      const r = s as Record<string, unknown>;
      if ((r.kind !== 'image' && r.kind !== 'video') || !isMediaUrl(r.url, testOrigin)) return null; // one bad address: the whole message is refused
      const slide: ReaderSlide = { kind: r.kind, url: r.url, width: num(r.width), height: num(r.height) };
      if (r.cover !== undefined && isMediaUrl(r.cover, testOrigin)) slide.cover = r.cover;
      if (typeof r.duration === 'number' && r.duration > 0) slide.duration = Math.min(r.duration, 86400);
      if (Array.isArray(r.alt)) {
        const good = r.alt.slice(0, 3).filter((u): u is string => isMediaUrl(u, testOrigin));
        if (good.length) slide.alt = good;
      }
      out.slides.push(slide);
    }
  }
  if (m.diag && typeof m.diag === 'object') {
    const d = m.diag as Record<string, unknown>;
    out.diag = {
      jsonBlocks: num(d.jsonBlocks, 10000),
      hasMediaBlock: d.hasMediaBlock === true,
      mediaKeys: Array.isArray(d.mediaKeys) ? d.mediaKeys.filter((k): k is string => typeof k === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(k)).slice(0, 24) : [],
      requestStatus: typeof d.requestStatus === 'number' ? Math.round(d.requestStatus) : null,
      ms: num(d.ms, 3_600_000),
      videoTags: num(d.videoTags, 1000),
      wall: d.wall === true,
      pathKind: typeof d.pathKind === 'string' && /^[a-z_]{1,16}$/.test(d.pathKind) ? d.pathKind : 'other',
    };
  }
  return out;
}

// ---- the result ----

export interface ReaderResult {
  code: ReaderCode;
  /** Which step answered: the public page (no sign-in) or the signed-in page. */
  step?: 'public-page' | 'signed-in';
  resolved?: Resolved;
  route?: string;
  items: number;
  ms: number;
  /** Key names and counts when the page shape is not known. */
  diag?: ReaderDiag;
}

const TEXTS: Record<ReaderCode, string> = {
  done: 'Read with your Instagram sign-in.',
  'not-signed-in': 'The app found no video on the public page. Sign in to Instagram in Settings, or try again.',
  'public-no-media': 'The app found no video on the public page. Sign in to Instagram in Settings, or try again.',
  'session-ended': 'Your Instagram sign-in ended. Open Settings, then Instagram, and sign in again.',
  challenge: 'Instagram asks for a security check. Open Settings, then Instagram, and finish the check.',
  'unknown-shape': 'The post page has a shape that this app does not know. Open the post in the browser.',
  'no-video': 'Instagram gives no video file for this post, also with your sign-in. Open the post in the browser.',
  timeout: 'The post page did not load in time. The phone tries again later.',
  'load-error': 'The post page did not load. The phone tries again later.',
  'rate-limited': 'Instagram asks to wait (429). The phone tries again later.',
  'bad-address': 'This is not the address of an Instagram post.',
  'not-allowed': 'The phone reads a post with your sign-in only when you share it and the app is open.',
};

/** The fixed text of an outcome (never a raw error message). */
export function outcomeText(code: ReaderCode): string {
  return TEXTS[code];
}

/** How the queue treats an outcome: the text, whether it tries again, and the wait. */
export function itemErrorFor(code: ReaderCode): { text: string; retryable: boolean; retryAfterMs?: number } {
  const retryable = code === 'timeout' || code === 'load-error' || code === 'rate-limited';
  return { text: TEXTS[code], retryable, retryAfterMs: code === 'rate-limited' ? 600_000 : undefined };
}

/** A log line that is safe by construction: words, numbers and a few signs only, 120 characters at most. */
export function safeLine(line: string): string {
  return /^[A-Za-z0-9 :=_.,;()/-]{1,120}$/.test(line) ? line : line.replace(/[^A-Za-z0-9 :=_.,;()/-]/g, '?').slice(0, 120);
}

export interface ReadDeps {
  host: PageHost;
  /** The origin of the pages (IG_ORIGIN in a release build). */
  origin: string;
  now(): number;
  /** Breadcrumb writer. Gets only safeLine text. */
  log(line: string): void;
  timeoutMs?: number;
}

export const READ_TIMEOUT_MS = 20_000;

/** The address of the post page that the reader loads: only /<kind>/<code>/ of the origin, no query, no other part of the shared address. */
export function readerUrl(pageUrl: string, origin: string): { url: string; ref: { kind: 'p' | 'reel' | 'tv'; code: string } } | null {
  let u: URL;
  try {
    u = new URL(pageUrl);
  } catch {
    return null;
  }
  if (!isInstagramHost(u.hostname)) return null;
  const ref = postRefFromUrl(pageUrl);
  if (!ref) return null;
  return { url: `${origin}/${ref.kind}/${ref.code}/`, ref };
}

function slidesOf(m: ReaderMessage): ResolvedSlide[] {
  return m.slides.map((s) => ({ url: s.url, kind: s.kind, cover: s.cover, duration: s.duration, alt: s.alt }));
}

/** Reads ONE post page with the sign-in. Never throws. */
export async function readSignedInPost(pageUrl: string, deps: ReadDeps, step: 'public-page' | 'signed-in' = 'signed-in'): Promise<ReaderResult> {
  const t0 = deps.now();
  const done = (r: Omit<ReaderResult, 'ms'>): ReaderResult => {
    const res = { ...r, step, ms: deps.now() - t0 };
    deps.log(safeLine(`reader: ${res.code} step=${step} route=${res.route ?? 'none'} items=${res.items} ms=${res.ms}`));
    return res;
  };
  const target = readerUrl(pageUrl, deps.origin);
  if (!target) return done({ code: 'bad-address', items: 0 });
  deps.log(safeLine(`reader: start kind=${target.ref.kind}`));
  let raw: RawLoad;
  try {
    raw = await deps.host.load(target.url, step === 'public-page' ? 'public' : 'post', deps.timeoutMs ?? READ_TIMEOUT_MS);
  } catch (e) {
    return done({ code: e instanceof ReaderLoadError ? e.code : 'load-error', items: 0 });
  }
  const testOrigin = deps.origin === IG_ORIGIN ? null : deps.origin;
  const m = validateMessage(raw.message, testOrigin);
  if (!m) return done({ code: 'unknown-shape', items: 0 });
  if (step === 'public-page' && m.state !== 'done') return done({ code: 'public-no-media', items: 0, diag: m.diag }); // a wall, a check or no media: the next step decides
  if (m.state === 'login') return done({ code: 'session-ended', items: 0 });
  if (m.state === 'challenge') return done({ code: 'challenge', items: 0 });
  if (m.state === 'novideo') return done({ code: 'no-video', route: m.route, items: 0 });
  if (m.state !== 'done' || m.slides.length === 0) return done({ code: step === 'public-page' ? 'public-no-media' : 'unknown-shape', items: 0, diag: m.diag });
  const route = m.route ?? 'page-data';
  const canonical = `${IG_ORIGIN}/${target.ref.kind}/${target.ref.code}/`;
  const resolved: Resolved = {
    ok: true,
    pageUrl: canonical,
    author: m.author,
    caption: m.caption,
    code: target.ref.code,
    slides: slidesOf(m),
    methodId: `${step}:${route}`,
    tried: [{ methodId: `${step}:${route}`, status: null, slides: m.slides.length }],
  };
  return done({ code: 'done', resolved, route, items: m.slides.length });
}

/** One load of the sign-in page: 'login' = signed out, 'other' = still signed in, 'challenge'. Used to PROVE a sign-out. */
export async function probeSignInState(deps: ReadDeps): Promise<'login' | 'other' | 'challenge' | 'error'> {
  try {
    const raw = await deps.host.load(`${deps.origin}/accounts/login/`, 'probe', deps.timeoutMs ?? READ_TIMEOUT_MS);
    const m = validateMessage(raw.message, null);
    deps.log(safeLine(`probe: ${m ? m.state : 'unknown'}`));
    return m && (m.state === 'login' || m.state === 'other' || m.state === 'challenge') ? m.state : 'error';
  } catch {
    deps.log('probe: error');
    return 'error';
  }
}

// ---- the use rule (P5) ----

export interface UseInput {
  isInstagram: boolean;
  /** The result of the public route. */
  resolved: Pick<Resolved, 'ok' | 'videoWithheld' | 'note' | 'slides'>;
  appState: string;
  /** Has the reader already read for this share? */
  alreadyRead: boolean;
}
export type UseDecision = { use: true } | { use: false; why: 'not-instagram' | 'public-ok' | 'not-gated' | 'background' | 'already-read' };

/** Only for a post that he shares, only when the public methods gave no media, only with the app in front, once per step. The sign-in is not needed for the public page step. */
export function readerDecision(i: UseInput): UseDecision {
  if (!i.isInstagram) return { use: false, why: 'not-instagram' };
  if (i.resolved.ok && i.resolved.slides.length > 0 && !i.resolved.videoWithheld) return { use: false, why: 'public-ok' };
  const gated = i.resolved.videoWithheld === true || /login page/.test(i.resolved.note ?? '') || (!i.resolved.ok && i.resolved.slides.length === 0 && !/rate limited/.test(i.resolved.note ?? ''));
  if (!gated) return { use: false, why: 'not-gated' };
  // only a real 'background' blocks: the app is 'inactive' while iOS asks "Open in ...?" or switches apps (run 47297463615: trials 1, 2)
  if (i.appState === 'background') return { use: false, why: 'background' };
  if (i.alreadyRead) return { use: false, why: 'already-read' };
  return { use: true };
}

/** Counts the page loads: one per share, 3 seconds between two loads, a full stop after a check, an ended session or a 429. */
export class ReaderGate {
  private shares = new Set<string>();
  private lastEnd = 0;
  private lastBase = '';
  halted: ReaderCode | null = null;
  constructor(private now: () => number, private minGapMs = 3000) {}

  /** Returns null when the load may start, else the reason. `waitMs` = how long to wait for the gap. */
  tryStart(shareKey: string): { why: 'already-read' | 'halted'; waitMs?: number } | { why: 'wait'; waitMs: number } | null {
    if (this.halted) return { why: 'halted' };
    if (this.shares.has(shareKey)) return { why: 'already-read' };
    // the 3 s gap protects the site from fast loads of DIFFERENT posts; the two steps of one share (key `<share>:<step>`) follow at once
    const base = shareKey.split(':')[0];
    const gap = this.now() - this.lastEnd;
    if (this.lastEnd && base !== this.lastBase && gap < this.minGapMs) return { why: 'wait', waitMs: this.minGapMs - gap };
    this.shares.add(shareKey);
    this.lastBase = base;
    return null;
  }
  end(code: ReaderCode): void {
    this.lastEnd = this.now();
    if (code === 'challenge' || code === 'session-ended' || code === 'rate-limited') this.halted = code;
  }
  /** "Try again" of his: this share may be read once more (a halt after a check or an ended session stays). */
  forget(shareKey: string): void {
    this.shares.delete(shareKey);
  }
  /** Called when he signs in again. */
  resume(): void {
    this.halted = null;
    // a new sign-in is a new permission: the share that failed because of the session may be read once more
    this.shares.clear();
  }
}

/** The outcomes after which the page offers "Sign in to Instagram". */
export const SIGN_IN_CODES: ReaderCode[] = ['not-signed-in', 'public-no-media', 'session-ended', 'challenge'];

/** The sign-in outcome that an item reason text stands for (the texts are fixed), or null. */
export function signInCodeOf(reason: string | undefined): ReaderCode | null {
  if (!reason) return null;
  return SIGN_IN_CODES.find((c) => TEXTS[c] === reason) ?? null;
}

/** Round 12: the shape of a page as one line: counts and words only (key names, never a value). */
export function diagText(d: ReaderDiag | undefined): string {
  if (!d) return 'no page data';
  return `blocks=${d.jsonBlocks} mediaBlock=${d.hasMediaBlock ? 'yes' : 'no'} keys=${d.mediaKeys.join(',') || 'none'} videoTags=${d.videoTags ?? 0} wall=${d.wall ? 'yes' : 'no'} path=${d.pathKind ?? 'other'} request=${d.requestStatus ?? 'none'} ms=${d.ms}`;
}
