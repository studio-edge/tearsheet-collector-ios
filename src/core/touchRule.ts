// Round 13: lost presses. On the iOS simulator a short touch on the Save button was sometimes cancelled by the system ~130-150 ms after
// it started (no scroll, app active); no press followed. The rule below counts a SHORT, STILL touch that the system cancels as a press.
// A touch that ends outside the button, a long touch and a touch that moved are NOT a press.

export const SHORT_TOUCH_MS = 400;
export const SHORT_TOUCH_MOVE = 10;

export interface CancelInput {
  /** When the touch started on the button (ms), or null when there was no start on the button. */
  downAt: number | null;
  cancelAt: number;
  /** The largest distance (points) of the touch from its start. */
  move: number;
  /** onPress fired for this touch. */
  pressed: boolean;
  /** The save already started (the guard). */
  saved: boolean;
}

export interface CancelVerdict {
  save: boolean;
  ms: number;
  move: number;
  why: 'save' | 'no-start' | 'pressed' | 'already-saved' | 'too-long' | 'moved';
}

export function cancelledTouchVerdict(i: CancelInput): CancelVerdict {
  const ms = i.downAt === null ? -1 : Math.max(0, Math.round(i.cancelAt - i.downAt));
  const move = Math.round(i.move);
  if (i.downAt === null) return { save: false, ms, move, why: 'no-start' };
  if (i.pressed) return { save: false, ms, move, why: 'pressed' };
  if (i.saved) return { save: false, ms, move, why: 'already-saved' };
  if (ms > SHORT_TOUCH_MS) return { save: false, ms, move, why: 'too-long' };
  if (i.move > SHORT_TOUCH_MOVE) return { save: false, ms, move, why: 'moved' };
  return { save: true, ms, move, why: 'save' };
}

export function distance(x0: number, y0: number, x1: number, y1: number): number {
  return Math.hypot(x1 - x0, y1 - y0);
}

/** App-wide count of cancelled touches (no coordinates of content, no text): time, screen name, ms since the touch start. */
export interface CancelRecord {
  at: string;
  screen: string;
  ms: number;
}

export class TouchLog {
  private startAt: number | null = null;
  total = 0;
  starts = 0;
  last: CancelRecord[] = [];
  start(now: number): void {
    this.startAt = now;
    this.starts++;
  }
  cancel(now: number, screen: string): CancelRecord {
    this.total++;
    const rec: CancelRecord = { at: new Date(now).toISOString(), screen, ms: this.startAt === null ? -1 : Math.max(0, Math.round(now - this.startAt)) };
    this.last.push(rec);
    if (this.last.length > 10) this.last.shift();
    return rec;
  }
  summary(): { touchStarts: number; cancelled: number; last10: CancelRecord[] } {
    return { touchStarts: this.starts, cancelled: this.total, last10: [...this.last] };
  }
}

export const touchLog = new TouchLog();
