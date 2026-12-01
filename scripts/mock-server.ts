// A small HTTP wrapper around the contract fake of the Jest tests. Lets scripts/contract-phone.mjs be tried
// without the real server:   node --import tsx scripts/mock-server.ts 47999
// Pairing code: GOODCODE (one use).  Not a replacement for the real server (the M1 server is the reference).
import { createServer } from 'node:http';

import { FakeServer, MemFiles } from '../__tests__/helpers/fakes';

const port = Number(process.argv[2] ?? 47999);
const fake = new FakeServer();
const mem = new MemFiles();
const up = fake.uploader(mem);

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = Buffer.concat(chunks);
  const url = `http://127.0.0.1:${port}${req.url}`;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k.toLowerCase() === 'authorization' ? 'Authorization' : k] = v;
  const send = (status: number, text: string, extra: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'x-ts-inbox-v': '1', ...extra });
    res.end(text);
  };
  // Link path test (no Instagram): a page with a title and og:image, the picture, and a switch that makes the PC import all.
  if (req.method === 'GET' && req.url === '/page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(`<html><head><title>Link path page</title><meta property="og:image" content="http://127.0.0.1:${port}/pic.png"></head><body>hello</body></html>`);
  }
  if (req.method === 'GET' && req.url === '/pic.png') {
    res.writeHead(200, { 'content-type': 'image/png' });
    return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  }
  if (req.method === 'POST' && req.url === '/__import-all') {
    let n = 0;
    for (const [id, it] of fake.items) if (it.status === 'ready') (fake.libraryImport(id, 'Imported ' + id.slice(0, 4)), n++);
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ imported: n }));
  }
  if (req.method === 'PUT') {
    const key = `/tmp/${Math.random()}`;
    mem.put(key, new Uint8Array(body));
    const r = await up.put(url, key, headers);
    mem.files.delete(key);
    return send(r.status, r.body);
  }
  const r = await fake.fetch(url, { method: req.method, headers, body: body.length ? body.toString('utf8') : undefined });
  send(r.status, await r.text(), r.headers.get('etag') ? { etag: r.headers.get('etag') as string } : {});
}).listen(port, '127.0.0.1', () => console.log(`mock inbox server on ${port}, token ${fake.token.slice(0, 8)}...`));
