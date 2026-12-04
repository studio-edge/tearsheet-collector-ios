// The state of the Instagram sign-in that the app keeps: a flag and a date. NEVER a cookie, a token or a name.
// The session itself lives in the web view's own data store (WebKit); the app code never reads it.
import { isInstagramHost } from './igParse';

export interface SessionKV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

export interface LastRead {
  at: number;
  code: string;
  step?: string | null;
  route: string | null;
  items: number;
  ms: number;
}

export interface IgSessionState {
  signedIn: boolean;
  /** When he signed in (ms since 1970), or null. */
  since: number | null;
  /** The last reader result, words and numbers only. */
  last: LastRead | null;
}

export const EMPTY_SESSION: IgSessionState = { signedIn: false, since: null, last: null };
const KEY = 'ig.session.v1';

export async function loadSession(kv: SessionKV): Promise<IgSessionState> {
  try {
    const t = await kv.get(KEY);
    if (!t) return EMPTY_SESSION;
    const j = JSON.parse(t) as Partial<IgSessionState>;
    const last = j.last && typeof j.last === 'object' ? (j.last as LastRead) : null;
    return { signedIn: j.signedIn === true, since: typeof j.since === 'number' ? j.since : null, last: last && typeof last.code === 'string' ? { at: Number(last.at) || 0, code: String(last.code).slice(0, 24), step: last.step ? String(last.step).slice(0, 16) : null, route: last.route ? String(last.route).slice(0, 24) : null, items: Number(last.items) || 0, ms: Number(last.ms) || 0 } : null };
  } catch {
    return EMPTY_SESSION;
  }
}

export async function saveSession(kv: SessionKV, s: IgSessionState): Promise<void> {
  // Only the three known fields are written (nothing else can reach the disk through this function).
  const clean: IgSessionState = { signedIn: s.signedIn === true, since: s.since, last: s.last };
  await kv.set(KEY, JSON.stringify(clean));
}

/** "Not signed in" or "Signed in since 3 Dec 2026". */
export function sessionLabel(s: IgSessionState): string {
  if (!s.signedIn || s.since === null) return 'Not signed in';
  const d = new Date(s.since);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `Signed in since ${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

// ---- the sign-in view: what the app learns from the page ADDRESS only (never from a field, never from a cookie) ----

export type SignInPhase = 'start' | 'on-login' | 'security' | 'signed-in';

/** The kind of an address of the sign-in view: 'login' (sign-in or sign-up pages), 'security' (check, two-factor), 'other' (any other Instagram page). */
export function pathKind(path: string): 'login' | 'security' | 'other' {
  if (/^\/(challenge|checkpoint)(\/|$)/.test(path) || /two_factor/.test(path) || /^\/accounts\/(suspended|disabled)/.test(path)) return 'security';
  if (/^\/accounts\//.test(path) && !/^\/accounts\/onetap(\/|$)/.test(path)) return 'login';
  return 'other';
}

/**
 * The next phase after a navigation of the sign-in view. He is signed in when he has left the /accounts/ pages and the
 * security pages and lands on a page of Instagram. `originHost` is the host of the sign-in address (a test host in a test run).
 */
export function nextPhase(phase: SignInPhase, url: string, originHost: string): SignInPhase {
  if (phase === 'signed-in') return phase;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return phase;
  }
  if (u.host !== originHost && !isInstagramHost(u.hostname)) return phase;
  const k = pathKind(u.pathname);
  if (k === 'login') return 'on-login';
  if (k === 'security') return 'security';
  return 'signed-in';
}

// ---- lines for the Share report: state words and numbers ----

export function diagLines(s: IgSessionState, cookieCount: number | null, testBuild = ''): string[] {
  const lines = [`igSignedIn: ${s.signedIn ? 'yes' : 'no'}`, `igSignedInSince: ${s.since !== null ? new Date(s.since).toISOString().slice(0, 10) : 'n/a'}`];
  lines.push(s.last ? `igLastRead: code=${s.last.code} step=${s.last.step ?? 'none'} route=${s.last.route ?? 'none'} items=${s.last.items} ms=${s.last.ms} at=${new Date(s.last.at).toISOString().slice(0, 19)}Z` : 'igLastRead: none');
  lines.push(`igTestBuild: ${testBuild ? 'yes' : 'no'}`);
  lines.push(`igWebviewCookieCount: ${cookieCount === null ? 'n/a' : cookieCount}`);
  return lines;
}
