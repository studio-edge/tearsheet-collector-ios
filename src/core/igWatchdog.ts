// Round 12: a hidden web view that does not START (no "load start" event) within 5 s is removed and made again, ONCE.
// Measured in run 47785365974: the web process of a new web view stayed at PID 0 for 20 s, the probe ended with "error" and the share stopped.
// Pure logic with ports for the timer, so that Jest can prove it. A crumb line holds words and numbers only.

export interface WatchdogPorts {
  /** Starts a timer; returns a handle. */
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  now(): number;
  /** The web view is removed and made again (the host changes the key of the web view). */
  onRetry(): void;
  log(line: string): void;
}

export interface StartWatchdog {
  /** Called when the web view is asked to load. */
  start(): void;
  /** Called by the "load start" event of the web view. */
  markStarted(): void;
  /** The job ended or the host went away. */
  stop(): void;
  attempt(): number;
}

export const START_LIMIT_MS = 5000;

export function createStartWatchdog(ports: WatchdogPorts, limitMs = START_LIMIT_MS): StartWatchdog {
  let attempt = 0;
  let started = false;
  let handle: unknown = null;
  let t0 = 0;
  const clear = () => {
    if (handle !== null) ports.clearTimer(handle);
    handle = null;
  };
  const arm = () => {
    t0 = ports.now();
    handle = ports.setTimer(() => {
      handle = null;
      if (started) return;
      if (attempt === 0) {
        attempt = 1;
        ports.log('reader web view: no start after 5 s, second try');
        ports.onRetry();
        arm(); // look once more; there is no third try
      } else {
        ports.log('reader web view: second try: no start after 5 s');
      }
    }, limitMs);
  };
  return {
    start() {
      started = false;
      attempt = 0;
      clear();
      arm();
    },
    markStarted() {
      if (started) return;
      started = true;
      if (attempt > 0) ports.log(`reader web view: second try started after ${Math.max(0, Math.round(ports.now() - t0))} ms`);
      clear();
    },
    stop() {
      clear();
    },
    attempt: () => attempt,
  };
}
