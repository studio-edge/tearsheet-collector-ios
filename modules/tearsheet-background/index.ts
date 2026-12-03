// JavaScript side of the local native module "TearsheetBackground" (Swift: ios/TSBackground.swift).
// Null when the module is not linked (Jest, a build without it).
import { requireOptionalNativeModule } from 'expo';

import type { BgPort } from '../../src/core/transfer';

export interface TearsheetBackgroundNative {
  start(kind: string, key: string, url: string, path: string, headers: Record<string, string>): Promise<void>;
  getResult(key: string): Promise<string | null>;
  listResults(): Promise<string[]>;
  consume(key: string): Promise<void>;
  cancel(key: string): Promise<void>;
  writeAuth(text: string): Promise<boolean>;
  clearAuth(): Promise<void>;
  excludeFromBackup(path: string): Promise<void>;
  moveFile(source: string, dest: string): Promise<void>;
  sliceFile(source: string, offset: number, length: number, dest: string): Promise<void>;
  groupReport(): Promise<string>;
  releaseBackground(): Promise<void>;
  /** Round 9 */
  beginBackgroundTask(name: string): Promise<number>;
  endBackgroundTask(id: number): Promise<void>;
  log(text: string): Promise<void>;
  returnToApp(bundleId: string, method: string): Promise<string>;
  returnProbe(): Promise<string>;
  info(): { groupId: string; groupPath: string; identifier: string };
  addListener(name: 'onResult', cb: (e: { json: string }) => void): { remove(): void };
}

export const nativeBackground: TearsheetBackgroundNative | null = requireOptionalNativeModule<TearsheetBackgroundNative>('TearsheetBackground');

export const nativePort: BgPort | null = nativeBackground
  ? {
      start: (kind, key, url, path, headers) => nativeBackground.start(kind, key, url, path, headers),
      getResult: (key) => nativeBackground.getResult(key),
      consume: (key) => nativeBackground.consume(key),
      subscribe: (cb) => {
        const sub = nativeBackground.addListener('onResult', (e) => cb(e.json));
        return () => sub.remove();
      },
    }
  : null;
