// The gallery, the Import Center and the imports on the phone. Wires the pure code to the app core.
import { Directory, File, Paths } from 'expo-file-system';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

import { GalleryStore } from '../gallery/store';
import { makeQueueOps } from '../gallery/queueOps';
import { importPicked, reportText, type ImportReport, type MediaPicker, type Picked } from '../imports/importFlow';
import { LinkCenter } from '../imports/linkCenter';
import type { Catalog, Details } from '../core/types';
import { nativeFiles } from './adapters';
import { core, uuid4 } from './core';
import { nativePicker } from './pickers';
import { makeThumb, thumbDir } from './thumbs';
import { readClipboardText } from './views';

const mediaDir = () => new Directory(Paths.document, 'media').uri.replace(/\/$/, '');

class GalleryCore {
  private picker: MediaPicker = nativePicker;
  private ready = false;
  private syncing = false;
  private again = false;

  store = new GalleryStore({
    kv: core.kv,
    files: { remove: (p) => nativeFiles.remove(p) },
    thumbs: {
      make: (path, kind) => makeThumb(path, kind, `${uuid4()}.jpg`),
      existing: async (id) => {
        const f = new File(thumbDir().uri, `${id}.jpg`);
        return f.exists ? f.uri : null;
      },
    },
    ops: makeQueueOps({ queue: core.queue, client: () => core.client(), files: { remove: (p) => nativeFiles.remove(p) } }),
  });

  links = new LinkCenter({ kv: core.kv, queue: core.queue, uuid: uuid4, now: () => Date.now() });

  /** Call after `core.init()` (the queue is loaded then). */
  async init(): Promise<void> {
    if (this.ready) return;
    await core.init(); // F2: the queue is read before the gallery looks at it
    await this.store.load();
    await this.links.load();
    this.ready = true;
    core.subscribe(() => void this.sync());
    await this.sync();
  }

  /** Brings the gallery in line with the queue. Calls that overlap are joined. */
  async sync(): Promise<void> {
    if (!this.ready) return;
    if (this.syncing) {
      this.again = true;
      return;
    }
    this.syncing = true;
    try {
      do {
        this.again = false;
        await this.store.syncFromQueue(core.queue.items, { loaded: core.loaded });
      } while (this.again);
    } finally {
      this.syncing = false;
    }
  }

  catalog(): Catalog | null {
    return core.catalog;
  }

  async clipboardText(): Promise<string> {
    return readClipboardText();
  }

  private importEnv() {
    return {
      queue: core.queue,
      files: {
        copy: async (from: string, to: string) => {
          const dest = new File(to);
          if (dest.exists) dest.delete();
          await new File(from).copy(dest);
        },
        mkdirs: nativeFiles.mkdirs,
        remove: nativeFiles.remove,
      },
      mediaDir: mediaDir(),
      uuid: uuid4,
    };
  }

  async pick(kind: 'photos' | 'files'): Promise<Picked[]> {
    return kind === 'photos' ? this.picker.pickPhotos() : this.picker.pickFiles();
  }

  /** Puts picked files in the queue and starts a send round. */
  async importPicked(picked: Picked[], details: Details, source: 'photos' | 'files'): Promise<{ report: ImportReport; text: string }> {
    const report = await importPicked(this.importEnv(), picked, details, source);
    await this.sync();
    void core.tick();
    return { report, text: reportText(report) };
  }

  async addLinks(text: string, details: Details) {
    const r = await this.links.addText(text, details);
    await this.sync();
    void core.tick();
    return r;
  }
}

export const gallery = new GalleryCore();
