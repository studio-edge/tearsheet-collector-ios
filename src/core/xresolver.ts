// Round 9 (R9): posts of X / Twitter. All photos in full size and each video in its best MP4, in post order.
// Method: the public data that X gives for embedded posts (the syndication endpoint used by every embedded tweet on the web).
// Public posts only. No sign-in, no cookie, one request per post. When X asks for a sign-in (or the post is deleted or not
// public), the item needs attention with a clear text. There is NO attempt to get around a sign-in wall.
import { IPHONE_SAFARI_UA, type FetchFn } from '../fetchlab/methods';
import type { Resolved, ResolvedSlide } from './resolver';

const X_HOSTS = /^(?:www\.|mobile\.|m\.)?(?:x|twitter)\.com$/i;

export interface XPostRef {
  id: string;
  /** `/photo/N` or `/video/N` in the link: the slide he shared from (counts from 1). */
  index?: number;
}

/** `https://x.com/<user>/status/<id>[/photo/N]`, `/i/status/<id>`, `/i/web/status/<id>`, mobile forms. Null for other addresses. */
export function parseXPostUrl(value: string): XPostRef | null {
  let u: URL;
  try {
    u = new URL(value.trim());
  } catch {
    return null;
  }
  if (!X_HOSTS.test(u.hostname)) return null;
  const m = /\/(?:status|statuses)\/(\d{5,25})(?:\/(?:photo|video)\/(\d+))?/i.exec(u.pathname);
  if (!m) return null;
  return { id: m[1], index: m[2] ? Number(m[2]) : undefined };
}

export function isShortXLink(value: string): boolean {
  try {
    return new URL(value.trim()).hostname.toLowerCase() === 't.co';
  } catch {
    return false;
  }
}

/** The token that the syndication endpoint expects (it is a function of the post id; the web embeds compute it the same way). */
export function syndicationToken(id: string): string {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

interface Variant {
  bitrate?: number;
  content_type?: string;
  url?: string;
}
interface MediaDetail {
  type?: string;
  media_url_https?: string;
  video_info?: { variants?: Variant[]; duration_millis?: number };
}

/** The best MP4 of a video: the highest bitrate with content type video/mp4 (animated GIFs come as one MP4 too). */
export function bestMp4(variants: Variant[] | undefined): string | undefined {
  return mp4Variants(variants)[0]?.url;
}

/** Round 12: every progressive MP4 variant, the largest bitrate first. A playlist (m3u8, x-mpegURL) is never a download. */
export function mp4Variants(variants: Variant[] | undefined): Variant[] {
  const mp4 = (variants ?? []).filter((v) => v.url && (v.content_type ?? '').toLowerCase() === 'video/mp4' && !/\.m3u8(\?|$)/i.test(v.url));
  mp4.sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
  return mp4;
}

/** A photo address in full size. */
export function fullSizePhoto(url: string): string {
  const base = url.split('?')[0];
  return `${base}?name=orig`;
}

/** Reads the answer of the syndication endpoint. Pure. */
export function slidesFromTweet(json: any): { slides: ResolvedSlide[]; author?: string; text?: string; blocked?: string } {
  if (!json || typeof json !== 'object' || Object.keys(json).length === 0) return { slides: [], blocked: 'This post was not found. It may be deleted or not public.' };
  if (json.__typename === 'TweetTombstone') {
    return { slides: [], blocked: 'X does not show this post without a sign-in (private, age-limited or removed). Open it in X to save it.' };
  }
  const slides: ResolvedSlide[] = [];
  const details: MediaDetail[] = Array.isArray(json.mediaDetails) ? json.mediaDetails : [];
  for (const m of details) {
    if (m.type === 'photo' && m.media_url_https) slides.push({ url: fullSizePhoto(m.media_url_https), kind: 'image' });
    else if ((m.type === 'video' || m.type === 'animated_gif') && m.media_url_https) {
      const list = mp4Variants(m.video_info?.variants);
      const mp4 = list[0]?.url;
      if (mp4) {
        slides.push({
          url: mp4,
          kind: 'video',
          cover: m.media_url_https,
          duration: m.video_info?.duration_millis ? m.video_info.duration_millis / 1000 : undefined,
          bitrate: list[0].bitrate,
          alt: list.slice(1).map((v) => v.url as string),
        });
      }
    }
  }
  // older answers without mediaDetails: photos[] and video
  if (slides.length === 0 && Array.isArray(json.photos)) for (const p of json.photos) if (p?.url) slides.push({ url: fullSizePhoto(p.url), kind: 'image' });
  const text = typeof json.text === 'string' ? json.text.replace(/\s*https:\/\/t\.co\/\w+\s*$/g, '').trim() : undefined;
  return { slides, author: json.user?.screen_name, text };
}

export async function resolveX(sharedUrl: string, fetchFn: FetchFn): Promise<Resolved> {
  const result: Resolved = { ok: false, pageUrl: sharedUrl, slides: [], tried: [] };
  let ref = parseXPostUrl(sharedUrl);
  try {
    if (!ref && isShortXLink(sharedUrl)) {
      // t.co: one request, the address after the redirect names the post
      const res = await fetchFn(sharedUrl, { headers: { 'User-Agent': IPHONE_SAFARI_UA, Accept: 'text/html' } });
      const final = String((res as { url?: string }).url ?? '');
      ref = parseXPostUrl(final);
      result.tried.push({ methodId: 't.co-redirect', status: res.status, slides: 0 });
    }
  } catch (e) {
    result.tried.push({ methodId: 't.co-redirect', status: null, slides: 0, error: String(e) });
  }
  if (!ref) {
    result.note = 'not a post address of X';
    return result;
  }
  result.code = ref.id;
  result.groupKey = `x:${ref.id}`;
  result.pageUrl = `https://x.com/i/status/${ref.id}`;
  try {
    const url = `https://cdn.syndication.twimg.com/tweet-result?id=${ref.id}&lang=en&token=${syndicationToken(ref.id)}`;
    const res = await fetchFn(url, { headers: { 'User-Agent': IPHONE_SAFARI_UA, Accept: 'application/json' } });
    result.tried.push({ methodId: 'x-syndication', status: res.status, slides: 0 });
    if (res.status === 404) {
      result.blocked = 'This post was not found. It may be deleted or not public.';
      return result;
    }
    if (res.status === 401 || res.status === 403) {
      result.blocked = 'X asks for a sign-in for this post. Open it in X to save it.';
      return result;
    }
    if (res.status === 429) {
      result.note = 'rate limited (429)';
      return result;
    }
    if (res.status < 200 || res.status >= 300) {
      result.note = `X answered ${res.status}`;
      return result;
    }
    let json: unknown = null;
    try {
      json = JSON.parse(await res.text());
    } catch {
      json = null;
    }
    const r = slidesFromTweet(json);
    if (r.blocked) {
      result.blocked = r.blocked;
      return result;
    }
    result.author = r.author;
    result.caption = r.text;
    result.pageUrl = r.author ? `https://x.com/${r.author}/status/${ref.id}` : result.pageUrl;
    result.slides = r.slides;
    result.methodId = 'x-syndication';
    result.tried[result.tried.length - 1].slides = r.slides.length;
    result.ok = r.slides.length > 0;
    if (!result.ok) result.note = 'the post has no picture or video';
    return result;
  } catch (e) {
    result.tried.push({ methodId: 'x-syndication', status: null, slides: 0, error: String(e) });
    result.note = String(e);
    return result;
  }
}

/** `/photo/N` or `/video/N` of the shared link: the slide number he shared from. */
export function sharedSlideOfX(url: string): number | undefined {
  return parseXPostUrl(url)?.index;
}
