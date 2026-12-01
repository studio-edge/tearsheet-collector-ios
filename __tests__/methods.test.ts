import fs from 'node:fs';
import path from 'node:path';

import {
  countMedia,
  extractCaptioned,
  extractPostPage,
  FETCH_METHODS,
  isInstagramUrl,
  parseInstagramPath,
  readContextJson,
  runAllMethods,
  runMethod,
  type FetchFn,
} from '../src/fetchlab/methods';

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

describe('url helpers', () => {
  it('detects instagram links', () => {
    expect(isInstagramUrl('https://www.instagram.com/p/AbC/')).toBe(true);
    expect(isInstagramUrl('https://example.com/p/AbC/')).toBe(false);
  });

  it('parses post, reel and user-prefixed paths', () => {
    expect(parseInstagramPath('https://www.instagram.com/p/AbC_1-x/?igsh=1')).toEqual({ kind: 'p', code: 'AbC_1-x' });
    expect(parseInstagramPath('https://www.instagram.com/reel/Zz9/')).toEqual({ kind: 'reel', code: 'Zz9' });
    expect(parseInstagramPath('https://www.instagram.com/someone/p/Qq1/')).toEqual({ kind: 'p', code: 'Qq1' });
    expect(parseInstagramPath('https://www.instagram.com/someone/')).toBeNull();
  });
});

describe('countMedia', () => {
  it('counts distinct cdn pictures and videos, also in escaped json', () => {
    const body =
      '<img src="https://scontent.cdn.example.com/v/a.jpg?x=1&amp;y=2">' +
      '"video_url":"https:\\/\\/scontent.cdninstagram.com\\/v\\/b.mp4?z=1"' +
      '<img src="https://scontent.cdn.example.com/v/a.jpg?x=1&amp;y=2">' +
      '<img src="https://other.example.com/c.jpg">';
    expect(countMedia(body)).toEqual({ pictureUrls: 1, videoUrls: 1 });
  });
});

describe('extractCaptioned on saved sample pages (trimmed from the fetch study)', () => {
  it('reads a carousel: every slide', () => {
    const ex = extractCaptioned(fixture('embed-carousel.html'));
    expect(ex.kind).toBe('GraphSidecar');
    expect(ex.pictures).toHaveLength(4);
    expect(ex.pictures.every((u) => u.startsWith('https://'))).toBe(true);
  });

  it('reads a reel: cover plus video url', () => {
    const ex = extractCaptioned(fixture('embed-video.html'));
    expect(ex.kind).toBe('GraphVideo');
    expect(ex.videos).toHaveLength(1);
    expect(ex.pictures).toHaveLength(1);
  });

  it('reads a single picture from the EmbeddedMediaImage tag and decodes entities', () => {
    const ex = extractCaptioned(fixture('embed-single.html'));
    expect(ex.kind).toBe('SinglePicture');
    expect(ex.pictures).toHaveLength(1);
    expect(ex.pictures[0]).not.toContain('&amp;');
    expect(ex.author).toBe('example_creator');
  });

  it('says so when nothing is found', () => {
    expect(extractCaptioned('<html></html>').note).toBe('no media found');
    expect(readContextJson('"contextJSON":null')).toBeNull();
  });
});

describe('extractPostPage', () => {
  const block = (obj: unknown) => `<script type="application/json" data-sjs>${JSON.stringify(obj)}</script>`;

  it('reads a carousel when the post is not gated', () => {
    const html = block({
      require: [{ xig_polaris_media: { if_not_gated_logged_out: { carousel_media: [
        { image_versions2: { candidates: [{ url: 'https://a/small.jpg', width: 150 }, { url: 'https://a/big.jpg', width: 1080 }] } },
        { image_versions2: { candidates: [{ url: 'https://a/b.jpg', width: 640 }] }, video_versions: [{ url: 'https://a/v.mp4', width: 720 }] },
      ] } } }],
    });
    const ex = extractPostPage(html);
    expect(ex.pictures).toEqual(['https://a/big.jpg', 'https://a/b.jpg']);
    expect(ex.videos).toEqual(['https://a/v.mp4']);
  });

  it('falls back to og:image for a gated post', () => {
    const html = '<meta property="og:image" content="https://a/cover.jpg?x=1&amp;y=2">' + block({ xig_polaris_media: null });
    const ex = extractPostPage(html);
    expect(ex.pictures).toEqual(['https://a/cover.jpg?x=1&y=2']);
    expect(ex.note).toContain('gated');
  });
});

describe('methods', () => {
  it('has the three methods in the order of the study', () => {
    expect(FETCH_METHODS.map((m) => m.id)).toEqual(['embed-captioned', 'post-page-iphone-ua', 'media-size-l']);
  });

  it('builds requests with the iPhone user agent, always on the /p/ path', () => {
    const req = FETCH_METHODS[0].buildRequest('https://www.instagram.com/reels/Zz9/?igsh=1');
    expect(req!.url).toBe('https://www.instagram.com/p/Zz9/embed/captioned/');
    expect(req!.headers['User-Agent']).toContain('iPhone');
    expect(req!.headers['Accept-Language']).toBe('en-US,en;q=0.9');
    expect(FETCH_METHODS[2].buildRequest('https://www.instagram.com/p/Zz9/')!.url).toBe('https://www.instagram.com/p/Zz9/media/?size=l');
  });

  it('runs a method with a fake fetch', async () => {
    const fake: FetchFn = async () => ({ status: 200, text: async () => fixture('embed-carousel.html') });
    let t = 0;
    const r = await runMethod(FETCH_METHODS[0], 'https://www.instagram.com/p/AbC/', fake, () => (t += 5));
    expect(r.status).toBe(200);
    expect(r.pictureUrls).toBe(4);
    expect(r.kind).toBe('GraphSidecar');
    expect(r.ms).toBe(5);
  });

  it('counts the cover of media-size-l from the content type', async () => {
    const fake: FetchFn = async () => ({
      status: 200,
      text: async () => '',
      headers: { get: (n) => (n === 'content-type' ? 'image/jpeg' : n === 'content-length' ? '4096' : null) },
    });
    const r = await runMethod(FETCH_METHODS[2], 'https://www.instagram.com/p/AbC/', fake);
    expect(r.pictureUrls).toBe(1);
    expect(r.bytes).toBe(4096);
  });

  it('reports a network error and a link that does not fit', async () => {
    const failing: FetchFn = async () => {
      throw new Error('offline');
    };
    expect((await runMethod(FETCH_METHODS[0], 'https://www.instagram.com/p/AbC/', failing)).error).toContain('offline');
    expect((await runMethod(FETCH_METHODS[0], 'https://example.com/', failing)).error).toBe('link does not fit this method');
  });

  it('runs all methods in order with a pause between them', async () => {
    const fake: FetchFn = async () => ({ status: 404, text: async () => '' });
    let pauses = 0;
    const results = await runAllMethods('https://www.instagram.com/p/AbC/', fake, FETCH_METHODS, async () => { pauses++; });
    expect(results.map((r) => r.methodId)).toEqual(['embed-captioned', 'post-page-iphone-ua', 'media-size-l']);
    expect(results.every((r) => r.status === 404)).toBe(true);
    expect(pauses).toBe(2);
  });
});
