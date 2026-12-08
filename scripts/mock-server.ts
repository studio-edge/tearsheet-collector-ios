// A small HTTP server for the simulator tests. It speaks the inbox contract (the contract fake of the Jest tests) and it
// also plays "Instagram" and a picture host, so the whole link path can be tested without a real site:
//   node --import tsx scripts/mock-server.ts 47999
// Pairing code: GOODCODE (one use). Not a replacement for the real server.
//
// Pages (the app sends https://www.instagram.com/... requests here when settings.testHost is set):
//   /p/SINGLE1/embed/captioned/  one picture          /p/CAR5/embed/captioned/    carousel of 5 pictures
//   /p/VID302/embed/captioned/   video, address answers 302 and then the file    /p/FLAKY1/embed/captioned/  picture that fails 3 times first
//   /p/SLOW1/embed/captioned/    picture that takes about 25 seconds
// Other routes: /page (generic page with og:image), /pic/<name>.png, /vid/redirect, /vid/clip.mp4,
//   POST /__import-all (the PC imports every ready item), GET /__stats (counts of PUT calls and items).
import { createServer } from 'node:http';

import { FakeServer, MemFiles } from '../__tests__/helpers/fakes';

const port = Number(process.argv[2] ?? 47999);
const fake = new FakeServer();
const mem = new MemFiles();
const up = fake.uploader(mem);
const base = `http://127.0.0.1:${port}`;
const counters: Record<string, number> = {};
const postTimes: number[] = [];
const putTimes: number[] = [];
const hit = (k: string) => (counters[k] = (counters[k] ?? 0) + 1);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
/** A valid PNG whose bytes differ for each name (extra bytes after the picture). */
const pic = (name: string) => Buffer.concat([PNG, Buffer.from(`\n#${name}`)]);
const BIG8 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(16), Buffer.alloc(8_000_000, 5)]);
const MED2 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(16), Buffer.alloc(2_200_000, 4)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(16), Buffer.alloc(300_000, 9)]);

const sidecar = (names: string[]) => ({
  __typename: 'GraphSidecar',
  shortcode: 'CAR5',
  display_url: `${base}/pic/${names[0]}.png`,
  owner: { username: 'example_studio' },
  edge_media_to_caption: { edges: [{ node: { text: 'Sample carousel of five pictures (mock server).' } }] },
  edge_sidecar_to_children: {
    edges: names.map((n) => ({ node: { __typename: 'GraphImage', shortcode: n, display_url: `${base}/pic/${n}.png`, display_resources: [{ src: `${base}/pic/${n}.png`, config_width: 1080, config_height: 1080 }] } })),
  },
});
const embed = (media: unknown) => `<html><body><script>${JSON.stringify({ contextJSON: JSON.stringify({ gql_data: { shortcode_media: media } }) })}</script></body></html>`;
const single = (name: string, who = 'example_creator') => `<html><body>"contextJSON":null <img class="EmbeddedMediaImage" alt="Instagram post shared by &#064;${who}" src="${base}/pic/${name}.png"  /></body></html>`;

const PAGES: Record<string, string> = {
  SINGLE1: single('single1'),
  CAR5: embed(sidecar(['c1', 'c2', 'c3', 'c4', 'c5'])),
  VID302: embed({ __typename: 'GraphVideo', shortcode: 'VID302', display_url: `${base}/pic/cover.png`, video_url: `${base}/vid/redirect`, owner: { username: 'example_reels' } }),
  MED2: embed({ __typename: 'GraphVideo', shortcode: 'MED2', display_url: `${base}/pic/cover.png`, video_url: `${base}/vid/med2.mp4`, owner: { username: 'example_reels' } }),
  BIG8: embed({ __typename: 'GraphVideo', shortcode: 'BIG8', display_url: `${base}/pic/cover.png`, video_url: `${base}/vid/big8.mp4`, owner: { username: 'example_reels' } }),
  GATED1: embed({ __typename: 'GraphVideo', shortcode: 'GATED1', display_url: `${base}/pic/cover.png`, owner: { username: 'example_reels' } }),
  FLAKY1: single('flaky'),
  SLOW1: single('slow'),
  NET1: single('net1'),
  NET2: single('net2'),
  LEG1: single('leg1'),
};

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks);
  const url = `${base}${req.url}`;
  // Round 8: the time of every create call, for the share-flow timing of the UI test
  if (req.method === 'POST' && /\/v1\/phone\/items$/.test((req.url ?? '').split('?')[0])) postTimes.push(Date.now());
  if (req.method === 'PUT' && /\/v1\/phone\/items\//.test(req.url ?? '')) putTimes.push(Date.now());
  const path = (req.url ?? '').split('?')[0];
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k.toLowerCase() === 'authorization' ? 'Authorization' : k] = v;
  const send = (status: number, text: string, extra: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'x-ts-inbox-v': '1', ...extra });
    res.end(text);
  };
  console.log(`${req.method} ${path}`);

  // ---- "Instagram" pages ----
  const m = /^\/p\/([A-Za-z0-9]+)\/embed\/captioned\/?$/.exec(path);
  if (req.method === 'GET' && m) {
    hit('page:' + m[1]);
    const html = PAGES[m[1]];
    if (!html) {
      res.writeHead(404, { 'content-type': 'text/html' });
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(html);
  }
  if (req.method === 'GET' && path === '/page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(`<html><head><title>Link path page</title><meta property="og:image" content="${base}/pic/page.png"></head><body>hello</body></html>`);
  }
  // ---- pictures and video ----
  const p = /^\/pic\/([A-Za-z0-9_-]+)\.png$/.exec(path);
  if (req.method === 'GET' && p) {
    const name = p[1];
    hit('pic:' + name);
    if (name === 'flaky' && counters['pic:flaky'] <= 3) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('flaky: not yet');
    }
    const data = pic(name);
    if (name === 'slow') {
      // about 25 seconds: 25 pieces, one each second
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(data.length + 25) });
      res.write(data);
      for (let i = 0; i < 25; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        res.write(' ');
      }
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(data.length) });
    return res.end(data);
  }
  if (req.method === 'GET' && path === '/vid/redirect') {
    hit('vid:redirect');
    res.writeHead(302, { location: `${base}/vid/clip.mp4` });
    return res.end();
  }
  if (req.method === 'GET' && path === '/vid/clip.mp4') {
    hit('vid:clip');
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(MP4.length) });
    return res.end(MP4);
  }
  if (req.method === 'GET' && path === '/vid/med2.mp4') {
    hit('vid:med2');
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(MED2.length) });
    return res.end(MED2);
  }
  if (req.method === 'GET' && path === '/vid/big8.mp4') {
    hit('vid:big8');
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(BIG8.length) });
    return res.end(BIG8);
  }
  // ---- test controls ----
  if (req.method === 'POST' && path === '/__import-all') {
    let n = 0;
    for (const [id, it] of fake.items) if (it.status === 'ready') (fake.libraryImport(id, 'Imported ' + id.slice(0, 4)), n++);
    return send(200, JSON.stringify({ imported: n }));
  }
  if (req.method === 'GET' && path === '/__stats') {
    const puts = fake.calls.filter((c) => c.startsWith('PUT')).length;
    const items = [...fake.items.values()].map((it) => ({ name: it.meta?.name, kind: it.meta?.kind, size: it.meta?.size, status: it.status, group: it.meta?.group?.key, index: it.meta?.group?.index, count: it.meta?.group?.count }));
    return send(200, JSON.stringify({ puts, counters, items, posts: postTimes, putsAt: putTimes }));
  }
  // ---- the inbox contract ----
  const part = /\/file\/parts\/(\d+)$/.exec(path);
  if (req.method === 'PUT' && part) {
    hit('partstart:' + part[1]);
    if (part[1] === '2') await new Promise((r) => setTimeout(r, 8000)); // time to end the app in the middle of an upload
  }
  if (req.method === 'PUT') {
    const key = `/tmp/${Math.random()}`;
    mem.put(key, new Uint8Array(body));
    const r = await up.put(url, key, headers);
    mem.files.delete(key);
    return send(r.status, r.body);
  }
  // round 13 (tests only): a file over the (test) limit is refused like the real inbox does (413 TOO_LARGE); the create call of the last
  // slide of PUBGR6D comes after 6 s (the last file is handed over late)
  if (req.method === 'POST' && /\/v1\/phone\/items$/.test(path) && body.length) {
    try {
      const meta = JSON.parse(body.toString('utf8'));
      const nm = String(meta.name ?? '');
      if (nm.includes('PUBCAP2') && Number(meta.size ?? 0) > 2_000_000) {
        hit('toolarge');
        return send(413, JSON.stringify({ error: { code: 'TOO_LARGE', message: 'This file is over 200 MB.' } }));
      }
      if (nm.includes('PUBGR6D') && nm.includes('6 of 6')) await new Promise((r) => setTimeout(r, 6000));
    } catch {
      /* not JSON */
    }
  }
  const r = await fake.fetch(url, { method: req.method, headers, body: body.length ? body.toString('utf8') : undefined });
  send(r.status, await r.text(), r.headers.get('etag') ? { etag: r.headers.get('etag') as string } : {});
}).listen(port, '127.0.0.1', () => console.log(`mock inbox server on ${port}, token ${fake.token.slice(0, 8)}...`));
