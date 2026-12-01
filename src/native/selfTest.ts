// "Run self-test" (Diagnostics): proves the download path on the phone with a small picture that lies in the public
// repository. It downloads, moves, checks and hashes the picture, and, when the phone is paired, makes one read-only
// call to the server. It uploads nothing and makes no item.
import { Directory, File, Paths } from 'expo-file-system';

import { nativeBackground } from '../../modules/tearsheet-background';
import { IPHONE_SAFARI_UA } from '../fetchlab/methods';
import { pathVariants } from '../core/paths';
import { nativeFiles } from './adapters';
import { core } from './core';

export const SELFTEST_URL = 'https://raw.githubusercontent.com/studio-edge/tearsheet-collector-ios/d95567d13ccd9f26b251d2efda35b5e20cd34171/assets/selftest.png';
export const SELFTEST_SHA256 = '3a2f42aba7704c78623a04c53bf2548d62635669660fc9e25e2a35e7086ba3ab';
export const SELFTEST_BYTES = 4196;

export interface SelfTestStep {
  step: string;
  ok: boolean;
  detail: string;
  ms: number;
}

export async function runSelfTest(url = SELFTEST_URL): Promise<SelfTestStep[]> {
  const out: SelfTestStep[] = [];
  const t0 = Date.now();
  const add = (step: string, ok: boolean, detail: string, since = t0) => out.push({ step, ok, detail, ms: Date.now() - since });
  const step = async <T>(name: string, fn: () => Promise<T>, show: (v: T) => { ok: boolean; detail: string }) => {
    const s = Date.now();
    try {
      const v = await fn();
      const r = show(v);
      add(name, r.ok, r.detail, s);
      return v;
    } catch (e) {
      add(name, false, 'ERROR ' + String((e as Error)?.message ?? e), s);
      return undefined;
    }
  };

  await step('native module', async () => nativeBackground?.info(), (i) => ({ ok: !!i, detail: i ? `${i.identifier} group=${i.groupId || 'none'}` : 'not linked' }));
  const dir = new Directory(Paths.document, 'selftest');
  await step('folder', async () => {
    if (!dir.exists) dir.create({ intermediates: true });
    return dir.uri;
  }, (u) => ({ ok: true, detail: String(u).replace(/^file:\/\//, '') }));
  const tmp = `${dir.uri.replace(/\/$/, '')}/selftest.download`;
  const dest = `${dir.uri.replace(/\/$/, '')}/selftest.png`;
  const dl = await step('download', () => nativeFiles.download(url, tmp, { 'User-Agent': IPHONE_SAFARI_UA }), (r) => ({
    ok: r.status === 200,
    detail: `HTTP ${r.status}, type ${r.contentType ?? 'none'}${r.detail?.native ? ', native ' + r.detail.native : ''}`,
  }));
  await step('file exists after download', async () => ({ e: await nativeFiles.exists(tmp), n: await nativeFiles.size(tmp).catch(() => -1) }), (v) => ({
    ok: v.e && v.n === SELFTEST_BYTES,
    detail: `exists=${v.e}, ${v.n} bytes (expected ${SELFTEST_BYTES})`,
  }));
  await step('path spellings of the download', async () => {
    const out: string[] = [];
    for (const v of pathVariants(tmp)) out.push(`...${v.slice(-46)}=${await nativeFiles.exists(v).catch(() => 'error')}`);
    return out;
  }, (o) => ({ ok: true, detail: o.join('; ') }));
  if (dl) {
    await step('move', async () => {
      await nativeFiles.move(tmp, dest);
      return nativeFiles.exists(dest);
    }, (e) => ({ ok: e, detail: `target exists=${e}, path ...${dest.slice(-60)}` }));
    await step('sha-256', () => nativeFiles.sha256(dest), (h) => ({ ok: h === SELFTEST_SHA256, detail: h === SELFTEST_SHA256 ? 'equal to the expected value' : `got ${h.slice(0, 16)}...` }));
  }
  await step('clean up', async () => {
    await nativeFiles.remove(tmp).catch(() => undefined);
    await nativeFiles.remove(dest).catch(() => undefined);
    return !new File(dest).exists;
  }, (gone) => ({ ok: gone, detail: gone ? 'test files removed' : 'a test file is left' }));
  const client = core.client();
  if (!client) add('server (read only)', true, 'skipped: the phone is not paired');
  else {
    await step('server me (read only)', () => client.me(), (m) => ({ ok: !!m.phoneId, detail: `person ${m.person?.name ?? '?'}, server time ${m.serverTime}` }));
    await step('server catalog (read only)', () => client.catalog(), (c) => ({ ok: true, detail: c ? `${c.folders.length} folders, ${c.tags.length} tags` : 'no change or none' }));
  }
  return out;
}

export function selfTestText(steps: SelfTestStep[]): string[] {
  return steps.map((s) => `${s.ok ? 'PASS' : 'FAIL'} ${s.step}: ${s.detail} (${s.ms} ms)`);
}
