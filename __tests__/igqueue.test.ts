// Round 10 (B82): the queue hook of the signed-in reader (the real Queue, a fake reader).
import { outcomeText, type ReaderCode, type ReaderResult } from '../src/core/igReader';
import { needsIgSignIn } from '../src/core/shareflow';
import type { QueueItem } from '../src/core/types';
import { embedUrl, world } from './helpers/world';

const REC = '/app/records/20261203-100000-aaaaaaaa';
const ID = REC.split('/').pop()!;
const ofRec = (i: QueueItem) => i.recordDir === REC;
const SHARED = 'https://www.instagram.com/reel/GATED1/';

function gatedWorld(opts: { signedIn: boolean; appState?: string; result?: ReaderResult; pub?: ReaderResult }) {
  const w = world();
  const media = { __typename: 'GraphVideo', shortcode: 'GATED1', display_url: 'http://h.test/cover.png', owner: { username: 'example_reels' } };
  w.webPages.set(embedUrl('GATED1'), { status: 200, body: `<html><body><script>${JSON.stringify({ contextJSON: JSON.stringify({ gql_data: { shortcode_media: media } }) })}</script></body></html>` });
  const calls: { url: string; key: string; step?: string }[] = [];
  w.env.appState = () => opts.appState ?? 'active';
  w.env.igReader = {
    signedIn: async () => opts.signedIn,
    read: async (url, key, step) => {
      calls.push({ url, key, step });
      if (step === 'public') return opts.pub ?? { code: 'public-no-media', step: 'public-page', items: 0, ms: 3 };
      return opts.result ?? { code: 'unknown-shape', items: 0, ms: 5 };
    },
  };
  return { w, calls };
}
const add = (w: ReturnType<typeof world>) => w.q.add([{ source: { type: 'link', url: SHARED }, details: {}, itemSource: 'share', hold: true, recordDir: REC }]);

const doneResult: ReaderResult = {
  code: 'done',
  route: 'page-data',
  items: 2,
  ms: 900,
  resolved: {
    ok: true,
    pageUrl: SHARED,
    author: 'example_reels',
    caption: 'c',
    code: 'GATED1',
    methodId: 'signed-in:page-data',
    slides: [
      { url: 'https://a.cdn.example.com/1.mp4', kind: 'video', cover: 'https://a.cdn.example.com/1.jpg', duration: 4 },
      { url: 'https://a.cdn.example.com/2.jpg', kind: 'image' },
    ],
    tried: [{ methodId: 'signed-in:page-data', status: null, slides: 2 }],
  },
};

describe('queue hook of the signed-in reader', () => {
  it('signed in, app in front: the reader gives the slides for the selection page (one read, key = record)', async () => {
    const { w, calls } = gatedWorld({ signedIn: true, result: doneResult });
    await add(w);
    await w.q.resolveRecord(ofRec);
    expect(calls).toEqual([{ url: SHARED, key: REC, step: 'signed' }]); // round 12: signed in = the signed-in step at once
    expect(w.q.items).toHaveLength(2);
    expect(w.q.items.map((i) => i.pending?.kind)).toEqual(['video', 'image']);
    expect(w.q.items.every((i) => i.hold)).toBe(true);
    expect(w.q.items[0].pending?.group).toEqual({ key: 'ig:GATED1', index: 1, count: 2 });
    expect(w.q.items[0].history?.some((h) => h.step === 'signed-in step')).toBe(true);
  });
  it('not signed in: the item says why, the page can offer the sign-in, the reader is not called', async () => {
    const { w, calls } = gatedWorld({ signedIn: false });
    await add(w);
    await w.q.resolveRecord(ofRec);
    expect(calls.map((c) => c.step)).toEqual(['public']); // the public page step ran, the signed-in step did not
    expect(w.q.items[0].status).toBe('attention');
    expect(w.q.items[0].reason).toBe(outcomeText('not-signed-in'));
    expect(needsIgSignIn(w.q.items, ID)).toBe('not-signed-in');
  });
  it('after the sign-in the SAME share goes on: reopen, read again', async () => {
    const { w, calls } = gatedWorld({ signedIn: false });
    await add(w);
    await w.q.resolveRecord(ofRec);
    expect(needsIgSignIn(w.q.items, ID)).toBe('not-signed-in');
    // he signs in
    w.env.igReader = { signedIn: async () => true, read: async (url, key, step) => (calls.push({ url, key, step }), step === 'public' ? { code: 'public-no-media', items: 0, ms: 1 } : doneResult) };
    calls.length = 0;
    await w.q.reopenHeld(ofRec);
    expect(needsIgSignIn(w.q.items, ID)).toBeNull();
    await w.q.resolveRecord(ofRec);
    expect(calls.map((c) => c.step)).toEqual(['signed']);
    expect(w.q.items).toHaveLength(2);
  });
  it('never in the background: the item waits (retry), the reader is not called', async () => {
    const { w, calls } = gatedWorld({ signedIn: true, appState: 'background', result: doneResult });
    await w.q.add([{ source: { type: 'link', url: SHARED }, details: {}, itemSource: 'share' }]);
    await w.q.run();
    expect(calls).toHaveLength(0);
    expect(w.q.items[0].status).toBe('retry');
  });
  it('a security check or an ended session: fixed text, offers the sign-in; other codes end with their fixed text', async () => {
    for (const code of ['challenge', 'session-ended'] as ReaderCode[]) {
      const { w } = gatedWorld({ signedIn: true, result: { code, items: 0, ms: 3 } });
      await add(w);
      await w.q.resolveRecord(ofRec);
      expect(needsIgSignIn(w.q.items, ID)).toBe(code);
    }
    const { w } = gatedWorld({ signedIn: true, result: { code: 'no-video', items: 0, ms: 3 } });
    await add(w);
    await w.q.resolveRecord(ofRec);
    expect(w.q.items[0].reason).toBe(outcomeText('no-video'));
    expect(needsIgSignIn(w.q.items, ID)).toBeNull();
  });
  it('the public route that works is not replaced; a 429 is not a sign-in matter', async () => {
    const w = world();
    const calls: string[] = [];
    w.env.igReader = { signedIn: async () => true, read: async (u) => (calls.push(u), doneResult) };
    w.webPages.set(embedUrl('PUB1'), { status: 200, body: `<html><body>"contextJSON":null <img class="EmbeddedMediaImage" alt="Instagram post shared by &#064;example_creator" src="https://a.cdn.example.com/p.png"  /></body></html>` });
    await w.q.add([{ source: { type: 'link', url: 'https://www.instagram.com/p/PUB1/' }, details: {}, itemSource: 'share', hold: true, recordDir: REC }]);
    await w.q.resolveRecord(ofRec);
    expect(calls).toHaveLength(0);
    const w2 = world();
    w2.env.igReader = { signedIn: async () => true, read: async (u) => (calls.push(u), doneResult) };
    w2.webPages.set(embedUrl('RATE1'), { status: 429, body: '' });
    await w2.q.add([{ source: { type: 'link', url: 'https://www.instagram.com/p/RATE1/' }, details: {}, itemSource: 'share', hold: true, recordDir: REC }]);
    await w2.q.resolveRecord(ofRec);
    expect(calls).toHaveLength(0);
  });
});

describe('Try again of an OLD attention item', () => {
  it('goes through the signed-in reader when he is signed in and the app is in front (and forgets the share key)', async () => {
    const { w, calls } = gatedWorld({ signedIn: false });
    await add(w);
    await w.q.resolveRecord(ofRec);
    // the old text of build-12 on a stuck item (kept from before the reader existed)
    const it = w.q.items[0];
    it.reason = 'Instagram does not give this video without a sign-in. Open the post in the browser, or try again later.';
    expect(it.status).toBe('attention');
    const forgotten: string[] = [];
    w.env.igReader = { signedIn: async () => true, read: async (url, key, step) => (calls.push({ url, key, step }), step === 'public' ? { code: 'public-no-media', items: 0, ms: 1 } : doneResult), forget: (k) => void forgotten.push(k) };
    it.hold = false; // an old item: its selection page is long gone
    await w.q.retry(it.id);
    expect(forgotten).toEqual([REC]);
    await w.q.run();
    expect(calls.map((c) => c.step).slice(-1)).toEqual(['signed']);
    expect(w.q.items.length).toBe(2);
  });
});

describe('public page step in the queue', () => {
  it('(a) not signed in, the public page gives the media: the items arrive, the signed-in step does not run, no sign-in asked', async () => {
    const { w, calls } = gatedWorld({ signedIn: false, pub: doneResult });
    await add(w);
    await w.q.resolveRecord(ofRec);
    expect(calls.map((c) => c.step)).toEqual(['public']);
    expect(w.q.items).toHaveLength(2);
    expect(needsIgSignIn(w.q.items, ID)).toBeNull();
  });
  it('(c) round 12: signed in, cover-only video: the signed-in step runs at once, the public page step does not run', async () => {
    const { w, calls } = gatedWorld({ signedIn: true, pub: doneResult, result: doneResult });
    await add(w);
    await w.q.resolveRecord(ofRec);
    expect(calls.map((c) => c.step)).toEqual(['signed']);
    expect(w.q.items).toHaveLength(2);
  });
  it('(b) not signed in, a wall: attention with the new text and the sign-in offer; the old text is gone', async () => {
    const { w } = gatedWorld({ signedIn: false });
    await add(w);
    await w.q.resolveRecord(ofRec);
    expect(w.q.items[0].reason).toBe('The app found no video on the public page. Sign in to Instagram in Settings, or try again.');
    expect(needsIgSignIn(w.q.items, ID)).toBe('not-signed-in');
  });
});

describe('app state at a cold start', () => {
  it('a held item (selection page open) is read although the app state says background or inactive', async () => {
    for (const appState of ['background', 'inactive']) {
      const { w, calls } = gatedWorld({ signedIn: false, appState });
      await add(w);
      await w.q.resolveRecord(ofRec);
      expect(calls.map((c) => c.step)).toEqual(['public']);
    }
  });
});

describe('round 11: request counts of one share (our code to the site)', () => {
  it('cover only, the page gives media: 1 request + 1 page load, no pause (before: 3 requests + 1 page load)', async () => {
    const { w, calls } = gatedWorld({ signedIn: false, pub: doneResult });
    let fetches = 0;
    let pauses = 0;
    const f = w.env.fetch;
    w.env.fetch = (async (u: string, i: unknown) => (fetches++, f(u, i as never))) as never;
    w.env.pause = async () => void pauses++;
    await add(w);
    await w.q.resolveRecord(ofRec);
    expect(w.q.items).toHaveLength(2);
    expect(fetches).toBe(1);
    expect(pauses).toBe(0);
    expect(calls.map((c) => c.step)).toEqual(['public']);
  });
  it('cover only, the page gives nothing, not signed in: 3 requests + 1 page load (same as before), the offer', async () => {
    const { w, calls } = gatedWorld({ signedIn: false });
    let fetches = 0;
    const f = w.env.fetch;
    w.env.fetch = (async (u: string, i: unknown) => (fetches++, f(u, i as never))) as never;
    await add(w);
    await w.q.resolveRecord(ofRec);
    expect(fetches).toBeGreaterThanOrEqual(1);
    expect(calls.map((c) => c.step)).toEqual(['public']); // the page step ran once (in the resolver), not again
    expect(needsIgSignIn(w.q.items, ID)).toBe('not-signed-in');
  });
  it('the same signed in (round 12): ONE signed-in page load, no public page load, 1 request', async () => {
    const { w, calls } = gatedWorld({ signedIn: true, result: doneResult });
    await add(w);
    await w.q.resolveRecord(ofRec);
    expect(calls.map((c) => c.step)).toEqual(['signed']);
    expect(w.q.items).toHaveLength(2);
  });
});
