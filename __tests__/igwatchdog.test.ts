// Round 12: the start watchdog of the hidden web views (run 47785365974: the web process stayed at PID 0 for 20 s).
import { createStartWatchdog } from '../src/core/igWatchdog';

function rig() {
  let t = 0;
  const timers: { at: number; fn: () => void; id: number; live: boolean }[] = [];
  const log: string[] = [];
  let retries = 0;
  const wd = createStartWatchdog({
    setTimer: (fn, ms) => {
      const x = { at: t + ms, fn, id: timers.length, live: true };
      timers.push(x);
      return x;
    },
    clearTimer: (h) => void ((h as { live: boolean }).live = false),
    now: () => t,
    onRetry: () => void retries++,
    log: (l) => void log.push(l),
  });
  const advance = (ms: number) => {
    t += ms;
    for (const x of timers) if (x.live && x.at <= t) {
      x.live = false;
      x.fn();
    }
  };
  return { wd, log, advance, retries: () => retries };
}

describe('start watchdog of the hidden web views', () => {
  it('a start in time: no second try, no crumb', () => {
    const r = rig();
    r.wd.start();
    r.advance(1200);
    r.wd.markStarted();
    r.advance(20000);
    expect(r.retries()).toBe(0);
    expect(r.log).toEqual([]);
    expect(r.wd.attempt()).toBe(0);
  });
  it('no start in 5 s, then a start: one second try, PASS on the second try (two crumb lines)', () => {
    const r = rig();
    r.wd.start();
    r.advance(4999);
    expect(r.retries()).toBe(0);
    r.advance(2);
    expect(r.retries()).toBe(1);
    expect(r.log).toEqual(['reader web view: no start after 5 s, second try']);
    r.advance(700);
    r.wd.markStarted();
    expect(r.log[1]).toBe('reader web view: second try started after 700 ms');
    r.advance(30000);
    expect(r.retries()).toBe(1);
  });
  it('no start two times: only ONE second try, the result line says no start; the caller\'s time limit gives the error text of today', () => {
    const r = rig();
    r.wd.start();
    r.advance(5001);
    r.advance(5001);
    r.advance(60000);
    expect(r.retries()).toBe(1);
    expect(r.log).toEqual(['reader web view: no start after 5 s, second try', 'reader web view: second try: no start after 5 s']);
  });
  it('stop ends the timers (the job ended)', () => {
    const r = rig();
    r.wd.start();
    r.wd.stop();
    r.advance(60000);
    expect(r.retries()).toBe(0);
  });
  it('the crumb lines hold only words and numbers (no URL, cookie or page text)', () => {
    const r = rig();
    r.wd.start();
    r.advance(5001);
    r.wd.markStarted();
    for (const l of r.log) expect(l).toMatch(/^[A-Za-z0-9 :,.]+$/);
  });
});
