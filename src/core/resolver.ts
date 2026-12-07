// Turns a shared link into media addresses. Pure TypeScript (fetch passed in).
import { FETCH_METHODS, IPHONE_SAFARI_UA, isInstagramUrl, parseInstagramPath, type FetchFn, type Slide } from '../fetchlab/methods';
import { typeFromName } from './mime';
import { isShortXLink, parseXPostUrl, resolveX } from './xresolver';

export interface ResolvedSlide {
  url: string;
  kind: 'image' | 'video';
  /** A video slide whose video address was not given: only the cover picture. */
  coverOnly?: boolean;
  /** Round 9: the cover picture of a video slide (the preview on the selection page) and its length in seconds. */
  cover?: string;
  duration?: number;
  /** Round 12: lower variants of the same video (largest first) and the nominal bitrate of `url`. */
  alt?: string[];
  bitrate?: number;
}

export interface Resolved {
  ok: boolean;
  pageUrl: string;
  author?: string;
  caption?: string;
  code?: string;
  title?: string;
  slides: ResolvedSlide[];
  methodId?: string;
  note?: string;
  /** A video post whose video address no method gave. The cover picture is NOT a result. */
  videoWithheld?: boolean;
  /** Round 9: the post cannot be read (deleted, needs a sign-in): the item needs attention with this text. */
  blocked?: string;
  /** Round 11: the public page step already ran for this post (it found no media): the caller must not run it again. */
  pageStepTried?: boolean;
  /** Round 9: the key of the group of its slides (default: `ig:<code>`). */
  groupKey?: string;
  /** Requests made, for the report. */
  tried: { methodId: string; status: number | null; slides: number; error?: string }[];
}

export type Pause = () => Promise<void>;

/**
 * Round 11 (speed): called once when a public method shows a VIDEO post with the cover only. It may run the public page step
 * (one page load, no pause before it, it replaces the next method). It gives the media (`ok`) or null; null = go on with the
 * remaining methods as before.
 */
export type CoverOnlyHook = (pageUrl: string) => Promise<Resolved | null | 'stop'>;

function toSlides(list: Slide[] | undefined, pictures: string[], videos: string[], kind?: string): ResolvedSlide[] {
  const slides: ResolvedSlide[] = [];
  const source: Slide[] = list ?? pictures.map((p) => ({ picture: p }));
  const isVideoPost = (kind ?? '').toLowerCase().includes('video');
  for (const s of source) {
    if (s.video) slides.push({ url: s.video, kind: 'video', cover: s.picture, duration: s.duration });
    else if (s.picture) slides.push({ url: s.picture, kind: 'image', coverOnly: isVideoPost && source.length === 1 ? true : undefined });
  }
  if (!list && videos.length && slides.length === 0) for (const v of videos) slides.push({ url: v, kind: 'video' });
  return slides;
}

/** Instagram: the 3 methods of the study, in order, until one gives media. */
export async function resolveInstagram(sharedUrlIn: string, fetchFn: FetchFn, pause: Pause, onCoverOnly?: CoverOnlyHook): Promise<Resolved> {
  let hookDone = false;
  let sharedUrl = sharedUrlIn;
  // Round 6: the iPhone app gives /share/reel/<id> or /share/p/<id>. The id is not the short code.
  // One request follows the redirect to the real /reel/<code>/ address.
  if (/instagram\.com\/share\//i.test(sharedUrlIn)) {
    try {
      const res = await fetchFn(sharedUrlIn, { headers: { 'User-Agent': IPHONE_SAFARI_UA, 'Accept-Language': 'en-US,en;q=0.9', Accept: 'text/html,application/xhtml+xml' } });
      const finalUrl = String((res as { url?: string }).url ?? '');
      if (finalUrl && !/instagram\.com\/share\//i.test(finalUrl) && parseInstagramPath(finalUrl)) sharedUrl = finalUrl;
      await pause();
    } catch {
      /* fall through: the share address then fails to parse like before */
    }
  }
  const parsed = /instagram\.com\/share\//i.test(sharedUrl) ? null : parseInstagramPath(sharedUrl);
  const linkIsVideo = !!parsed && parsed.kind !== 'p';
  let coverFallback = false;
  const result: Resolved = {
    ok: false,
    pageUrl: parsed ? `https://www.instagram.com/${parsed.kind === 'reels' ? 'reel' : parsed.kind}/${parsed.code}/` : sharedUrl,
    code: parsed?.code,
    slides: [],
    tried: [],
  };
  if (!parsed) {
    result.note = 'not a post, reel or tv link';
    return result;
  }
  let first = true;
  for (const method of FETCH_METHODS) {
    const req = method.buildRequest(sharedUrl);
    if (!req) continue;
    if (!first) await pause();
    first = false;
    try {
      const res = await fetchFn(req.url, { headers: req.headers });
      // Study step 2: stop at once on 429 or a redirect to the login page. More requests only make it worse.
      const finalUrl = String((res as { url?: string }).url ?? '');
      if (res.status === 429 || /accounts\/login/.test(finalUrl)) {
        result.tried.push({ methodId: method.id, status: res.status === 429 ? 429 : 302, slides: 0 });
        result.note = res.status === 429 ? 'rate limited (429)' : 'login page';
        return result;
      }
      const contentType = (res.headers?.get('content-type') ?? '').toLowerCase();
      const binary = contentType.startsWith('image/') || contentType.startsWith('video/');
      const body = binary ? '' : await res.text();
      let slides: ResolvedSlide[] = [];
      let author: string | undefined;
      let caption: string | undefined;
      let lastKindVideo = false;
      if (res.status >= 200 && res.status < 300) {
        if (method.id === 'media-size-l') {
          if (binary) slides = [{ url: req.url, kind: 'image', coverOnly: true }];
        } else if (method.extract) {
          const ex = method.extract(body, { contentType });
          slides = toSlides(ex.slides, ex.pictures, ex.videos, ex.kind);
          lastKindVideo = (ex.kind ?? '').toLowerCase().includes('video');
          if (ex.note && ex.note.includes('cover') && slides.length === 1) slides[0].coverOnly = true;
          author = ex.author;
          caption = ex.caption;
        }
      }
      result.tried.push({ methodId: method.id, status: res.status, slides: slides.length });
      // Round 6: a video post that gives only its cover is NOT a result. Try the next method for the video.
      if (slides.length > 0 && slides.every((x) => x.coverOnly) && (linkIsVideo || lastKindVideo)) {
        coverFallback = true;
        result.author = author ?? result.author;
        result.caption = caption ?? result.caption;
        if (onCoverOnly && !hookDone) {
          hookDone = true;
          const page = await onCoverOnly(result.pageUrl).catch(() => null);
          result.pageStepTried = true;
          // 'stop': the signed-in page step ran and gave no media: no more public methods
          if (page === 'stop') {
            result.videoWithheld = true;
            result.note = 'the page gave no media';
            return result;
          }
          if (page && page.ok && page.slides.length > 0 && !page.slides.every((x) => x.coverOnly)) return { ...page, tried: [...result.tried, ...page.tried] };
        }
        continue;
      }
      if (slides.length > 0) {
        result.ok = true;
        result.slides = slides;
        result.author = author ?? result.author;
        result.caption = caption ?? result.caption;
        result.methodId = method.id;
        return result;
      }
    } catch (e) {
      result.tried.push({ methodId: method.id, status: null, slides: 0, error: String(e) });
    }
  }
  if (coverFallback) {
    result.videoWithheld = true;
    result.note = 'the public methods gave the cover only';
    return result;
  }
  result.note = 'no media found by any method';
  return result;
}

function metaContent(html: string, prop: string): string | undefined {
  const a = new RegExp(`<meta[^>]*(?:property|name)=["']${prop}["'][^>]*content=["']([^"']+)["']`, 'i').exec(html);
  if (a) return a[1];
  const b = new RegExp(`<meta[^>]*content=["']([^"']+)["'][^>]*(?:property|name)=["']${prop}["']`, 'i').exec(html);
  return b?.[1];
}

function decode(text: string): string {
  return text.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0*39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

export function absoluteUrl(base: string, ref: string): string {
  if (/^https?:\/\//i.test(ref)) return ref;
  if (ref.startsWith('//')) return base.split(':')[0] + ':' + ref;
  const m = /^(https?:\/\/[^/]+)(\/[^?#]*)?/i.exec(base);
  if (!m) return ref;
  if (ref.startsWith('/')) return m[1] + ref;
  const dir = (m[2] ?? '/').replace(/[^/]*$/, '');
  return m[1] + dir + ref;
}

/** Other pages: a direct file link, or og:video / og:image of the page. */
export async function resolveGenericLink(url: string, fetchFn: FetchFn): Promise<Resolved> {
  const base: Resolved = { ok: false, pageUrl: url, slides: [], tried: [] };
  const t = typeFromName(url);
  if (t.kind === 'image' || t.kind === 'video') {
    return { ...base, ok: true, slides: [{ url, kind: t.kind }], methodId: 'direct-file', tried: [{ methodId: 'direct-file', status: null, slides: 1 }] };
  }
  try {
    const res = await fetchFn(url, {
      headers: { 'User-Agent': IPHONE_SAFARI_UA, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.9' },
    });
    const ct = (res.headers?.get('content-type') ?? '').toLowerCase();
    if (ct.startsWith('image/')) return { ...base, ok: true, slides: [{ url, kind: 'image' }], methodId: 'direct-file', tried: [{ methodId: 'direct-file', status: res.status, slides: 1 }] };
    if (ct.startsWith('video/')) return { ...base, ok: true, slides: [{ url, kind: 'video' }], methodId: 'direct-file', tried: [{ methodId: 'direct-file', status: res.status, slides: 1 }] };
    const html = await res.text();
    const title = decode(metaContent(html, 'og:title') ?? /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '').trim() || undefined;
    const video = metaContent(html, 'og:video:secure_url') ?? metaContent(html, 'og:video');
    const image = metaContent(html, 'og:image:secure_url') ?? metaContent(html, 'og:image') ?? metaContent(html, 'twitter:image');
    const slides: ResolvedSlide[] = [];
    if (video && typeFromName(decode(video)).kind === 'video') slides.push({ url: absoluteUrl(url, decode(video)), kind: 'video' });
    else if (image) slides.push({ url: absoluteUrl(url, decode(image)), kind: 'image' });
    return { ...base, ok: slides.length > 0, title, slides, methodId: 'og', tried: [{ methodId: 'og', status: res.status, slides: slides.length }], note: slides.length ? undefined : 'no og:image or og:video' };
  } catch (e) {
    return { ...base, note: String(e), tried: [{ methodId: 'og', status: null, slides: 0, error: String(e) }] };
  }
}

export async function resolveLink(url: string, fetchFn: FetchFn, pause: Pause, onCoverOnly?: CoverOnlyHook): Promise<Resolved> {
  if (isInstagramUrl(url)) return resolveInstagram(url, fetchFn, pause, onCoverOnly);
  if (parseXPostUrl(url) || isShortXLink(url)) return resolveX(url, fetchFn);
  return resolveGenericLink(url, fetchFn);
}
