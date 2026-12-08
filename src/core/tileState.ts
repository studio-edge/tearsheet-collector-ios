// Round 13: the state of one tile of the selection page. A tile is ALWAYS drawn; its thumbnail may be loading, loaded or failed.
// A failed thumbnail is asked for again (limited tries). Pure logic, so that Jest can prove it.

export const THUMB_MAX_TRIES = 3;
export const THUMB_RETRY_DELAY_MS = 1500;

export type ThumbStatus = 'none' | 'loading' | 'ok' | 'failed';
export interface ThumbState {
  status: ThumbStatus;
  /** Requests made so far (the first one counts). */
  tries: number;
  /** Last error code in words (http status number, 'network', 'other'): never an address. */
  code: string | null;
}

export type ThumbEvent = { type: 'load' } | { type: 'error'; text?: string } | { type: 'retry' };

export function initialThumb(hasPreview: boolean): ThumbState {
  return { status: hasPreview ? 'loading' : 'none', tries: hasPreview ? 1 : 0, code: null };
}

/** Words for an error text of the image view: an HTTP status number, 'network' or 'other'. */
export function thumbErrorCode(text: string | undefined): string {
  const t = text ?? '';
  const m = /\b([45]\d\d)\b/.exec(t);
  if (m) return m[1];
  if (/network|connection|internet|timed out|offline/i.test(t)) return 'network';
  return 'other';
}

/** The next state. An error with tries left keeps 'loading' and says "retry" is wanted (`wantsRetry`). */
export function nextThumb(s: ThumbState, e: ThumbEvent): ThumbState {
  switch (e.type) {
    case 'load':
      return { ...s, status: 'ok' };
    case 'error':
      return { status: s.tries >= THUMB_MAX_TRIES ? 'failed' : 'loading', tries: s.tries, code: thumbErrorCode(e.text) };
    case 'retry':
      return { status: 'loading', tries: s.tries + 1, code: null };
  }
}

export function wantsRetry(s: ThumbState): boolean {
  return s.status === 'loading' && s.code !== null && s.tries < THUMB_MAX_TRIES;
}

/** The crumb text of the result of one slide: index and result words only (no address, no post id, no name). */
export function thumbCrumb(index: number, count: number, s: ThumbState): string {
  if (s.status === 'ok') return `share page: thumb ${index}/${count} ok tries=${s.tries}`;
  if (s.status === 'failed') return `share page: thumb ${index}/${count} failed code=${s.code ?? 'other'} tries=${s.tries}`;
  if (s.status === 'none') return `share page: thumb ${index}/${count} none (no preview address)`;
  return `share page: thumb ${index}/${count} loading tries=${s.tries}`;
}

/** The summary line: how many slides, how many tiles were drawn, how the thumbnails stand. */
export function tilesSummary(slides: number, drawn: number, states: ThumbState[]): string {
  const ok = states.filter((s) => s.status === 'ok').length;
  const failed = states.filter((s) => s.status === 'failed').length;
  const none = states.filter((s) => s.status === 'none').length;
  const loading = states.length - ok - failed - none;
  return `share page: tiles slides=${slides} drawn=${drawn} thumbs ok=${ok} failed=${failed} loading=${loading} none=${none}`;
}

/** The rows of the grid: the slides in order, `columns` in a row. No slide is left out. */
export function chunkRows<T>(items: T[], columns: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += columns) rows.push(items.slice(i, i + columns));
  return rows;
}
