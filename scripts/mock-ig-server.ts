// A mock "Instagram" page server with SYNTHETIC pages, for the tests of the signed-in reader (round 10, B82).
// Nothing here is a real page, account or cookie: names are invented, the session is a fake cookie, the sign-in page
// accepts any text. Shapes follow the desktop extension notes (JSON block "xdt_api__v1__media__shortcode__web_info",
// route /api/v1/media/<id>/info/).
//   node --import tsx scripts/mock-ig-server.ts 47998      (a port that you choose; never 47831-47840, 47850, 47990)
// In a Jest test: const m = await startMockIg({ sessionMarker: 'X' }); ... await m.close();
//
// Sign-in: GET /accounts/login/ shows a form; POST /accounts/login/ sets the fake cookies and redirects to /.
// Posts (a signed-in cookie is needed; without it: redirect to the sign-in page):
//   GATEDV1  reel with a video in the page data          CARGATE1  carousel: picture, video, picture (page data)
//   APIONLY1 no data in the page, the info route answers  SHAPE001  no data anywhere (page shape not known)
//   NOVID001 a video without a file address               CHALL001  redirect to /challenge/ (a security check)
//   RATE0001 HTTP 429                                     PICONE01  one picture
//   PUBCUT1 a public single video whose first download the server cuts in the middle; PUBCUT2 cuts every download
//   PUBGR6A/B/C, PUBGR9A/B/C, PUBGR6L  carousels of 6 and 9 slides, pictures and videos mixed (B: some thumbnails after 5 s, C: some refused 3 times)
//   PUBV1  a public post: the page holds the data without a sign-in    PUBM1  a public post: only meta tags (og:video)
//   GATED1 to GATED6  carousel of 3 (picture, video, picture); the public route (/<kind>/<code>/embed/captioned/) gives no video file
//   POST /__end-session  the session of the phone no longer matches (session ended case)
import { createServer, type IncomingMessage, type Server } from 'node:http';

import { shortcodeToMediaId } from '../src/core/igParse';

export interface MockIgOptions {
  port?: number;
  /** The value of the fake HttpOnly session cookie (the tests look for it in every output). */
  sessionMarker?: string;
  /** The value of the fake csrf cookie (readable by the page script). */
  csrfMarker?: string;
  captionMarker?: string;
}

export interface MockIg {
  origin: string;
  port: number;
  stats: { loads: Record<string, number>; infoRequests: { id: string; hadAppId: boolean; csrfMatched: boolean }[]; posts: number; publicPosts: number; embedRequests: number; embedWithSession: number; byCode: Record<string, { signed: number; nocookie: number }>; media: Record<string, number>; mediaLog: { path: string; range: string | null; sentBytes: number; cut: boolean; method?: string }[] };
  close(): Promise<void>;
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(16), Buffer.alloc(40_000, 9)]);

const CUTBODY = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(16), Buffer.alloc(3_000_000, 6)]);

export async function startMockIg(opts: MockIgOptions = {}): Promise<MockIg> {
  let session = opts.sessionMarker ?? 'mock-session-value';
  const csrf = opts.csrfMarker ?? 'mock-csrf-value';
  const caption = opts.captionMarker ?? 'A made-up caption for the mock post';
  const stats: MockIg['stats'] = { loads: {}, infoRequests: [], posts: 0, publicPosts: 0, embedRequests: 0, embedWithSession: 0, byCode: {}, media: {}, mediaLog: [] };
  let origin = '';
  const media = (n: string) => `${origin}/media/${n}.jpg`;
  const clip = (n: string) => `${origin}/media/${n}.mp4`;

  const picItem = (n: string, w = 1080, h = 1350) => ({ media_type: 1, image_versions2: { candidates: [{ url: media(n + '-small'), width: 320, height: 400 }, { url: media(n), width: w, height: h }] } });
  const vidItem = (n: string, withFile = true) => ({
    media_type: 2,
    video_duration: 7.5,
    image_versions2: { candidates: [{ url: media(n + '-cover'), width: 720, height: 1280 }] },
    ...(withFile ? { video_versions: [{ url: clip(n + '-low'), width: 360, height: 640 }, { url: clip(n), width: 720, height: 1280 }] } : {}),
  });
  const post = (code: string): Record<string, unknown> | null => {
    const base = { code, user: { username: 'example_studio' }, caption: { text: caption } };
    const g = /^PUBGR(\d)([ABCLMD])$/.exec(code);
    if (g) {
      // round 13: carousels of 6 and 9 slides, pictures and videos mixed (every third slide is a video). A = normal thumbnails,
      // B = the thumbnails of some slides come after 5 s, C = the thumbnails of some slides are refused (3 times, then given), L = as A
      const n = Number(g[1]);
      const v = g[2];
      const slow = new Set(v === 'B' ? (n === 6 ? [1, 2, 5] : [1, 2, 4, 7]) : []);
      const deny = new Set(v === 'C' ? (n === 6 ? [1, 2, 4] : [1, 2, 3, 6]) : []);
      const list = Array.from({ length: n }, (_, k) => {
        const i = k + 1;
        const name = `${slow.has(i) ? 'slow-' : deny.has(i) ? 'deny-' : ''}g${n}${v.toLowerCase()}-${i}`;
        return i % 3 === 0 ? vidItem(name) : picItem(name);
      });
      return { ...base, media_type: 8, carousel_media: list };
    }
    if (/^GATED[T0-9]/.test(code)) return { ...base, media_type: 8, carousel_media: [picItem(code.toLowerCase() + 'a'), vidItem(code.toLowerCase() + 'b'), picItem(code.toLowerCase() + 'c')] };
    switch (code) {
      case 'GATEDV1':
        return { ...base, ...vidItem('gv1'), product_type: 'clips' };
      case 'CARGATE1':
        return { ...base, media_type: 8, carousel_media: [picItem('car1'), vidItem('car2'), picItem('car3')] };
      case 'APIONLY1':
        return { ...base, ...picItem('api1') };
      case 'GATED1':
      case 'GATED2':
      case 'GATED3':
      case 'GATED4':
      case 'GATED5':
      case 'GATED6':
        return { ...base, media_type: 8, carousel_media: [picItem(code.toLowerCase() + 'a'), vidItem(code.toLowerCase() + 'b'), picItem(code.toLowerCase() + 'c')] };
      case 'PUBCUT1':
      case 'PUBCUT2':
        return { ...base, ...vidItem(code.toLowerCase().replace('pub', '')) };
      case 'PUBCAP1':
      case 'PUBCAP2':
        return { ...base, ...vidItem(code.toLowerCase().replace('pub', '')) };
      case 'PUBV1':
        return { ...base, media_type: 8, carousel_media: [picItem('pv1a'), vidItem('pv1b'), picItem('pv1c')] };
      case 'NOVID001':
        return { ...base, ...vidItem('nv1', false) };
      case 'PICONE01':
        return { ...base, ...picItem('one1') };
      default:
        return null;
    }
  };
  const info: Record<string, string> = {};
  for (const c of ['GATED1', 'GATED2', 'GATED3', 'GATED4', 'GATED5', 'GATED6', 'GATEDV1', 'CARGATE1', 'APIONLY1', 'NOVID001', 'PICONE01', 'SHAPE001']) {
    const id = shortcodeToMediaId(c);
    if (id) info[id] = c;
  }

  const cookies = (req: IncomingMessage) => Object.fromEntries((req.headers.cookie ?? '').split(/;\s*/).filter(Boolean).map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]));
  const signedIn = (req: IncomingMessage) => cookies(req).mocksession === session;

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    stats.loads[path] = (stats.loads[path] ?? 0) + 1;
    const html = (body: string, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body>${body}</body></html>`);
    };
    const redirect = (to: string) => {
      res.writeHead(302, { Location: to });
      res.end();
    };
    if (path === '/__stats') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(stats));
    }
    if (path === '/accounts/login/') {
      if (req.method === 'POST') (stats as any).loginPosts = ((stats as any).loginPosts ?? 0) + 1;
      else (stats as any).loginGets = ((stats as any).loginGets ?? 0) + 1;
      if (req.method === 'POST') {
        req.resume();
        res.writeHead(302, { Location: '/', 'Set-Cookie': [`mocksession=${session}; HttpOnly; Path=/; Max-Age=86400`, `csrftoken=${csrf}; Path=/; Max-Age=86400`] });
        return res.end();
      }
      if (signedIn(req)) return redirect('/');
      return html('<h1>Mock sign-in</h1><form method="post" action="/accounts/login/"><input name="username"><input name="password" type="password"><button>Log in</button></form>');
    }
    if (path === '/') return html('<h1>Mock home</h1>');
    if (path === '/challenge/') return html('<h1>Mock security check</h1>');
    if (path === '/__end-session' && req.method === 'POST') {
      req.resume();
      session = session + '-ended'; // the cookie in the phone no longer matches: the "session ended" case
      res.writeHead(200);
      return res.end('ok');
    }
    if (path === '/media/cap1.mp4' || path === '/media/cap2.mp4') {
      // round 14: a video variant that is larger than the (test) limit of the inbox. cap1 answers a HEAD request with its size; cap2 does not (405)
      stats.mediaLog.push({ path, range: null, sentBytes: req.method === 'HEAD' ? 0 : CUTBODY.length, cut: false, method: req.method ?? '' });
      if (req.method === 'HEAD') {
        if (path === '/media/cap2.mp4') {
          res.writeHead(405);
          return res.end();
        }
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(CUTBODY.length) });
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(CUTBODY.length) });
      return res.end(CUTBODY);
    }
    if (path === '/media/cap1-low.mp4' || path === '/media/cap2-low.mp4') stats.mediaLog.push({ path, range: null, sentBytes: MP4.length, cut: false, method: req.method ?? '' });
    if (path === '/media/cut1.mp4' || path === '/media/cut2.mp4') {
      // round 12: a download whose connection the server ends in the middle (cut1: the first request only; cut2: every request)
      const n = (stats.media[path] = (stats.media[path] ?? 0) + 1);
      const range = typeof req.headers.range === 'string' ? req.headers.range : null;
      const doCut = path === '/media/cut2.mp4' || n === 1;
      const half = CUTBODY.length / 2;
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(CUTBODY.length) });
      stats.mediaLog.push({ path, range, sentBytes: doCut ? half : CUTBODY.length, cut: doCut });
      if (doCut) {
        res.write(CUTBODY.subarray(0, half));
        setTimeout(() => req.socket.destroy(), 300);
        return;
      }
      return res.end(CUTBODY);
    }
    if (path === '/media/cut2-low.mp4') stats.mediaLog.push({ path, range: null, sentBytes: MP4.length, cut: false });
    const sd = /^\/media\/(slow|deny)-.*-(small|cover)\.jpg$/.exec(path);
    if (sd) {
      // round 13: a thumbnail that comes late (the first request after 5 s) or that is refused (the first 3 requests)
      const n = (stats.media[path] = (stats.media[path] ?? 0) + 1);
      if (sd[1] === 'deny' && n <= 3) {
        res.writeHead(403);
        return res.end();
      }
      if (sd[1] === 'slow' && n === 1) {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(PNG);
        }, 5000);
        return;
      }
    }
    if (path.startsWith('/media/')) {
      res.writeHead(200, { 'Content-Type': path.endsWith('.mp4') ? 'video/mp4' : 'image/png' });
      return res.end(path.endsWith('.mp4') ? MP4 : PNG);
    }
    // the public route of the phone app (no sign-in): a gated post gives a video without a file address
    const e = /^\/(p|reel|tv)\/([A-Za-z0-9_-]+)\/embed\/captioned\/$/.exec(path);
    if (e) {
      stats.embedRequests++;
      if (signedIn(req)) stats.embedWithSession++;
      const media = { __typename: 'GraphVideo', shortcode: e[2], display_url: `${origin}/media/cover.png`, owner: { username: 'example_reels' } };
      return html(`<script>${JSON.stringify({ contextJSON: JSON.stringify({ gql_data: { shortcode_media: media } }) })}</script>`);
    }
    const m = /^\/(p|reel|tv)\/([A-Za-z0-9_-]+)\/$/.exec(path);
    if (m) {
      const isPublic = /^PUB/.test(m[2]); // public posts: the page answers without a sign-in
      const bc = (stats.byCode[m[2]] ??= { signed: 0, nocookie: 0 });
      if (signedIn(req)) bc.signed++;
      else bc.nocookie++;
      if (!isPublic && !signedIn(req)) return redirect('/accounts/login/?next=' + encodeURIComponent(path));
      if (isPublic) stats.publicPosts++;
      else stats.posts++;
      const code = m[2];
      if (code === 'CHALL001') return redirect('/challenge/');
      if (code === 'RATE0001') return html('<h1>wait</h1>', 429);
      if (code === 'PUBM1') return html(`<h1>Mock public post</h1><meta property="og:video" content="${clip('pm1')}"><meta property="og:image" content="${media('pm1cover')}"><script type="application/json">{"other":{"keys":[1]}}</script>`);
      const p = post(code);
      // APIONLY1 and SHAPE001: a page without the data block.
      const block = p && code !== 'APIONLY1' ? `<script type="application/json">${JSON.stringify({ require: [['x', { __bbox: { result: { data: { xdt_api__v1__media__shortcode__web_info: { items: [p] } } } } }]] })}</script>` : '<script type="application/json">{"other":{"keys":[1,2,3]}}</script>';
      return html(`<h1>Mock post ${code}</h1>${block}`);
    }
    const a = /^\/api\/v1\/media\/(\d+)\/info\/$/.exec(path);
    if (a) {
      const hadAppId = typeof req.headers['x-ig-app-id'] === 'string' && req.headers['x-ig-app-id'] !== '';
      const csrfMatched = req.headers['x-csrftoken'] === csrf;
      stats.infoRequests.push({ id: a[1], hadAppId, csrfMatched });
      if (!signedIn(req) || !hadAppId || !csrfMatched) {
        res.writeHead(403);
        return res.end('{}');
      }
      const p = post(info[a[1]] ?? '');
      if (!p) {
        res.writeHead(404);
        return res.end('{}');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ items: [p] }));
    }
    html('<h1>Mock not found</h1>', 404);
  });

  await new Promise<void>((r) => server.listen(opts.port ?? 0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    port,
    stats,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

if (process.argv[1] && /mock-ig-server\.ts$/.test(process.argv[1])) {
  const port = Number(process.argv[2]);
  if (!port) {
    console.error('Give a port: node --import tsx scripts/mock-ig-server.ts <port>');
    process.exit(2);
  }
  startMockIg({ port }).then((m) => console.log(`mock Instagram pages at ${m.origin}`));
}
