// Round 9: the selection page logic, the group count, the single owner of a record, the return plan.
import { planReturn, schemeFromDomain } from '../src/core/returnTargets';
import { durationText, parseShareLink, saveButtonText, selectionText, slideRows, toggled } from '../src/core/shareflow';
import type { QueueItem } from '../src/core/types';

const REC = '20261203-105515-5592D91B';
const slide = (n: number, count: number, over: Partial<QueueItem> = {}): QueueItem =>
  ({
    id: 's' + n,
    createdAt: 0,
    phase: 'new',
    status: 'queued',
    source: { type: 'remote', url: `http://x.test/${n}.jpg`, pageUrl: 'https://www.instagram.com/p/ABC/' },
    details: {},
    itemSource: 'share',
    retries: 0,
    nextAt: 0,
    recordDir: '/g/inbox/' + REC,
    hold: true,
    pending: { group: { key: 'ig:ABC', index: n, count }, slideNo: n, slideCount: count, sharedIndex: 4, kind: n % 2 ? 'image' : 'video', cover: n % 2 ? undefined : `http://x.test/c${n}.jpg`, duration: n % 2 ? undefined : 65, name: `a ABC ${n} of ${count}` },
    ...over,
  }) as QueueItem;

describe('selection rows', () => {
  const items = [5, 3, 1, 2, 4].map((n) => slide(n, 5));
  it('sorted by slide number, the shared slide marked, video cover and duration', () => {
    const rows = slideRows(items, REC);
    expect(rows.map((r) => r.slideNo)).toEqual([1, 2, 3, 4, 5]);
    expect(rows.filter((r) => r.shared).map((r) => r.slideNo)).toEqual([4]);
    const v = rows.find((r) => r.slideNo === 2)!;
    expect(v.kind).toBe('video');
    expect(v.preview).toBe('http://x.test/c2.jpg');
    expect(durationText(v.duration)).toBe('1:05');
    expect(rows.find((r) => r.slideNo === 1)!.preview).toBe('http://x.test/1.jpg');
  });
  it('counter, button text and toggling', () => {
    expect(selectionText(3, 5)).toBe('3 of 5 selected');
    expect(saveButtonText(0)).toBe('Save');
    expect(saveButtonText(3)).toBe('Save 3');
    const s = toggled(new Set(['a']), 'b');
    expect([...s].sort()).toEqual(['a', 'b']);
    expect([...toggled(s, 'a')]).toEqual(['b']);
  });
});

describe('return plan', () => {
  it('a known host uses the system calls and then the scheme of the table; Safari has no scheme', () => {
    const x = planReturn('com.atebits.Tweetie2', 'other', 'https://x.com/a/status/1');
    expect(x.steps.map((s) => s.method)).toEqual(['ls', 'sbs', 'scheme']);
    expect(x.steps[2]).toEqual({ method: 'scheme', url: 'twitter://' });
    const safari = planReturn('com.apple.mobilesafari', 'other', 'https://example.org');
    expect(safari.steps.map((s) => s.method)).toEqual(['ls', 'sbs']);
  });
  it('never opens Instagram when the host is another app', () => {
    const p = planReturn('com.atebits.Tweetie2', 'instagram', 'https://www.instagram.com/p/A/');
    expect(JSON.stringify(p.steps)).not.toMatch(/instagram/);
    expect(JSON.stringify(planReturn('com.google.ios.youtube', 'instagram', null).steps)).not.toMatch(/instagram:/);
  });
  it('an unknown host: the old hints and the own links of X; else no return', () => {
    expect(planReturn(undefined, 'instagram', 'https://www.instagram.com/p/A/').steps).toEqual([{ method: 'scheme', url: 'instagram://app' }]);
    expect(planReturn(undefined, 'photos', null).steps).toEqual([{ method: 'scheme', url: 'photos-redirect://' }]);
    expect(planReturn(undefined, 'other', 'https://x.com/a/status/1').steps).toEqual([{ method: 'scheme', url: 'twitter://' }]);
    expect(planReturn(undefined, 'other', 'https://example.org/page').steps).toEqual([]);
    expect(schemeFromDomain('https://mobile.twitter.com/a/status/2')).toBe('twitter://');
  });
  it('a bad bundle id is ignored', () => {
    expect(planReturn('../etc', 'other', null).steps).toEqual([]);
    expect(parseShareLink(`tearsheetcollector://share?id=${REC}&src=other&host=com.atebits.Tweetie2`)?.host).toBe('com.atebits.Tweetie2');
    expect(parseShareLink(`tearsheetcollector://share?id=${REC}&src=other&host=a%20b`)?.host).toBeUndefined();
  });
});
