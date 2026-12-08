import { cancelledTouchVerdict, TouchLog } from '../src/core/touchRule';

const base = { downAt: 1000, cancelAt: 1140, move: 0, pressed: false, saved: false };

describe('cancelled short touch', () => {
  it('a short still cancelled touch counts as a press', () => {
    expect(cancelledTouchVerdict(base)).toEqual({ save: true, ms: 140, move: 0, why: 'save' });
  });
  it('limits: 400 ms and 10 points are still a press', () => {
    expect(cancelledTouchVerdict({ ...base, cancelAt: 1400, move: 10 }).save).toBe(true);
  });
  it('a longer touch does not save', () => {
    expect(cancelledTouchVerdict({ ...base, cancelAt: 1401 })).toMatchObject({ save: false, why: 'too-long' });
  });
  it('a moved touch does not save', () => {
    expect(cancelledTouchVerdict({ ...base, move: 10 }).save).toBe(true);
    expect(cancelledTouchVerdict({ ...base, move: 10.1 })).toMatchObject({ save: false, why: 'moved' });
  });
  it('a touch that already pressed does not save a second time', () => {
    expect(cancelledTouchVerdict({ ...base, pressed: true })).toMatchObject({ save: false, why: 'pressed' });
  });
  it('the guard: already saved does not save again', () => {
    expect(cancelledTouchVerdict({ ...base, saved: true })).toMatchObject({ save: false, why: 'already-saved' });
  });
  it('a cancel without a start on the button does not save', () => {
    expect(cancelledTouchVerdict({ ...base, downAt: null })).toMatchObject({ save: false, why: 'no-start' });
  });
});

describe('touch log', () => {
  it('counts cancels and keeps the last 10', () => {
    const t = new TouchLog();
    for (let i = 0; i < 12; i++) {
      t.start(i * 1000);
      t.cancel(i * 1000 + 120, i % 2 ? 'share' : 'Queue');
    }
    const s = t.summary();
    expect(s.cancelled).toBe(12);
    expect(s.touchStarts).toBe(12);
    expect(s.last10).toHaveLength(10);
    expect(s.last10[9].ms).toBe(120);
    expect(JSON.stringify(s)).not.toMatch(/http|@/);
  });
});
