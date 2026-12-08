// Fetch lab: ways to read a shared instagram.com link (see analysis/04-instagram-fetch-study.md, section 5).
// Add a new method = add one object to FETCH_METHODS. Pure TypeScript (fetch is passed in): Jest tests it on any PC.

export const IPHONE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

const BASE_HEADERS: Record<string, string> = {
  'User-Agent': IPHONE_SAFARI_UA,
  'Accept-Language': 'en-US,en;q=0.9',
  Accept: 'text/html,application/xhtml+xml',
};

export interface Slide {
  picture?: string;
  video?: string;
  /** Seconds, when the page says so (round 9: shown on the selection page). */
  duration?: number;
}

export interface Extracted {
  pictures: string[];
  videos: string[];
  /** One entry per slide, in order (a video slide has both picture and video). */
  slides?: Slide[];
  author?: string;
  caption?: string;
  kind?: string;
  note?: string;
}

export interface ResponseInfo {
  contentType: string;
}

export interface FetchMethod {
  id: string;
  title: string;
  /** Build the request for a shared link. Return null when the link does not fit. */
  buildRequest(sharedUrl: string): { url: string; headers: Record<string, string> } | null;
  /** Read picture and video URLs from the response. Without it the generic counter is used. */
  extract?(body: string, info: ResponseInfo): Extracted;
}

export interface MethodResult {
  methodId: string;
  title: string;
  requestUrl: string | null;
  status: number | null;
  bytes: number;
  pictureUrls: number;
  videoUrls: number;
  kind?: string;
  author?: string;
  note?: string;
  error?: string;
  ms: number;
}

export type FetchFn = (
  url: string,
  init: { headers: Record<string, string>; method?: string },
) => Promise<{ status: number; text(): Promise<string>; headers?: { get(name: string): string | null } }>;

export function isInstagramUrl(value: string): boolean {
  return /^https?:\/\/(?:www\.)?instagram\.com\//i.test(value.trim());
}

/** Instagram short code and kind from a post, reel or tv URL. */
export function parseInstagramPath(value: string): { kind: string; code: string } | null {
  const m = value.match(/instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
  if (!m) return null;
  return { kind: m[1].toLowerCase(), code: m[2] };
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&#0*64;/g, '@')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function cleanEscapes(text: string): string {
  return text.replace(/\\u0026/g, '&').replace(/\\\//g, '/').replace(/&amp;/g, '&');
}

/** Generic counter: distinct picture and video URLs of the Instagram CDN in a page (HTML or JSON). */
export function countMedia(body: string): { pictureUrls: number; videoUrls: number } {
  const text = cleanEscapes(body);
  const pictures = new Set<string>();
  const videos = new Set<string>();
  for (const url of text.match(/https?:\/\/[^\s"'<>\\]+/g) ?? []) {
    const noQuery = url.split('?')[0].toLowerCase();
    const host = url.replace(/^https?:\/\//, '').split('/')[0].toLowerCase();
    if (!(host.includes('cdninstagram.com') || host.includes('fbcdn.net') || host.endsWith('.cdn.example.com'))) continue; // the last one: the invented sample pages of the tests
    if (/\.(mp4|mov|webm)$/.test(noQuery)) videos.add(url);
    else if (/\.(jpg|jpeg|png|webp|heic)$/.test(noQuery)) pictures.add(url);
  }
  return { pictureUrls: pictures.size, videoUrls: videos.size };
}

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Value of `"contextJSON":` : a JSON text inside a JSON string (double parse), or null. */
export function readContextJson(html: string): Json | null {
  const key = '"contextJSON":';
  const i = html.indexOf(key);
  if (i < 0 || html[i + key.length] !== '"') return null;
  let j = i + key.length + 1;
  while (j < html.length && html[j] !== '"') {
    if (html[j] === '\\') j++;
    j++;
  }
  try {
    return JSON.parse(JSON.parse(html.slice(i + key.length, j + 1)));
  } catch {
    return null;
  }
}

function largestResource(node: Json): string | undefined {
  const list: Json[] = Array.isArray(node?.display_resources) ? node.display_resources : [];
  let best: Json | undefined;
  for (const r of list) {
    if (typeof r?.src === 'string' && (!best || (r.config_width ?? 0) >= (best.config_width ?? 0))) best = r;
  }
  return best?.src ?? (typeof node?.display_url === 'string' ? node.display_url : undefined);
}

/** Method 1 parser: the /embed/captioned/ page. */
export function extractCaptioned(body: string): Extracted {
  const ctx = readContextJson(body);
  const media: Json = ctx?.gql_data?.shortcode_media;
  if (media) {
    const nodes: Json[] = media.edge_sidecar_to_children?.edges?.map((e: Json) => e.node) ?? [media];
    const pictures: string[] = [];
    const videos: string[] = [];
    const slides: Slide[] = [];
    for (const node of nodes) {
      const pic = largestResource(node);
      if (pic) pictures.push(pic);
      const video = typeof node.video_url === 'string' ? node.video_url : undefined;
      if (video) videos.push(video);
      slides.push({ picture: pic, video, duration: typeof node.video_duration === 'number' ? node.video_duration : undefined });
    }
    return {
      pictures,
      videos,
      slides,
      kind: media.__typename,
      author: media.owner?.username,
      caption: media.edge_media_to_caption?.edges?.[0]?.node?.text,
      note: media.__typename === 'GraphVideo' && videos.length === 0 ? 'video URL not given (cover only)' : undefined,
    };
  }
  // contextJSON is null: single picture, full size in the EmbeddedMediaImage tag.
  const tag = body.match(/<img[^>]*EmbeddedMediaImage[^>]*>/)?.[0];
  const src = tag?.match(/\ssrc="([^"]+)"/)?.[1];
  const alt = tag?.match(/\salt="([^"]*)"/)?.[1];
  if (src) {
    return {
      pictures: [decodeEntities(src)],
      videos: [],
      slides: [{ picture: decodeEntities(src) }],
      kind: 'SinglePicture',
      author: alt ? decodeEntities(alt).match(/@([A-Za-z0-9_.]+)/)?.[1] : undefined,
    };
  }
  return { pictures: [], videos: [], note: 'no media found' };
}

function findKey(value: Json, key: string, depth = 0): Json | undefined {
  if (!value || typeof value !== 'object' || depth > 40) return undefined;
  if (key in value) return value[key];
  for (const k of Object.keys(value)) {
    const found = findKey(value[k], key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function largestByWidth(list: Json): string | undefined {
  let best: Json | undefined;
  for (const c of Array.isArray(list) ? list : []) {
    const url = c?.url ?? c?.src;
    if (typeof url === 'string' && (!best || (c.width ?? 0) >= (best.width ?? 0))) best = c;
  }
  return best ? (best.url ?? best.src) : undefined;
}

/** Method 2 parser: the post page (og:image + data-sjs JSON blocks with xig_polaris_media). */
export function extractPostPage(body: string): Extracted {
  const og = body.match(/<meta[^>]*property="og:image"[^>]*content="([^"]+)"/)?.[1]
    ?? body.match(/<meta[^>]*content="([^"]+)"[^>]*property="og:image"/)?.[1];
  const scripts = body.matchAll(/<script[^>]*type="application\/json"[^>]*data-sjs[^>]*>([\s\S]*?)<\/script>/g);
  for (const s of scripts) {
    if (!s[1].includes('xig_polaris_media')) continue;
    let data: Json;
    try {
      data = JSON.parse(s[1]);
    } catch {
      continue;
    }
    const polaris = findKey(data, 'xig_polaris_media');
    const open = polaris?.if_not_gated_logged_out;
    if (open && typeof open === 'object') {
      const items: Json[] = Array.isArray(open.carousel_media) ? open.carousel_media : [open];
      const pictures: string[] = [];
      const videos: string[] = [];
      const slides: Slide[] = [];
      for (const item of items) {
        const pic = largestByWidth(item?.image_versions2?.candidates);
        if (pic) pictures.push(pic);
        const vid = largestByWidth(item?.video_versions);
        if (vid) videos.push(vid);
        slides.push({ picture: pic, video: vid });
      }
      return { pictures, videos, slides, kind: items.length > 1 ? 'Carousel' : 'Single' };
    }
  }
  if (og) return { pictures: [decodeEntities(og)], videos: [], slides: [{ picture: decodeEntities(og) }], note: 'gated: cover only (og:image)' };
  return { pictures: [], videos: [], note: 'no media found' };
}

function postRequest(sharedUrl: string, suffix: string) {
  const parsed = parseInstagramPath(sharedUrl);
  if (!parsed) return null;
  return { url: `https://www.instagram.com/p/${parsed.code}/${suffix}`, headers: { ...BASE_HEADERS } };
}

export const FETCH_METHODS: FetchMethod[] = [
  {
    id: 'embed-captioned',
    title: '/p/<code>/embed/captioned/ (carousel, single picture, most reels)',
    buildRequest: (sharedUrl) => postRequest(sharedUrl, 'embed/captioned/'),
    extract: (body) => extractCaptioned(body),
  },
  {
    id: 'post-page-iphone-ua',
    title: 'Post page with iPhone Safari user agent (reel: cover only)',
    buildRequest: (sharedUrl) => postRequest(sharedUrl, ''),
    extract: (body) => extractPostPage(body),
  },
  {
    id: 'media-size-l',
    title: '/p/<code>/media/?size=l (cover only)',
    buildRequest: (sharedUrl) => postRequest(sharedUrl, 'media/?size=l'),
    extract: (_body, info) =>
      info.contentType.startsWith('image/')
        ? { pictures: ['(cover picture given)'], videos: [], note: 'cover only' }
        : { pictures: [], videos: [], note: 'no picture (content type ' + info.contentType + ')' },
  },
];

export async function runMethod(
  method: FetchMethod,
  sharedUrl: string,
  fetchFn: FetchFn,
  now: () => number = Date.now,
): Promise<MethodResult> {
  const started = now();
  const base = {
    methodId: method.id,
    title: method.title,
    requestUrl: null as string | null,
    status: null as number | null,
    bytes: 0,
    pictureUrls: 0,
    videoUrls: 0,
  };
  const request = method.buildRequest(sharedUrl);
  if (!request) return { ...base, error: 'link does not fit this method', ms: now() - started };
  try {
    const response = await fetchFn(request.url, { headers: request.headers });
    const contentType = (response.headers?.get('content-type') ?? '').toLowerCase();
    const isBinary = contentType.startsWith('image/') || contentType.startsWith('video/');
    const body = isBinary ? '' : await response.text();
    const bytes = isBinary ? Number(response.headers?.get('content-length') ?? 0) : body.length;
    if (method.extract) {
      const ex = method.extract(body, { contentType });
      return {
        ...base,
        requestUrl: request.url,
        status: response.status,
        bytes,
        pictureUrls: ex.pictures.length,
        videoUrls: ex.videos.length,
        kind: ex.kind,
        author: ex.author,
        note: ex.note,
        ms: now() - started,
      };
    }
    return { ...base, requestUrl: request.url, status: response.status, bytes, ...countMedia(body), ms: now() - started };
  } catch (e) {
    return { ...base, requestUrl: request.url, error: String(e), ms: now() - started };
  }
}

/** One method after the other; the study asks for 3 s between page requests (pass a pause in the app). */
export async function runAllMethods(
  sharedUrl: string,
  fetchFn: FetchFn,
  methods: FetchMethod[] = FETCH_METHODS,
  pause: () => Promise<void> = async () => {},
): Promise<MethodResult[]> {
  const results: MethodResult[] = [];
  for (const method of methods) {
    if (results.length > 0) await pause();
    results.push(await runMethod(method, sharedUrl, fetchFn));
  }
  return results;
}
