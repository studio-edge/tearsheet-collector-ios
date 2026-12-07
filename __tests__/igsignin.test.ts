// Round 10 (B82): the Instagram sign-in reader. Synthetic pages from scripts/mock-ig-server.ts, a fake web view (helpers/igMock.ts).
// No real site is contacted: every address here is this PC (127.0.0.1, a port that the OS gives) or an invented host.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { buildReport } from '../src/diag/report';
import { pageScript } from '../src/core/igInject';
import { IG_PAGE_SCRIPT } from '../src/core/igInjected.generated';
import { isInstagramHost, leafOf, mediaFromPageBlocks, parsePost, postRefFromUrl, shortcodeToMediaId } from '../src/core/igParse';
import {
  igOrigin,
  IG_ORIGIN,
  isMediaUrl,
  itemErrorFor,
  outcomeText,
  probeSignInState,
  ReaderGate,
  ReaderLoadError,
  readerDecision,
  readerUrl,
  readSignedInPost,
  safeLine,
  validateMessage,
  diagText,
  type PageHost,
  type ReaderCode,
} from '../src/core/igReader';
import { diagLines, EMPTY_SESSION, loadSession, nextPhase, pathKind, saveSession, sessionLabel, type SessionKV } from '../src/core/igSession';
import { startMockIg, type MockIg } from '../scripts/mock-ig-server';
import { httpRequest, MockWebHost } from './helpers/igMock';

const SESSION = 'SESSIONVALUE-7f3a91c2-do-not-leak';
const CSRF = 'CSRFVALUE-5b2e08d4-do-not-leak';
const CAPTION = 'CAPTIONVALUE made-up words';

let mock: MockIg;
beforeAll(async () => {
  mock = await startMockIg({ sessionMarker: SESSION, csrfMarker: CSRF, captionMarker: CAPTION });
});
afterAll(async () => {
  await mock.close();
});

function deps(host: PageHost, log: string[] = []) {
  return { host, origin: mock.origin, now: () => Date.now(), log: (l: string) => log.push(l) };
}
async function signedInHost(): Promise<MockWebHost> {
  const h = new MockWebHost(mock.origin);
  await h.signIn();
  return h;
}
const post = (kind: string, code: string) => `https://www.instagram.com/${kind}/${code}/`;

describe('parser (copied from the extension)', () => {
  it('reads the code, the kind and the media id', () => {
    expect(postRefFromUrl('https://www.instagram.com/reel/GATEDV1/?igsh=abc')).toEqual({ kind: 'reel', code: 'GATEDV1' });
    expect(postRefFromUrl('https://www.instagram.com/someone/p/ABCDE12345/')).toEqual({ kind: 'p', code: 'ABCDE12345' });
    expect(postRefFromUrl('https://www.instagram.com/accounts/login/')).toBeNull();
    expect(shortcodeToMediaId('B')).toBe('1');
    expect(shortcodeToMediaId('B!')).toBeNull();
    expect(isInstagramHost('www.instagram.com')).toBe(true);
    expect(isInstagramHost('instagram.com.evil.test')).toBe(false);
  });
  it('carousel: picture, video, picture in order; widest candidate; a video without a file gives no item', () => {
    const j = {
      items: [
        {
          code: 'ABCDE12345',
          user: { username: 'example_a' },
          caption: { text: 'hello' },
          carousel_media: [
            { media_type: 1, image_versions2: { candidates: [{ url: 'https://a.cdn.example.com/s.jpg', width: 10, height: 10 }, { url: 'https://a.cdn.example.com/l.jpg', width: 100, height: 100 }] } },
            { media_type: 2, video_duration: 3, video_versions: [{ url: 'https://a.cdn.example.com/v.mp4', width: 50, height: 90 }], image_versions2: { candidates: [{ url: 'https://a.cdn.example.com/c.jpg', width: 5, height: 5 }] } },
            { media_type: 2, image_versions2: { candidates: [{ url: 'https://a.cdn.example.com/c2.jpg', width: 5, height: 5 }] } },
          ],
        },
      ],
    };
    const p = parsePost(j, 'ABCDE12345');
    expect(p.ok).toBe(true);
    expect(p.items.map((i) => [i.kind, i.url])).toEqual([
      ['image', 'https://a.cdn.example.com/l.jpg'],
      ['video', 'https://a.cdn.example.com/v.mp4'],
    ]);
    expect(p.videosUnreadable).toBe(1);
    expect(p.author).toBe('example_a');
    expect(p.caption).toBe('hello');
    expect(leafOf(null)).toBeNull();
  });
  it('round 12: a video has lower renditions as fallbacks (largest first, the chosen one not included)', () => {
    const j = { items: [{ code: 'ABCDE12345', media_type: 2, video_versions: [{ url: 'https://a.cdn.example.com/lo.mp4', width: 360, height: 640 }, { url: 'https://a.cdn.example.com/hi.mp4', width: 720, height: 1280 }, { url: 'https://a.cdn.example.com/mid.mp4', width: 540, height: 960 }], image_versions2: { candidates: [{ url: 'https://a.cdn.example.com/c.jpg', width: 5, height: 5 }] } }] };
    const p = parsePost(j, 'ABCDE12345');
    expect(p.items[0].url).toBe('https://a.cdn.example.com/hi.mp4');
    expect((p.items[0] as { alt?: string[] }).alt).toEqual(['https://a.cdn.example.com/mid.mp4', 'https://a.cdn.example.com/lo.mp4']);
    const m = validateMessage({ v: 1, state: 'done', route: 'page-data', slides: [{ kind: 'video', url: 'https://a.cdn.example.com/hi.mp4', width: 1, height: 1, alt: ['https://a.cdn.example.com/mid.mp4', 'https://evil.example.org/x.mp4', 'javascript:1'] }] });
    expect(m!.slides[0].alt).toEqual(['https://a.cdn.example.com/mid.mp4']);
  });
  it('the older graphql shape', () => {
    const p = parsePost({ graphql: { shortcode_media: { shortcode: 'ABCDE12345', owner: { username: 'o' }, __typename: 'GraphImage', display_url: 'https://a.cdn.example.com/d.jpg', edge_media_to_caption: { edges: [{ node: { text: 't' } }] } } } });
    expect(p.items.length).toBe(1);
    expect(p.caption).toBe('t');
  });
  it('page blocks: the block for another code is not used', () => {
    const block = JSON.stringify({ a: { xdt_api__v1__media__shortcode__web_info: { items: [{ code: 'OTHER0001' }] } } });
    expect(mediaFromPageBlocks([block], 'ABCDE12345')).toBeNull();
    expect(mediaFromPageBlocks([block], 'OTHER0001')).not.toBeNull();
  });
});

describe('the page script', () => {
  it('is generated from igParse.js and igRunner.js (up to date)', () => {
    const parse = readFileSync(join(__dirname, '../src/core/igParse.js'), 'utf8').replace(/\r\n/g, '\n').replace(/^export function /gm, 'function ');
    const runner = readFileSync(join(__dirname, '../src/core/igRunner.js'), 'utf8').replace(/\r\n/g, '\n');
    expect(IG_PAGE_SCRIPT).toBe(`(function () {\n${parse}\n${runner}\n})();\ntrue;\n`);
    expect(pageScript('probe').startsWith('window.__IG_MODE="probe";')).toBe(true);
  });
  it('gives the same slides as the module parser (one source)', async () => {
    const host = await signedInHost();
    const r = await readSignedInPost(post('p', 'CARGATE1'), deps(host));
    const page = await httpRequest(`${mock.origin}/p/CARGATE1/`, 'GET', { cookie: `mocksession=${SESSION}` });
    const blocks = [...page.body.matchAll(/<script type="application\/json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const expected = parsePost(mediaFromPageBlocks(blocks, 'CARGATE1'), 'CARGATE1');
    expect(r.resolved!.slides.map((s) => [s.kind, s.url])).toEqual(expected.items.map((i) => [i.kind, i.url]));
    expect(r.resolved!.slides.length).toBe(3);
  });
});

describe('reader outcomes', () => {
  it('a reel in the page data: done, route page-data, no request from the script, ONE page load', async () => {
    const host = await signedInHost();
    const before = mock.stats.posts;
    const r = await readSignedInPost(post('reel', 'GATEDV1'), deps(host));
    expect(r.code).toBe('done');
    expect(r.route).toBe('page-data');
    expect(r.items).toBe(1);
    expect(host.loads.length).toBe(1);
    expect(host.scriptRequests.length).toBe(0);
    expect(mock.stats.posts - before).toBe(1);
    const res = r.resolved!;
    expect(res.ok).toBe(true);
    expect(res.pageUrl).toBe(post('reel', 'GATEDV1'));
    expect(res.author).toBe('example_studio');
    expect(res.caption).toBe(CAPTION);
    expect(res.code).toBe('GATEDV1');
    expect(res.slides[0].kind).toBe('video');
    expect(res.slides[0].url).toBe(`${mock.origin}/media/gv1.mp4`);
    expect(res.slides[0].cover).toBe(`${mock.origin}/media/gv1-cover.jpg`);
    expect(res.slides[0].duration).toBe(7.5);
    expect(res.methodId).toBe('signed-in:page-data');
    expect(res.tried).toEqual([{ methodId: 'signed-in:page-data', status: null, slides: 1 }]);
  });
  it('a carousel keeps the order and the kinds', async () => {
    const host = await signedInHost();
    const r = await readSignedInPost(post('p', 'CARGATE1'), deps(host));
    expect(r.resolved!.slides.map((s) => s.kind)).toEqual(['image', 'video', 'image']);
  });
  it('no data in the page: ONE same-origin request from the page, route media-info, with the page csrf value', async () => {
    const host = await signedInHost();
    const before = mock.stats.infoRequests.length;
    const r = await readSignedInPost(post('p', 'APIONLY1'), deps(host));
    expect(r.code).toBe('done');
    expect(r.route).toBe('media-info');
    expect(host.scriptRequests.length).toBe(1);
    expect(new URL(host.scriptRequests[0].url).origin).toBe(mock.origin);
    expect(mock.stats.infoRequests.length - before).toBe(1);
    expect(mock.stats.infoRequests[before]).toMatchObject({ hadAppId: true, csrfMatched: true });
  });
  it('a page shape that is not known: key names and counts only', async () => {
    const host = await signedInHost();
    const r = await readSignedInPost(post('p', 'SHAPE001'), deps(host));
    expect(r.code).toBe('unknown-shape');
    expect(r.diag).toMatchObject({ jsonBlocks: 1, hasMediaBlock: false, mediaKeys: [], requestStatus: 404 });
    expect(host.scriptRequests.length).toBe(1);
  });
  it('a video without a file address: no-video (the cover is not the result)', async () => {
    const host = await signedInHost();
    const r = await readSignedInPost(post('reel', 'NOVID001'), deps(host));
    expect(r.code).toBe('no-video');
    expect(r.resolved).toBeUndefined();
  });
  it('not signed in or an ended session: the page redirects to the sign-in page = session-ended', async () => {
    const host = new MockWebHost(mock.origin);
    const r = await readSignedInPost(post('p', 'PICONE01'), deps(host));
    expect(r.code).toBe('session-ended');
    expect(host.scriptRequests.length).toBe(0);
  });
  it('a security check page', async () => {
    const host = await signedInHost();
    expect((await readSignedInPost(post('p', 'CHALL001'), deps(host))).code).toBe('challenge');
  });
  it('HTTP 429', async () => {
    const host = await signedInHost();
    expect((await readSignedInPost(post('p', 'RATE0001'), deps(host))).code).toBe('rate-limited');
  });
  it('a time limit and a load error end in a fixed code (the error text is not used)', async () => {
    const log: string[] = [];
    const boom = (e: unknown): PageHost => ({ load: () => Promise.reject(e) });
    expect((await readSignedInPost(post('p', 'PICONE01'), deps(boom(new ReaderLoadError('timeout')), log))).code).toBe('timeout');
    const r = await readSignedInPost(post('p', 'PICONE01'), deps(boom(new Error(`secret ${SESSION}`)), log));
    expect(r.code).toBe('load-error');
    expect(log.join('\n')).not.toContain(SESSION);
  });
  it('an address that is not a post, or not Instagram, is refused before any load', async () => {
    const host = new MockWebHost(mock.origin);
    expect((await readSignedInPost('https://www.instagram.com/accounts/login/', deps(host))).code).toBe('bad-address');
    expect((await readSignedInPost('https://example.com/p/ABCDE12345/', deps(host))).code).toBe('bad-address');
    expect(host.loads.length).toBe(0);
    expect(readerUrl('https://www.instagram.com/reel/GATEDV1/?utm=1#x', IG_ORIGIN)!.url).toBe('https://www.instagram.com/reel/GATEDV1/');
  });
  it('sign-out proof: one load of the sign-in page shows "login" only when the session is gone', async () => {
    const host = await signedInHost();
    expect(await probeSignInState(deps(host))).toBe('other');
    host.clearAll();
    expect(await probeSignInState(deps(host))).toBe('login');
    expect((await readSignedInPost(post('p', 'PICONE01'), deps(host))).code).toBe('session-ended');
  });
});

describe('public page step (no sign-in)', () => {
  it('(a) not signed in: a public post gives its slides from the page data; no request from the script; a session-less load', async () => {
    const host = new MockWebHost(mock.origin);
    const r = await readSignedInPost(post('p', 'PUBV1'), deps(host), 'public-page');
    expect(r.code).toBe('done');
    expect(r.step).toBe('public-page');
    expect(r.route).toBe('page-data');
    expect(r.resolved!.slides.map((s) => s.kind)).toEqual(['image', 'video', 'image']);
    expect(r.resolved!.methodId).toBe('public-page:page-data');
    expect(host.scriptRequests.length).toBe(0);
    expect(host.publicLoads.length).toBe(1);
  });
  it('a public page that holds only meta data: the video address of og:video, with the og:image as its cover', async () => {
    const host = new MockWebHost(mock.origin);
    const r = await readSignedInPost(post('reel', 'PUBM1'), deps(host), 'public-page');
    expect(r.code).toBe('done');
    expect(r.route).toBe('page-meta');
    expect(r.resolved!.slides).toEqual([{ url: `${mock.origin}/media/pm1.mp4`, kind: 'video', cover: `${mock.origin}/media/pm1cover.jpg`, duration: undefined }]);
  });
  it('(b) a sign-in wall: no media, public-no-media with the offer text; no request from the script', async () => {
    const host = new MockWebHost(mock.origin);
    const r = await readSignedInPost(post('p', 'GATED1'), deps(host), 'public-page');
    expect(r.code).toBe('public-no-media');
    expect(r.step).toBe('public-page');
    expect(outcomeText(r.code)).toBe('The app found no video on the public page. Sign in to Instagram in Settings, or try again.');
    expect(host.scriptRequests.length).toBe(0);
  });
  it('the public step holds no session: a signed-in phone still meets the wall in the public step, and the signed-in step gets the slides', async () => {
    const host = await signedInHost();
    const pub = await readSignedInPost(post('p', 'GATED1'), deps(host), 'public-page');
    expect(pub.code).toBe('public-no-media');
    const signed = await readSignedInPost(post('p', 'GATED1'), deps(host), 'signed-in');
    expect(signed.code).toBe('done');
    expect(signed.step).toBe('signed-in');
  });
  it('round 12: the shape of the page is kept (counts and words only): wall yes, path kind, video tags, key counts', async () => {
    const host = new MockWebHost(mock.origin);
    const r = await readSignedInPost(post('p', 'GATED1'), deps(host), 'public-page');
    expect(r.diag).toMatchObject({ wall: true, pathKind: 'accounts', videoTags: 0, jsonBlocks: 0, hasMediaBlock: false });
    expect(diagText(r.diag)).toMatch(/^blocks=0 mediaBlock=no keys=none videoTags=0 wall=yes path=accounts request=none ms=\d+$/);
    // a hostile path kind is dropped to "other"
    const m = validateMessage({ v: 1, state: 'nodata', diag: { jsonBlocks: 1, hasMediaBlock: false, mediaKeys: ['a_b'], requestStatus: null, ms: 5, videoTags: 2, wall: false, pathKind: 'x y/<z>' } });
    expect(m!.diag!.pathKind).toBe('other');
    expect(diagText(m!.diag)).toContain('keys=a_b videoTags=2 wall=no');
    expect(diagText(undefined)).toBe('no page data');
  });
  it('the public step never makes the extra request, also when the page has no data (page shape not known: key names and counts)', async () => {
    const host = new MockWebHost(mock.origin);
    const r = await readSignedInPost(post('p', 'SHAPE001'), deps(host), 'public-page');
    expect(r.code).toBe('public-no-media');
    expect(host.scriptRequests.length).toBe(0);
  });
});

describe('message check', () => {
  const ok = { v: 1, state: 'done', route: 'page-data', slides: [{ kind: 'image', url: 'https://x.cdn.example.com/a.jpg', width: 1, height: 1 }] };
  it('keeps the contract fields and drops all others', () => {
    const m = validateMessage(JSON.stringify({ ...ok, cookie: SESSION, headers: { a: SESSION }, html: SESSION, slides: [{ ...ok.slides[0], token: SESSION }] }));
    expect(m).not.toBeNull();
    expect(JSON.stringify(m)).not.toContain(SESSION);
  });
  it('refuses a bad address, a foreign host, a plain http address, a bad state, a bad version, text that is not JSON', () => {
    const withUrl = (url: string) => ({ ...ok, slides: [{ kind: 'image', url, width: 1, height: 1 }] });
    expect(validateMessage(withUrl('javascript:alert(1)'))).toBeNull();
    expect(validateMessage(withUrl('https://evil.example.org/a.jpg'))).toBeNull();
    expect(validateMessage(withUrl('http://x.cdn.example.com/a.jpg'))).toBeNull();
    expect(validateMessage(withUrl('https://scontent.' + 'cdn' + 'instagram.com.evil.test/a.jpg'))).toBeNull();
    expect(validateMessage(withUrl('https://scontent-xyz1-1.' + 'cdn' + 'instagram.com/a.jpg'))).not.toBeNull();
    expect(validateMessage({ ...ok, state: 'weird' })).toBeNull();
    expect(validateMessage({ ...ok, v: 2 })).toBeNull();
    expect(validateMessage('not json')).toBeNull();
    expect(validateMessage(null)).toBeNull();
  });
  it('limits: 60 slides at most, caption 5000 characters, author name shape', () => {
    const many = { ...ok, caption: 'x'.repeat(9000), author: 'bad name!', slides: Array.from({ length: 80 }, () => ok.slides[0]) };
    const m = validateMessage(many)!;
    expect(m.slides.length).toBe(60);
    expect(m.caption!.length).toBe(5000);
    expect(m.author).toBeUndefined();
  });
  it('the test origin counts only when it is given', () => {
    const u = `${mock.origin}/media/a.jpg`;
    expect(isMediaUrl(u, null)).toBe(false);
    expect(isMediaUrl(u, mock.origin)).toBe(true);
  });
});

describe('origin override (tests only)', () => {
  it('a release build ignores it; a development build accepts only this PC', () => {
    expect(igOrigin('http://127.0.0.1:47998', false)).toBe(IG_ORIGIN);
    expect(igOrigin('http://127.0.0.1:47998/', true)).toBe('http://127.0.0.1:47998');
    expect(igOrigin('http://localhost:5000', true)).toBe('http://localhost:5000');
    expect(igOrigin('https://example.com', true)).toBe(IG_ORIGIN);
    expect(igOrigin('http://192.168.1.5:5000', true)).toBe(IG_ORIGIN);
    expect(igOrigin('', true)).toBe(IG_ORIGIN);
  });
});

describe('use rule', () => {
  const gatedReel = { ok: false, videoWithheld: true, slides: [], note: undefined as string | undefined };
  const base = { isInstagram: true, resolved: gatedReel, appState: 'active', alreadyRead: false };
  it('uses the reader only for a gated Instagram post, signed in, app in front, once', () => {
    expect(readerDecision(base)).toEqual({ use: true });
    expect(readerDecision({ ...base, isInstagram: false })).toEqual({ use: false, why: 'not-instagram' });
    expect(readerDecision({ ...base, resolved: { ok: true, slides: [{ url: 'u', kind: 'image' }] } })).toEqual({ use: false, why: 'public-ok' });
    expect(readerDecision({ ...base, resolved: { ok: false, slides: [], note: 'rate limited (429)' } })).toEqual({ use: false, why: 'not-gated' });
    expect(readerDecision({ ...base, resolved: { ok: false, slides: [], note: 'login page' } })).toEqual({ use: true });
    // the public page step needs no sign-in: the decision does not look at it
    expect(readerDecision({ ...base, appState: 'background' })).toEqual({ use: false, why: 'background' });
    expect(readerDecision({ ...base, appState: 'inactive' })).toEqual({ use: true });
    expect(readerDecision({ ...base, alreadyRead: true })).toEqual({ use: false, why: 'already-read' });
  });
  it('the gate: one load for one share, 3 seconds between loads, stop after a check, an ended session or a 429', () => {
    let t = 1000;
    const g = new ReaderGate(() => t);
    expect(g.tryStart('a')).toBeNull();
    g.end('done');
    expect(g.tryStart('a')).toEqual({ why: 'already-read' });
    t += 1000;
    expect(g.tryStart('b')).toEqual({ why: 'wait', waitMs: 2000 });
    t += 2500;
    expect(g.tryStart('b')).toBeNull();
    g.end('challenge');
    expect(g.tryStart('c')).toEqual({ why: 'halted' });
    g.resume();
    t += 5000;
    expect(g.tryStart('c')).toBeNull();
  });
  it('the 3 s gap is between different shares only: the two steps of one share follow at once', () => {
    let t = 1000;
    const g = new ReaderGate(() => t);
    expect(g.tryStart('s1:public')).toBeNull();
    g.end('done');
    t += 50;
    expect(g.tryStart('s1:signed')).toBeNull();
    g.end('done');
    t += 50;
    expect(g.tryStart('s2:public')).toEqual({ why: 'wait', waitMs: 2950 });
  });
  it('the item texts: fixed, with the sign-in offer where it helps; retry only for time-outs, load errors and 429', () => {
    expect(outcomeText('not-signed-in')).toContain('Sign in to Instagram');
    expect(outcomeText('session-ended')).toContain('sign in again');
    const codes: ReaderCode[] = ['done', 'not-signed-in', 'session-ended', 'challenge', 'unknown-shape', 'no-video', 'timeout', 'load-error', 'rate-limited', 'bad-address', 'not-allowed'];
    expect(codes.filter((c) => itemErrorFor(c).retryable)).toEqual(['timeout', 'load-error', 'rate-limited']);
  });
});

describe('session state', () => {
  class MemKV implements SessionKV {
    m = new Map<string, string>();
    async get(k: string) {
      return this.m.get(k) ?? null;
    }
    async set(k: string, v: string) {
      this.m.set(k, v);
    }
  }
  it('keeps a flag, a date and word-and-number results; labels', async () => {
    const kv = new MemKV();
    expect(await loadSession(kv)).toEqual(EMPTY_SESSION);
    expect(sessionLabel(EMPTY_SESSION)).toBe('Not signed in');
    const s = { signedIn: true, since: Date.UTC(2026, 11, 3), last: { at: 5, code: 'done', step: 'signed-in', route: 'page-data', items: 3, ms: 1800 } };
    await saveSession(kv, { ...s, cookie: SESSION } as typeof s);
    expect([...kv.m.values()].join('')).not.toContain(SESSION);
    expect(await loadSession(kv)).toEqual(s);
    expect(sessionLabel(s)).toBe('Signed in since 3 Dec 2026');
  });
  it('a broken file gives "not signed in"', async () => {
    const kv = new MemKV();
    await kv.set('ig.session.v1', '{not json');
    expect(await loadSession(kv)).toEqual(EMPTY_SESSION);
  });
  it('the sign-in view learns only from the address', () => {
    expect(pathKind('/accounts/login/')).toBe('login');
    expect(pathKind('/accounts/login/two_factor/')).toBe('security');
    expect(pathKind('/challenge/123/')).toBe('security');
    expect(pathKind('/accounts/onetap/')).toBe('other');
    expect(pathKind('/')).toBe('other');
    const host = 'www.instagram.com';
    let p = nextPhase('start', 'https://www.instagram.com/accounts/login/', host);
    expect(p).toBe('on-login');
    p = nextPhase(p, 'https://www.instagram.com/accounts/login/two_factor/', host);
    expect(p).toBe('security');
    p = nextPhase(p, 'https://www.instagram.com/accounts/onetap/?next=%2F', host);
    expect(p).toBe('signed-in');
    expect(nextPhase('on-login', 'https://help.example.com/', host)).toBe('on-login');
    expect(nextPhase('on-login', 'https://www.instagram.com/accounts/password/reset/', host)).toBe('on-login');
  });
});

describe('leak rule: a marker value in the session shows nowhere', () => {
  it('not in a log line, the result, the saved state, the diagnostics lines, the Share report, the texts or the script message', async () => {
    const host = await signedInHost();
    expect([...host.jar.values()].some((c) => c.value === SESSION && c.httpOnly)).toBe(true);
    const log: string[] = [];
    const results = [];
    for (const [k, c] of [['reel', 'GATEDV1'], ['p', 'APIONLY1'], ['p', 'SHAPE001'], ['p', 'CHALL001'], ['p', 'RATE0001'], ['reel', 'NOVID001']] as const) {
      results.push(await readSignedInPost(post(k, c), deps(host, log)));
    }
    host.clearAll();
    results.push(await readSignedInPost(post('p', 'PICONE01'), deps(host, log)));
    await probeSignInState(deps(host, log));

    // the request of the page really carried the page's csrf value (so the check below is meaningful), and only to the same origin
    expect(host.scriptRequests.some((r) => r.headers['X-CSRFToken'] === CSRF)).toBe(true);
    expect(host.scriptRequests.every((r) => new URL(r.url).origin === mock.origin)).toBe(true);

    const kv: Record<string, string> = {};
    const last = results[1];
    await saveSession({ get: async () => null, set: async (k, v) => void (kv[k] = v) }, { signedIn: true, since: 1, last: { at: 1, code: last.code, route: last.route ?? null, items: last.items, ms: last.ms } });
    const lines = diagLines({ signedIn: true, since: 1, last: { at: 1, code: last.code, route: last.route ?? null, items: last.items, ms: last.ms } }, 7);
    const noResolved = results.map((r) => ({ ...r, resolved: undefined }));
    const report = buildReport({ build: 't', generatedAt: 'now', facts: {}, records: [], recordErrors: [], labByUrl: {}, groupProof: null, profile: null, extra: { instagramSignIn: lines, breadcrumbs: log } });
    const texts = (['done', 'not-signed-in', 'session-ended', 'challenge', 'unknown-shape', 'no-video', 'timeout', 'load-error', 'rate-limited', 'bad-address', 'not-allowed'] as ReaderCode[]).map((c) => outcomeText(c) + JSON.stringify(itemErrorFor(c)));
    const everywhere = [log.join('\n'), JSON.stringify(noResolved), JSON.stringify(kv), lines.join('\n'), report, texts.join('\n')].join('\n');
    for (const secret of [SESSION, CSRF, CAPTION]) expect(everywhere).not.toContain(secret);
    // the message of the page script holds the caption (an item field), but never a session or csrf value
    for (const secret of [SESSION, CSRF]) expect(host.messages.join('\n')).not.toContain(secret);
    // the caption is a legitimate item field of a done result, and only there
    expect(results[0].resolved!.caption).toBe(CAPTION);
    expect(host.messages.join('\n')).not.toContain(SESSION);
    expect(log.every((l) => l === safeLine(l))).toBe(true);
    expect(log.length).toBeGreaterThan(8);
  });
  it('safeLine turns any other sign into a question mark', () => {
    expect(safeLine('reader: done items=3')).toBe('reader: done items=3');
    expect(safeLine('cookie=ab<c>"d"{e}')).not.toMatch(/[<>"{}]/);
  });
});

describe('code rules (source scan)', () => {
  const root = join(__dirname, '..');
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      if (['node_modules', '.git', 'ios', 'android', 'dist', '__tests__', 'targets'].includes(e)) continue;
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|js)$/.test(e) && !e.endsWith('.generated.ts')) files.push(p);
    }
  };
  walk(join(root, 'src'));
  walk(join(root, 'modules'));
  const text = (p: string) => readFileSync(p, 'utf8');
  it('only the page script reads document.cookie', () => {
    const hits = files.filter((f) => /document\.cookie/.test(text(f)));
    expect(hits.map((f) => f.replace(root, '').replace(/\\/g, '/'))).toEqual(['/src/core/igRunner.js']);
  });
  it('shared cookies stay off and no web view is inspectable', () => {
    for (const f of files) expect(text(f)).not.toMatch(/sharedCookiesEnabled(=\{true\}|:\s*true)|isInspectable(=\{true\}|:\s*true)/);
    expect(text(join(root, 'src/native/igWeb.tsx'))).toContain('sharedCookiesEnabled={false}');
  });
  it('the sign-in view has no injected script and no message handler', () => {
    const t = text(join(root, 'src/screens/InstagramSettings.tsx'));
    expect(t).not.toMatch(/injectedJavaScript|onMessage|evaluateJavaScript|injectJavaScript/);
  });
  it('the app never fetches Instagram itself in the reader files (no fetch, no XMLHttpRequest)', () => {
    for (const n of ['src/core/igReader.ts', 'src/core/igSession.ts', 'src/native/igWeb.tsx', 'src/screens/InstagramSettings.tsx']) expect(text(join(root, n))).not.toMatch(/\bfetch\(|XMLHttpRequest/);
  });
  it('the committed test-build flag is false (the published build ignores the test host)', () => {
    const t = text(join(root, 'src/native/igTestBuild.ts'));
    expect(t).toContain('IG_TEST_BUILD: boolean = false');
    expect(t).toContain("IG_TEST_MARK: string = ''");
    // every use of the test host goes through testHostAllowed()
    expect(text(join(root, 'src/native/core.ts'))).toContain('testHostAllowed() ? this.settings.testHost');
    expect(text(join(root, 'src/native/igWeb.tsx'))).toContain('igOrigin(core.settings.testHost, testHostAllowed())');
  });
  it('no web view loads an about:blank address (react-native-webview treats it as a file and the app crashes: run 47278419001)', () => {
    for (const f of files) expect(text(f)).not.toMatch(/uri:\s*['"]about:blank['"]/);
  });
  it('the offer page is not remounted by events: no key on the offer, a repeated share-link event is ignored', () => {
    const sp = text(join(root, 'src/screens/SharePage.tsx'));
    const offer = sp.slice(sp.indexOf("phase === 'signin' && signCode"), sp.indexOf('// ---- reading and saving ----'));
    expect(offer).not.toMatch(/key=/);
    expect(offer).toContain('<IgOfferButton');
    expect(text(join(root, 'App.tsx'))).toContain('handled.current.has(link.id)');
  });
  it('the native module returns numbers only', () => {
    const t = text(join(root, 'modules/tearsheet-websession/ios/TearsheetWebSessionModule.swift'));
    expect(t).not.toMatch(/\.name|\.value|\.domain/);
  });
});
