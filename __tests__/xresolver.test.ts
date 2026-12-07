// Round 9 (R9): posts of X / Twitter. Synthetic answers in the shape of the public syndication data (no real account, no real post).
import { resolveLink } from '../src/core/resolver';
import { bestMp4, parseXPostUrl, resolveX, sharedSlideOfX, slidesFromTweet, syndicationToken } from '../src/core/xresolver';

const photo = (n: number) => ({ type: 'photo', media_url_https: `https://pbs.example.test/media/PIC${n}.jpg` });
const video = (n: number, bitrates: number[] = [256000, 2176000, 832000]) => ({
  type: 'video',
  media_url_https: `https://pbs.example.test/ext_tw_video_thumb/V${n}.jpg`,
  video_info: {
    duration_millis: 12500,
    variants: [
      { content_type: 'application/x-mpegURL', url: `https://video.example.test/V${n}.m3u8` },
      ...bitrates.map((b) => ({ bitrate: b, content_type: 'video/mp4', url: `https://video.example.test/V${n}_${b}.mp4` })),
    ],
  },
});
const tweet = (media: unknown[], extra: Record<string, unknown> = {}) => ({
  __typename: 'Tweet',
  id_str: '1700000000000000001',
  text: 'Three pictures from the studio https://t.co/abc123',
  user: { screen_name: 'example_brand' },
  mediaDetails: media,
  ...extra,
});

function fakeFetch(answers: Record<string, { status: number; body?: unknown; url?: string }>, seen: string[] = []) {
  return async (url: string) => {
    seen.push(url);
    const key = Object.keys(answers).find((k) => url.startsWith(k));
    const a = key ? answers[key] : { status: 404 };
    return {
      status: a.status,
      url: a.url ?? url,
      text: async () => (a.body === undefined ? '' : JSON.stringify(a.body)),
      headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? 'application/json' : null) },
    };
  };
}
const API = 'https://cdn.syndication.twimg.com/tweet-result';
const ID = '1700000000000000001';

describe('X post links', () => {
  it('parses the forms of a post address', () => {
    expect(parseXPostUrl(`https://x.com/example_brand/status/${ID}`)).toEqual({ id: ID, index: undefined });
    expect(parseXPostUrl(`https://twitter.com/example_brand/status/${ID}?s=20`)?.id).toBe(ID);
    expect(parseXPostUrl(`https://mobile.twitter.com/example_brand/status/${ID}`)?.id).toBe(ID);
    expect(parseXPostUrl(`https://x.com/i/status/${ID}`)?.id).toBe(ID);
    expect(parseXPostUrl(`https://x.com/i/web/status/${ID}`)?.id).toBe(ID);
    expect(parseXPostUrl(`https://x.com/example_brand/status/${ID}/photo/2`)).toEqual({ id: ID, index: 2 });
    expect(sharedSlideOfX(`https://x.com/a/status/${ID}/video/1`)).toBe(1);
    expect(parseXPostUrl('https://example.org/a/status/123456')).toBeNull();
    expect(parseXPostUrl('https://x.com/example_brand')).toBeNull();
  });
  it('the token is a short base 36 text of the id', () => {
    expect(syndicationToken(ID)).toMatch(/^[a-z0-9]{6,20}$/);
  });
  it('the best MP4 is the one with the highest bitrate (no playlist)', () => {
    expect(bestMp4(video(1).video_info!.variants)).toBe('https://video.example.test/V1_2176000.mp4');
    expect(bestMp4([{ content_type: 'application/x-mpegURL', url: 'x.m3u8' }])).toBeUndefined();
  });
});

describe('X resolver', () => {
  it('3 photos in post order, full size, with author, text and the post link', async () => {
    const seen: string[] = [];
    const r = await resolveX(`https://x.com/example_brand/status/${ID}/photo/2`, fakeFetch({ [API]: { status: 200, body: tweet([photo(1), photo(2), photo(3)]) } }, seen) as never);
    expect(r.ok).toBe(true);
    expect(r.slides.map((s) => s.url)).toEqual([1, 2, 3].map((n) => `https://pbs.example.test/media/PIC${n}.jpg?name=orig`));
    expect(r.slides.every((s) => s.kind === 'image')).toBe(true);
    expect(r.author).toBe('example_brand');
    expect(r.caption).toBe('Three pictures from the studio');
    expect(r.pageUrl).toBe(`https://x.com/example_brand/status/${ID}`);
    expect(r.groupKey).toBe(`x:${ID}`);
    expect(seen).toHaveLength(1); // one request, no cookie
  });
  it('one video: the best MP4, with its cover and length', async () => {
    const r = await resolveX(`https://twitter.com/a/status/${ID}`, fakeFetch({ [API]: { status: 200, body: tweet([video(1)]) } }) as never);
    expect(r.slides).toEqual([{ url: 'https://video.example.test/V1_2176000.mp4', kind: 'video', cover: 'https://pbs.example.test/ext_tw_video_thumb/V1.jpg', duration: 12.5, bitrate: 2176000, alt: ['https://video.example.test/V1_832000.mp4', 'https://video.example.test/V1_256000.mp4'] }]);
    // round 12: a playlist is never a download, the lower MP4 variants are the fallbacks (largest first)
    expect(r.slides[0].alt!.some((u) => /m3u8/.test(u))).toBe(false);
  });
  it('photo and video mixed keep the order of the post; an animated GIF is a video (MP4)', async () => {
    const gif = { type: 'animated_gif', media_url_https: 'https://pbs.example.test/tweet_video_thumb/G.jpg', video_info: { variants: [{ bitrate: 0, content_type: 'video/mp4', url: 'https://video.example.test/G.mp4' }] } };
    const r = await resolveX(`https://x.com/a/status/${ID}`, fakeFetch({ [API]: { status: 200, body: tweet([photo(1), video(2), gif]) } }) as never);
    expect(r.slides.map((s) => s.kind)).toEqual(['image', 'video', 'video']);
    expect(r.slides[2].url).toBe('https://video.example.test/G.mp4');
  });
  it('a post that needs a sign-in (tombstone or 401/403) is blocked with a clear text, no way around', async () => {
    const a = await resolveX(`https://x.com/a/status/${ID}`, fakeFetch({ [API]: { status: 200, body: { __typename: 'TweetTombstone', tombstone: { text: { text: 'Age-restricted' } } } } }) as never);
    expect(a.ok).toBe(false);
    expect(a.blocked).toMatch(/sign-in/);
    const b = await resolveX(`https://x.com/a/status/${ID}`, fakeFetch({ [API]: { status: 403 } }) as never);
    expect(b.blocked).toMatch(/sign-in/);
  });
  it('a deleted post (404, or an empty answer) is blocked: not found', async () => {
    const a = await resolveX(`https://x.com/a/status/${ID}`, fakeFetch({ [API]: { status: 404 } }) as never);
    expect(a.blocked).toMatch(/not found/);
    const b = await resolveX(`https://x.com/a/status/${ID}`, fakeFetch({ [API]: { status: 200, body: {} } }) as never);
    expect(b.blocked).toMatch(/not found/);
  });
  it('a post with text only has no media (ok false, no block)', async () => {
    const r = await resolveX(`https://x.com/a/status/${ID}`, fakeFetch({ [API]: { status: 200, body: tweet([]) } }) as never);
    expect(r.ok).toBe(false);
    expect(r.blocked).toBeUndefined();
  });
  it('t.co: one request for the redirect, then the post', async () => {
    const seen: string[] = [];
    const r = await resolveX('https://t.co/AbCdEf', fakeFetch({ 'https://t.co/': { status: 200, url: `https://x.com/a/status/${ID}` }, [API]: { status: 200, body: tweet([photo(1)]) } }, seen) as never);
    expect(r.ok).toBe(true);
    expect(seen[0]).toBe('https://t.co/AbCdEf');
    expect(seen).toHaveLength(2);
  });
  it('resolveLink sends X links to the X resolver, other sites to the generic one', async () => {
    const seen: string[] = [];
    await resolveLink(`https://x.com/a/status/${ID}`, fakeFetch({ [API]: { status: 200, body: tweet([photo(1)]) } }, seen) as never, async () => {});
    expect(seen[0]).toContain('cdn.syndication.twimg.com');
  });
  it('slidesFromTweet: an old answer with photos[] only', () => {
    expect(slidesFromTweet({ __typename: 'Tweet', photos: [{ url: 'https://pbs.example.test/media/Q.jpg' }], user: { screen_name: 'a' } }).slides).toHaveLength(1);
  });
});
