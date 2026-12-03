// Round 8: the share page logic.
import { itemFraction, itemsOfRecord, parseShareLink, shareProgress } from '../src/core/shareflow';
import type { QueueItem } from '../src/core/types';

const item = (over: Partial<QueueItem>): QueueItem =>
  ({ id: 'x', createdAt: 0, phase: 'new', status: 'queued', source: { type: 'link', url: 'https://www.instagram.com/p/A/' }, details: {}, retries: 0, nextAt: 0, recordDir: '/g/inbox/20261202-155500-D57B9011', ...over }) as QueueItem;

describe('share link', () => {
  it('parses the extension link', () => {
    expect(parseShareLink('tearsheetcollector://share?id=20261202-155500-D57B9011&src=instagram')).toEqual({ id: '20261202-155500-D57B9011', src: 'instagram' });
    expect(parseShareLink('tearsheetcollector://share/?id=20261202-155500-D57B9011&src=photos')?.src).toBe('photos');
    expect(parseShareLink('tearsheetcollector://share?id=20261202-155500-D57B9011&src=zzz')?.src).toBe('other');
  });
  it('refuses other links and bad ids (a link must never reach a path)', () => {
    expect(parseShareLink(null)).toBeNull();
    expect(parseShareLink('https://example.com/?id=20261202-155500-D57B9011')).toBeNull();
    expect(parseShareLink('tearsheetcollector://share?id=../../etc/passwd')).toBeNull();
    expect(parseShareLink('tearsheetcollector://share?id=')).toBeNull();
    expect(parseShareLink('tearsheetcollector://pair?id=20261202-155500-D57B9011')).toBeNull();
  });
});

describe('share progress', () => {
  const id = '20261202-155500-D57B9011';
  it('finds the items of a record, also after a link became many items', () => {
    const list = [item({}), item({ id: 'y', recordDir: '/g/inbox/other-record-1' }), item({ id: 'z', source: { type: 'remote', url: 'u', pageUrl: 'p' } })];
    expect(itemsOfRecord(list, id).map((i) => i.id)).toEqual(['x', 'z']);
  });
  it('is not paired = needs attention', () => {
    expect(shareProgress([], id, 'instagram', false).state).toBe('attention');
  });
  it('no item yet = waiting with the source text', () => {
    const p = shareProgress([], id, 'instagram', true);
    expect(p.state).toBe('waiting');
    expect(p.title).toBe('Downloading from Instagram');
  });
  it('a carousel counts all slides; the bar grows with the slowest steps', () => {
    const slides = [1, 2, 3].map((n) => item({ id: 's' + n, phase: n === 1 ? 'uploaded' : 'new', source: { type: 'remote', url: 'u' + n, pageUrl: 'p' } }));
    const p = shareProgress(slides, id, 'instagram', true);
    expect(p.state).toBe('working');
    expect(p.count).toBe(3);
    expect(p.fraction).toBeGreaterThan(0.3);
    expect(p.fraction).toBeLessThan(0.6);
    expect(p.detail).toMatch(/1 of 3 on the phone/);
  });
  it('files on the phone, upload still running: the page says what is true (never "Sent" before the bytes are sent)', () => {
    const p = shareProgress([item({ phase: 'sending' }), item({ id: 'y', phase: 'prepared' })], id, 'instagram', true);
    expect(p.state).toBe('done');
    expect(p.onPhone).toBe(true);
    expect(p.title).toBe('Saved on the phone');
    expect(p.detail).toMatch(/runs in the background/);
    expect(p.title + p.detail).not.toMatch(/Sent to your PC/);
  });

  it('all uploaded = done', () => {
    const p = shareProgress([item({ phase: 'uploaded' }), item({ id: 'y', phase: 'done', status: 'done' })], id, 'photos', true);
    expect(p.state).toBe('done');
    expect(p.fraction).toBe(1);
    expect(p.title).toBe('Sent to your PC');
  });
  it('a withheld reel stays on the page with its reason', () => {
    const p = shareProgress([item({ status: 'attention', reason: 'Instagram does not give this video without a sign-in.' })], id, 'instagram', true);
    expect(p.state).toBe('attention');
    expect(p.reason).toMatch(/does not give this video/);
  });
  it('fractions never go down with the phase', () => {
    const order = ['new', 'prepared', 'created', 'uploaded'].map((phase) => itemFraction(item({ phase: phase as QueueItem['phase'], source: { type: 'remote', url: 'u', pageUrl: 'p' } })));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});
