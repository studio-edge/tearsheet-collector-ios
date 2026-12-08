// Round 13: the state of a tile of the selection page (selection page of 2026-12-08: tiles 1/6 to 3/6 were not drawn).
import { chunkRows, initialThumb, nextThumb, THUMB_MAX_TRIES, thumbCrumb, thumbErrorCode, tilesSummary, wantsRetry } from '../src/core/tileState';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('thumbnail state of a tile', () => {
  it('a tile with an address starts loading, a tile without one is "none" (a placeholder; no request)', () => {
    expect(initialThumb(true)).toEqual({ status: 'loading', tries: 1, code: null });
    expect(initialThumb(false)).toEqual({ status: 'none', tries: 0, code: null });
    expect(wantsRetry(initialThumb(false))).toBe(false);
  });
  it('load = ok; an error with tries left asks for another try; the third error = failed', () => {
    let s = initialThumb(true);
    s = nextThumb(s, { type: 'error', text: 'HTTP 403 Forbidden' });
    expect(s).toEqual({ status: 'loading', tries: 1, code: '403' });
    expect(wantsRetry(s)).toBe(true);
    s = nextThumb(s, { type: 'retry' });
    expect(s).toEqual({ status: 'loading', tries: 2, code: null });
    expect(wantsRetry(s)).toBe(false); // no retry is wanted before the next error
    s = nextThumb(s, { type: 'error', text: 'The network connection was lost.' });
    expect(s.code).toBe('network');
    s = nextThumb(nextThumb(s, { type: 'retry' }), { type: 'error' });
    expect(s).toEqual({ status: 'failed', tries: THUMB_MAX_TRIES, code: 'other' });
    expect(wantsRetry(s)).toBe(false);
  });
  it('a later try that loads ends ok with the number of tries', () => {
    let s = nextThumb(initialThumb(true), { type: 'error', text: '503' });
    s = nextThumb(nextThumb(s, { type: 'retry' }), { type: 'load' });
    expect(s).toEqual({ status: 'ok', tries: 2, code: null });
    expect(thumbCrumb(3, 6, s)).toBe('share page: thumb 3/6 ok tries=2');
  });
  it('crumb texts: index, result and code only (no address, no post id, no name)', () => {
    expect(thumbCrumb(2, 9, { status: 'failed', tries: 3, code: '403' })).toBe('share page: thumb 2/9 failed code=403 tries=3');
    expect(thumbCrumb(1, 6, initialThumb(false))).toBe('share page: thumb 1/6 none (no preview address)');
    expect(thumbErrorCode('https://x.test/a.jpg 404')).toBe('404');
    expect(thumbErrorCode('https://x.test/a.jpg')).toBe('other');
  });
  it('the summary says slides, tiles drawn and the thumbnail counts', () => {
    const st = [{ status: 'ok' as const, tries: 1, code: null }, { status: 'failed' as const, tries: 3, code: '403' }, initialThumb(true), initialThumb(false)];
    expect(tilesSummary(4, 4, st)).toBe('share page: tiles slides=4 drawn=4 thumbs ok=1 failed=1 loading=1 none=1');
  });
  it('the grid rows keep every slide in order, three in a row (6 and 9 slides, and a rest)', () => {
    for (const n of [1, 2, 5, 6, 9, 10]) {
      const slides = Array.from({ length: n }, (_, i) => i + 1);
      const rows = chunkRows(slides, 3);
      expect(rows.flat()).toEqual(slides);
      expect(rows.length).toBe(Math.ceil(n / 3));
      expect(rows.every((r) => r.length >= 1 && r.length <= 3)).toBe(true);
    }
  });
});

describe('the selection page grid (source rules)', () => {
  const t = readFileSync(join(__dirname, '../src/screens/SharePage.tsx'), 'utf8');
  it('the normal grid is a ScrollView of rows: no getItemLayout and no initialScrollIndex outside the test-only legacy branch', () => {
    const legacyStart = t.indexOf('{legacy ? (');
    const legacyEnd = t.indexOf(') : (', legacyStart);
    const normal = t.slice(legacyEnd, t.indexOf('<View style={styles.buttons}>', legacyEnd));
    expect(normal).toContain('<ScrollView');
    expect(normal).not.toMatch(/getItemLayout|initialScrollIndex|FlatList/);
    expect(t.slice(legacyStart, legacyEnd)).toContain('getItemLayout');
  });
  it('the legacy grid only exists in the CI test build (the flag is false in the published build)', () => {
    expect(t).toContain('const legacy = IG_TEST_BUILD && !!core.settings.legacyGrid;');
    expect(readFileSync(join(__dirname, '../src/native/igTestBuild.ts'), 'utf8')).toContain('IG_TEST_BUILD: boolean = false');
  });
  it('the tile has its own number badge, tick and kind mark; the placeholder lies under the thumbnail', () => {
    const tile = readFileSync(join(__dirname, '../src/screens/SlideTile.tsx'), 'utf8');
    expect(tile).toMatch(/styles\.blank/);
    expect(tile).toContain('testID={`slide-tile-${item.slideNo}-of-${item.slideCount}`}');
    expect(tile).toContain('accessibilityLabel={`slide-tick-${item.slideNo}`}');
  });
});
