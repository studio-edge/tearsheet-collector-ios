// A fake web view for the Jest tests of the signed-in reader. It plays what WKWebView does: a cookie jar (HttpOnly cookies
// that the page script cannot see), redirects, and the page script run inside a fake page (vm) with the page's own
// `document.cookie` (non-HttpOnly cookies only), `location`, `fetch` (same origin, with the jar) and `window.ReactNativeWebView`.
import http from 'node:http';
import vm from 'node:vm';

import { pageScript } from '../../src/core/igInject';
import { ReaderLoadError, type PageHost, type RawLoad } from '../../src/core/igReader';

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export function httpRequest(url: string, method: string, headers: Record<string, string>): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

interface Cookie {
  name: string;
  value: string;
  httpOnly: boolean;
}

export class MockWebHost implements PageHost {
  jar = new Map<string, Cookie>();
  /** Every address that the host loaded (for "one load" and "no other host" checks). */
  loads: string[] = [];
  /** The headers of every request that the page script made through fetch. */
  scriptRequests: { url: string; headers: Record<string, string> }[] = [];
  /** The pages that were loaded in the session-less (public) mode. */
  publicLoads: string[] = [];
  /** Every message that the page script posted. */
  messages: string[] = [];
  /** Simulated time: the page script waits 2 s before its one request; the fake clock runs 100x faster. */
  constructor(public origin: string, private scriptOverride?: (mode: 'post' | 'probe' | 'public') => string) {}

  private cookieHeader(): string {
    return [...this.jar.values()].map((c) => `${c.name}=${c.value}`).join('; ');
  }
  private take(setCookie: string[] | undefined) {
    for (const sc of setCookie ?? []) {
      const [pair, ...attrs] = sc.split(';');
      const i = pair.indexOf('=');
      this.jar.set(pair.slice(0, i).trim(), { name: pair.slice(0, i).trim(), value: pair.slice(i + 1), httpOnly: attrs.some((a) => /httponly/i.test(a)) });
    }
  }

  /** Types the (fake) credentials on the mock sign-in page: a POST that the mock accepts. */
  async signIn(): Promise<void> {
    const r = await httpRequest(`${this.origin}/accounts/login/`, 'POST', { 'Content-Length': '0', cookie: this.cookieHeader() });
    this.take(r.headers['set-cookie']);
  }
  /** What the native removal does: every cookie goes. */
  clearAll(): void {
    this.jar.clear();
  }

  private async get(url: string): Promise<{ finalUrl: string; reply: Reply }> {
    let cur = url;
    for (let i = 0; i < 6; i++) {
      this.loads.push(cur);
      const reply = await httpRequest(cur, 'GET', { cookie: this.cookieHeader() });
      this.take(reply.headers['set-cookie']);
      if (reply.status >= 300 && reply.status < 400 && reply.headers.location) {
        cur = new URL(reply.headers.location, cur).toString();
        continue;
      }
      return { finalUrl: cur, reply };
    }
    throw new ReaderLoadError('load-error');
  }

  /** Mode 'public' = a web view without any session (incognito): an empty jar, nothing is kept. */
  async load(url: string, mode: 'post' | 'probe' | 'public', timeoutMs: number): Promise<RawLoad> {
    void timeoutMs;
    const realJar = this.jar;
    if (mode === 'public') {
      this.jar = new Map();
      this.publicLoads.push(url);
    }
    try {
      return await this.loadIn(url, mode);
    } finally {
      this.jar = realJar;
    }
  }

  private async loadIn(url: string, mode: 'post' | 'probe' | 'public'): Promise<RawLoad> {
    const { finalUrl, reply } = await this.get(url);
    if (reply.status === 429) throw new ReaderLoadError('rate-limited');
    const u = new URL(finalUrl);
    const blocks = [...reply.body.matchAll(/<script type="application\/json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const posted: string[] = [];
    const self = this;
    let clock = 1_000_000;
    const sandbox: Record<string, unknown> = {
      window: { ReactNativeWebView: { postMessage: (t: string) => posted.push(t) }, __IG_MODE: undefined },
      document: {
        readyState: 'complete',
        querySelectorAll: (sel: string) => {
          if (sel === 'meta') return [...reply.body.matchAll(/<meta property="([^"]*)" content="([^"]*)">/g)].map((m) => ({ getAttribute: (n: string) => (n === 'property' ? m[1] : n === 'content' ? m[2] : null) }));
          if (sel === 'video') return [...reply.body.matchAll(/<video src="([^"]*)"/g)].map((m) => ({ getAttribute: (n: string) => (n === 'src' ? m[1] : null) }));
          return blocks.map((t) => ({ textContent: t }));
        },
        // The page script sees only the cookies that are not HttpOnly.
        get cookie() {
          return [...self.jar.values()].filter((c) => !c.httpOnly).map((c) => `${c.name}=${c.value}`).join('; ');
        },
      },
      location: { href: finalUrl, pathname: u.pathname, origin: u.origin },
      URL,
      Date: { now: () => (clock += 600) },
      fetch: async (path: string, init: { headers?: Record<string, string> }) => {
        const abs = new URL(path, finalUrl).toString();
        self.scriptRequests.push({ url: abs, headers: { ...(init?.headers ?? {}) } });
        const r = await httpRequest(abs, 'GET', { ...(init?.headers ?? {}), cookie: self.cookieHeader() });
        return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => r.body };
      },
      setInterval: (f: () => void, ms: number) => setInterval(f, Math.min(ms, 10)),
      clearInterval,
    };
    const ctx = vm.createContext(sandbox);
    (sandbox.window as Record<string, unknown>).__IG_MODE = undefined;
    vm.runInContext(this.scriptOverride ? this.scriptOverride(mode) : pageScript(mode), ctx);
    // wait for the one message
    for (let i = 0; i < 400 && posted.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    if (posted.length === 0) throw new ReaderLoadError('timeout');
    this.messages.push(...posted);
    return { message: posted[0] };
  }
}
