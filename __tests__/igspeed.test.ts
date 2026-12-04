// Round 11 (speed): a video post that a public method shows with the cover only goes to the public page step at once.
import { resolveInstagram, type Resolved } from '../src/core/resolver';

const embed = (media: unknown) => `<html><body><script>${JSON.stringify({ contextJSON: JSON.stringify({ gql_data: { shortcode_media: media } }) })}</script></body></html>`;
const coverOnlyVideo = embed({ __typename: 'GraphVideo', shortcode: 'COVER001', display_url: 'https://a.cdn.example.com/c.jpg', owner: { username: 'example_reels' } });
const onePicture = embed({ __typename: 'GraphImage', shortcode: 'PICT0001', display_url: 'https://a.cdn.example.com/p.jpg', display_resources: [{ src: 'https://a.cdn.example.com/p.jpg', config_width: 1080, config_height: 1080 }], owner: { username: 'example_a' } });

function rig(embedBody: string) {
  const urls: string[] = [];
  let pauses = 0;
  const fetchFn = async (url: string) => {
    urls.push(url);
    if (/embed\/captioned/.test(url)) return { status: 200, url, headers: { get: () => 'text/html' }, text: async () => embedBody };
    return { status: 404, url, headers: { get: () => 'text/html' }, text: async () => '' };
  };
  return { urls, pause: async () => void pauses++, pauses: () => pauses, fetchFn: fetchFn as never };
}
const pageResult = (): Resolved => ({
  ok: true,
  pageUrl: 'https://www.instagram.com/p/COVER001/',
  slides: [{ url: 'https://a.cdn.example.com/v.mp4', kind: 'video' }],
  methodId: 'public-page:page-data',
  tried: [{ methodId: 'public-page:page-data', status: null, slides: 1 }],
});

describe('cover-only video post: the public page step replaces the other public methods', () => {
  it('normal post (a picture): one request, no page step, no pause', async () => {
    const r = rig(onePicture);
    let calls = 0;
    const res = await resolveInstagram('https://www.instagram.com/p/PICT0001/', r.fetchFn, r.pause, async () => (calls++, null));
    expect(res.ok).toBe(true);
    expect(r.urls.length).toBe(1);
    expect(calls).toBe(0);
    expect(r.pauses()).toBe(0);
  });
  it('cover only, the page gives media: ONE request of ours (was 3) and no pause; the page load comes in its place', async () => {
    const r = rig(coverOnlyVideo);
    const hookUrls: string[] = [];
    const res = await resolveInstagram('https://www.instagram.com/reel/COVER001/', r.fetchFn, r.pause, async (u) => (hookUrls.push(u), pageResult()));
    expect(res.ok).toBe(true);
    expect(res.methodId).toBe('public-page:page-data');
    expect(r.urls.length).toBe(1);
    expect(r.pauses()).toBe(0);
    expect(hookUrls).toEqual(['https://www.instagram.com/reel/COVER001/']);
  });
  it('cover only, the page gives nothing: the other methods run as before (3 requests + 1 page load = same as before), the hook runs once', async () => {
    const r = rig(coverOnlyVideo);
    let calls = 0;
    const res = await resolveInstagram('https://www.instagram.com/reel/COVER001/', r.fetchFn, r.pause, async () => (calls++, null));
    expect(res.ok).toBe(false);
    expect(res.videoWithheld).toBe(true);
    expect(res.pageStepTried).toBe(true);
    expect(calls).toBe(1);
    expect(r.urls.length).toBe(3);
    expect(r.pauses()).toBe(2);
  });
  it('without a hook (no reader): the old behaviour, 3 requests, 2 pauses, no pageStepTried', async () => {
    const r = rig(coverOnlyVideo);
    const res = await resolveInstagram('https://www.instagram.com/reel/COVER001/', r.fetchFn, r.pause);
    expect(res.videoWithheld).toBe(true);
    expect(res.pageStepTried).toBeUndefined();
    expect(r.urls.length).toBe(3);
  });
  it('a hook that throws is the same as no media', async () => {
    const r = rig(coverOnlyVideo);
    const res = await resolveInstagram('https://www.instagram.com/reel/COVER001/', r.fetchFn, r.pause, async () => {
      throw new Error('boom');
    });
    expect(res.videoWithheld).toBe(true);
    expect(r.urls.length).toBe(3);
  });
});
