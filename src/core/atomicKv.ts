// Key-value store with safe writes (F3). Pure TypeScript: the file system is a port.
// Write order: temp file -> main file becomes .bak -> temp file becomes main. A kill at any point leaves
// either the old main, or a .bak plus a complete temp, or the new main. A read that finds no main file, or a main
// file that does not parse, uses the .bak. A value that parses in no copy is reported, never replaced by an empty list.
import type { KV } from './queue';

export interface AtomicFs {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  write(path: string, text: string): Promise<void>;
  /** Moves `from` to `to`; `to` is replaced when it exists. */
  move(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
}

function valid(text: string): boolean {
  if (text === '') return true; // some keys store an empty text on purpose
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export class AtomicKV implements KV {
  /** Called when a main file could not be read and the .bak was used (or none was good). */
  onRecover?: (key: string, usedBackup: boolean) => void;
  /** Called when the safe write failed and the plain write was used. */
  onError?: (key: string, e: unknown) => void;

  constructor(private fs: AtomicFs, private pathOf: (key: string) => string) {}

  async get(key: string): Promise<string | null> {
    const main = this.pathOf(key);
    const bak = main + '.bak';
    const tmp = main + '.tmp';
    if (await this.fs.exists(main)) {
      const text = await this.fs.read(main);
      if (valid(text)) return text;
      this.onRecover?.(key, await this.fs.exists(bak));
    }
    // A kill between "main becomes .bak" and "temp becomes main": the temp file is complete when it parses.
    if (await this.fs.exists(tmp)) {
      try {
        const text = await this.fs.read(tmp);
        if (text !== '' && valid(text)) return text;
      } catch {
        /* ignore, use the .bak */
      }
    }
    if (await this.fs.exists(bak)) {
      const text = await this.fs.read(bak);
      if (valid(text)) return text;
    }
    return null;
  }

  async set(key: string, value: string): Promise<void> {
    const main = this.pathOf(key);
    const bak = main + '.bak';
    const tmp = main + '.tmp';
    try {
      await this.fs.write(tmp, value);
      if (await this.fs.exists(main)) {
        const old = await this.fs.read(main);
        // Keep the last good copy: a main file that does not parse never becomes the .bak.
        if (valid(old)) await this.fs.move(main, bak);
        else await this.fs.remove(main);
      }
      await this.fs.move(tmp, main);
    } catch (e) {
      // The safe way failed (a file system error). The state must still be saved: write the main file in place.
      this.onError?.(key, e);
      await this.fs.write(main, value);
    }
  }
}
