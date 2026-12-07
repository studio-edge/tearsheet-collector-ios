// The Instagram sign-in on the phone (round 10, B82): the hidden reader web view, the session store and the entry
// `readInstagramPost`. The logic is in src/core/igReader.ts and src/core/igSession.ts (tested in Jest).
// Rules: sharedCookiesEnabled stays false (the app's own fetch never sends the session); no onMessage or script on the
// sign-in view; the app never reads a cookie (the native module only counts them); an address outside Instagram is refused.
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { nativeWebSession } from '../../modules/tearsheet-websession';
import { pageScript } from '../core/igInject';
import { isInstagramHost } from '../core/igParse';
import { igOrigin, probeSignInState, readSignedInPost, ReaderGate, ReaderLoadError, safeLine, type PageHost, type RawLoad, type ReaderCode, type ReaderResult } from '../core/igReader';
import { EMPTY_SESSION, loadSession, saveSession, type IgSessionState } from '../core/igSession';
import { core } from './core';
import { IG_TEST_BUILD } from './igTestBuild';
import { createStartWatchdog, type StartWatchdog } from '../core/igWatchdog';
import { crumb } from './crumbs';

/** The test host override counts only in a development build or in the CI simulator build (never in the published .ipa). */
export function testHostAllowed(): boolean {
  return IG_TEST_BUILD === true || (typeof __DEV__ !== 'undefined' && __DEV__ === true);
}

/** The origin of the pages. A test host works in a development build only (a release build ignores it). */
export function currentOrigin(): string {
  return igOrigin(core.settings.testHost, testHostAllowed());
}

/** True when a navigation target may load in an Instagram web view: Instagram, the test origin, or a blank page. */
export function allowedTarget(url: string): boolean {
  if (url === 'about:blank') return true;
  try {
    const u = new URL(url);
    const o = new URL(currentOrigin());
    if (u.origin === o.origin) return true;
    return u.protocol === 'https:' && isInstagramHost(u.hostname);
  } catch {
    return false;
  }
}

// ---- the session state (a flag and a date; the session itself is in the web view's store) ----

let session: IgSessionState = EMPTY_SESSION;
let sessionLoaded = false;
const listeners = new Set<() => void>();

export const igSession = {
  async load(): Promise<IgSessionState> {
    if (!sessionLoaded) {
      session = await loadSession(core.kv);
      sessionLoaded = true;
    }
    return session;
  },
  get(): IgSessionState {
    return session;
  },
  async set(next: IgSessionState): Promise<void> {
    session = next;
    await saveSession(core.kv, next);
    for (const l of listeners) l();
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useIgSession(): IgSessionState {
  const [s, setS] = useState<IgSessionState>(session);
  useEffect(() => {
    void igSession.load().then(setS);
    return igSession.subscribe(() => setS(igSession.get()));
  }, []);
  return s;
}

// ---- the hidden reader web view ----

interface Job {
  id: number;
  url: string;
  mode: 'post' | 'probe' | 'public';
  /** Round 12: 0 = first web view, 1 = the second try after "no start in 5 s". */
  attempt: number;
  wd?: StartWatchdog;
  done(r: RawLoad): void;
  fail(code: 'timeout' | 'load-error' | 'rate-limited'): void;
}

let nextId = 1;
let current: Job | null = null;
let jobStart = 0;
const queued: Job[] = [];
const hostListeners = new Set<() => void>();
const wake = () => {
  for (const l of hostListeners) l();
};
function advance() {
  current = queued.shift() ?? null;
  jobStart = Date.now();
  wake();
}

/** The page host of the phone: it needs <IgReaderHost /> mounted (App.tsx). */
export const nativePageHost: PageHost = {
  load(url, mode, timeoutMs) {
    return new Promise<RawLoad>((resolve, reject) => {
      const job: Job = {
        id: nextId++,
        url,
        mode,
        attempt: 0,
        done: (r) => finish(() => resolve(r)),
        fail: (c) => finish(() => reject(new ReaderLoadError(c))),
      };
      let ended = false;
      const timer = setTimeout(() => job.fail('timeout'), timeoutMs);
      function finish(f: () => void) {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        if (current === job) advance();
        else {
          const i = queued.indexOf(job);
          if (i >= 0) queued.splice(i, 1);
        }
        f();
      }
      if (!allowedTarget(url)) return job.fail('load-error');
      if (current) queued.push(job);
      else {
        current = job;
        jobStart = Date.now();
        wake();
      }
    });
  },
};

/** Mounted once in App.tsx. A zero-size web view inside the screen tree (iOS loads it there); never visible. */
export function IgReaderHost() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const l = () => setTick((t) => t + 1);
    hostListeners.add(l);
    // cold start: the reader may have asked for a page before this host was mounted; draw it now
    if (current) l();
    return () => {
      hostListeners.delete(l);
    };
  }, []);
  const job = current;
  // Round 12: a hidden web view that gives no "load start" in 5 s is made again, once (covers the public page step, the signed-in step,
  // the sign-in check probe and the Diagnostics button: they all use this host)
  useEffect(() => {
    if (!job) return;
    const wd = createStartWatchdog({
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
      onRetry: () => {
        job.attempt = 1;
        setTick((t) => t + 1);
      },
      log: (l) => crumb(safeLine(l)),
    });
    job.wd = wd;
    wd.start();
    return () => wd.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id]);
  // WARM-UP: two blank hidden web views (one with the persistent store, one without a session) stay mounted, so that the
  // WebKit processes already run when the first real page is needed (the first page load of a process took 2 to 8 s).
  const warm = (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, bottom: 0, width: 1, height: 1, opacity: 0.02 }}>
      <WebView key="warm-persistent" source={{ html: '<html><body></body></html>' }} sharedCookiesEnabled={false} incognito={false} onShouldStartLoadWithRequest={(r) => allowedTarget(r.url)} />
      <WebView key="warm-public" source={{ html: '<html><body></body></html>' }} sharedCookiesEnabled={false} incognito onShouldStartLoadWithRequest={(r) => allowedTarget(r.url)} />
    </View>
  );
  if (!job) return warm;
  const t0 = jobStart;
  const since = () => Math.max(0, Date.now() - t0);
  return (
    <>
    {warm}
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, bottom: 0, width: 1, height: 1, opacity: 0.02 }}>
      <WebView
        key={`${job.id}-${job.attempt}`}
        source={{ uri: job.url }}
        sharedCookiesEnabled={false}
        // the PUBLIC page step uses a web view that holds no sign-in session (a non-persistent data store)
        incognito={job.mode === 'public'}
        javaScriptEnabled
        injectedJavaScript={pageScript(job.mode)}
        onLoadStart={() => {
          job.wd?.markStarted();
          crumb(`reader web view: load start (${job.mode}) +${since()} ms`);
        }}
        onLoadEnd={() => crumb(`reader web view: load end (${job.mode}) +${since()} ms`)}
        onMessage={(e: WebViewMessageEvent): void => {
          crumb(`reader web view: message (${job.mode}) +${since()} ms`);
          job.done({ message: e.nativeEvent.data });
        }}
        onShouldStartLoadWithRequest={(r) => allowedTarget(r.url)}
        onHttpError={(e) => {
          if (e.nativeEvent.statusCode === 429) job.fail('rate-limited');
        }}
        onError={() => job.fail('load-error')}
      />
    </View>
    </>
  );
}

// ---- the entry for the queue (part 2 connects it) ----

const gate = new ReaderGate(() => Date.now());
export const readerGate = gate;
export const forgetShare = (key: string) => {
  gate.forget(`${key}:public`);
  gate.forget(`${key}:signed`);
};

const log = (line: string) => crumb(safeLine(line));

/**
 * Reads ONE post page. step 'public': the public page step, no sign-in needed, in a web view without a session, no extra request.
 * step 'signed': the signed-in step (only with his sign-in). The caller has checked `readerDecision`. One page load per step and share.
 */
export async function readInstagramPost(pageUrl: string, shareKey: string, step: 'public' | 'signed' = 'signed'): Promise<ReaderResult> {
  const s = await igSession.load();
  if (step === 'signed' && !s.signedIn) return { code: 'not-signed-in', items: 0, ms: 0 };
  const key = `${shareKey}:${step}`;
  let blocked = gate.tryStart(key);
  if (blocked && blocked.why === 'wait') {
    await new Promise<void>((r) => setTimeout(r, blocked && blocked.why === 'wait' ? blocked.waitMs : 0));
    blocked = gate.tryStart(key);
  }
  if (blocked) {
    const code: ReaderCode = blocked.why === 'halted' ? (gate.halted as ReaderCode) : 'not-allowed';
    return { code, items: 0, ms: 0 };
  }
  const r = await readSignedInPost(pageUrl, { host: nativePageHost, origin: currentOrigin(), now: () => Date.now(), log }, step === 'public' ? 'public-page' : 'signed-in');
  // the public step never halts the gate (a wall there is the normal case without a sign-in)
  if (step === 'signed') gate.end(r.code);
  else gate.end('done');
  // Only words and numbers are kept. A signed-in step that meets a login page means the session ended.
  const cur = igSession.get();
  const ended = step === 'signed' && r.code === 'session-ended';
  await igSession.set({ signedIn: ended ? false : cur.signedIn, since: ended ? null : cur.since, last: { at: Date.now(), code: r.code, step: r.step ?? null, route: r.route ?? null, items: r.items, ms: r.ms } });
  return r;
}

/** Sign out: remove all web site data natively, then PROVE it with one load of the sign-in page. */
export async function signOutInstagram(): Promise<{ ok: boolean; text: string; cookiesLeft: number | null }> {
  if (!nativeWebSession) return { ok: false, text: 'Sign out is not available in this build.', cookiesLeft: null };
  let left: number | null = null;
  try {
    left = await nativeWebSession.removeAllSiteData();
  } catch {
    log('signout: native removal failed');
  }
  const probe = await probeSignInState({ host: nativePageHost, origin: currentOrigin(), now: () => Date.now(), log });
  gate.resume();
  if (probe === 'login') {
    await igSession.set({ signedIn: false, since: null, last: null });
    return { ok: true, text: 'Signed out. A check load shows the sign-in page, so the session is gone.', cookiesLeft: left };
  }
  await igSession.set({ ...igSession.get(), signedIn: false });
  return { ok: false, text: probe === 'other' ? 'Sign out did not finish: Instagram still treats this phone as signed in. Try again.' : 'Sign out could not be checked. Try again.', cookiesLeft: left };
}

/** After the sign-in view closes: one load proves that the sign-in worked. */
export async function confirmSignedIn(): Promise<boolean> {
  const probe = await probeSignInState({ host: nativePageHost, origin: currentOrigin(), now: () => Date.now(), log });
  if (probe === 'other') {
    await igSession.set({ signedIn: true, since: Date.now(), last: null });
    gate.resume();
    return true;
  }
  return false;
}

export async function webviewCookieCount(): Promise<number | null> {
  try {
    return nativeWebSession ? await nativeWebSession.cookieCount() : null;
  } catch {
    return null;
  }
}
