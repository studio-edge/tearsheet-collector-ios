// Takes links out of pasted text. Pure code.

const ZERO_WIDTH = /[​-‍⁠﻿]/g;
// A link starts with http(s)://, www., or a known site name. It ends at a space or a quote or a bracket.
const KNOWN = '(?:[a-z0-9-]+\\.)?(?:instagram\\.com|youtube\\.com|youtu\\.be|vimeo\\.com|pinterest\\.[a-z.]+|pin\\.it|are\\.na|behance\\.net|tiktok\\.com|dribbble\\.com|x\\.com|twitter\\.com|flickr\\.com|artstation\\.com)';
const CANDIDATE = new RegExp(`(?:https?:\\/\\/|www\\.|\\b${KNOWN}\\/)[^\\s<>"'\`\\u201C\\u201D\\u2018\\u2019\\u00AB\\u00BB]+`, 'gi');

const TRACKING = /^(utm_[a-z]+|fbclid|gclid|igsh|igshid|si|feature|ref|ref_src|mc_cid|mc_eid)$/i;

function stripEnd(u: string): string {
  let s = u;
  for (let guard = 0; guard < 20; guard++) {
    const last = s[s.length - 1];
    if (!last) break;
    if (/[.,;:!?…*_\]}>。]/.test(last)) {
      s = s.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const open = (s.match(/\(/g) ?? []).length;
      const close = (s.match(/\)/g) ?? []).length;
      if (close > open) {
        s = s.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return s;
}

export interface ParsedLink {
  url: string;
  /** Same address for the same page: used to join doubles. */
  key: string;
}

export interface ParseResult {
  links: ParsedLink[];
  /** How many repeats were joined. */
  doubles: number;
  /** Pieces that looked like links but were not valid. */
  invalid: string[];
}

export function normalizeKey(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url.toLowerCase();
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  const isIg = host === 'instagram.com';
  const params = [...u.searchParams.entries()].filter(([k]) => !isIg && !TRACKING.test(k)).sort(([a], [b]) => a.localeCompare(b));
  const query = params.length ? '?' + params.map(([k, v]) => `${k}=${v}`).join('&') : '';
  let path = u.pathname.replace(/\/{2,}/g, '/');
  if (path.length > 1) path = path.replace(/\/+$/, '');
  // Instagram: /<user>/p/<code> and /p/<code> are the same post.
  if (isIg) {
    const m = /\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/.exec(path);
    if (m) path = `/${m[1] === 'reels' ? 'reel' : m[1]}/${m[2]}`;
  }
  return `${host}${path}${query}`;
}

/** Links from one line each, or from free text (also text with words, brackets, quotes, markdown). */
export function parseLinks(text: string): ParseResult {
  const clean = (text ?? '').replace(ZERO_WIDTH, '');
  const out: ParsedLink[] = [];
  const seen = new Set<string>();
  const invalid: string[] = [];
  let doubles = 0;
  for (const m of clean.matchAll(CANDIDATE)) {
    let raw = stripEnd(m[0]);
    // a link that touches the next link without a space: "https://a.comhttps://b.com"
    const glue = raw.search(/.(?=https?:\/\/)/);
    const parts = glue > 0 ? raw.split(/(?=https?:\/\/)/) : [raw];
    for (let p of parts) {
      p = stripEnd(p);
      if (!/^https?:\/\//i.test(p)) p = 'https://' + p;
      let u: URL;
      try {
        u = new URL(p);
      } catch {
        invalid.push(p);
        continue;
      }
      if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.') || u.hostname.length < 4) {
        invalid.push(p);
        continue;
      }
      const url = u.toString();
      const key = normalizeKey(url);
      if (seen.has(key)) {
        doubles++;
        continue;
      }
      seen.add(key);
      out.push({ url, key });
    }
  }
  return { links: out, doubles, invalid };
}
