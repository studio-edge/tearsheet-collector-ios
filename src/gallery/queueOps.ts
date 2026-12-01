// Connects the gallery store to the work queue and the server. Pure code (the queue, the client and the
// file port are passed in).
import { ApiError, type InboxClient } from '../core/client';
import type { Queue } from '../core/queue';
import type { ItemMeta, QueueItem } from '../core/types';
import type { GalleryOps } from './store';
import type { EditPatch, EditResult } from './types';

export interface QueueOpsEnv {
  queue: Pick<Queue, 'items' | 'add' | 'remove'>;
  client(): InboxClient | null;
  files: { remove(path: string): Promise<void> };
}

function applyToItem(it: QueueItem, p: EditPatch) {
  const d = it.details;
  if ('folderId' in p) d.folderId = p.folderId ?? null;
  if ('folderPath' in p) d.folderPath = p.folderPath ?? null;
  if (p.tags) d.tags = [...p.tags];
  if (typeof p.rating === 'number') d.rating = p.rating;
  if (typeof p.notes === 'string') d.notes = p.notes;
  const m = it.meta;
  if (!m) return;
  if ('folderId' in p) {
    if (p.folderId) m.folderId = p.folderId;
    else delete m.folderId;
  }
  if ('folderPath' in p) {
    if (p.folderPath?.length) m.folderPath = p.folderPath;
    else delete m.folderPath;
  }
  if (p.tags) {
    if (p.tags.length) m.tags = p.tags.slice(0, 100);
    else delete m.tags;
  }
  if (typeof p.rating === 'number') {
    if (p.rating > 0) m.rating = Math.min(5, Math.round(p.rating));
    else delete m.rating;
  }
  if (typeof p.notes === 'string') {
    if (p.notes.trim()) m.notes = p.notes.trim();
    else delete m.notes;
  }
}

/** The server replaces the whole field: send the value of the meta (it is already changed). */
function serverFields(p: EditPatch, m?: ItemMeta): Parameters<InboxClient['patchItem']>[1] {
  const f: Parameters<InboxClient['patchItem']>[1] = {};
  if ('folderId' in p) f.folderId = m?.folderId ?? null;
  if ('folderPath' in p) f.folderPath = m?.folderPath ?? null;
  if (p.tags) f.tags = m?.tags ?? [];
  if (typeof p.rating === 'number') f.rating = m?.rating ?? 0;
  if (typeof p.notes === 'string') f.notes = m?.notes ?? '';
  return f;
}

export function makeQueueOps(env: QueueOpsEnv): GalleryOps {
  return {
    async applyEdit(id: string, patch: EditPatch): Promise<EditResult> {
      const it = env.queue.items.find((i) => i.id === id);
      if (!it) return 'missing';
      // After the PC added it, the contract has no route: the edit stays on the phone (open item O8).
      if (it.status === 'done') return 'phone-only';
      applyToItem(it, patch);
      await env.queue.add([]); // saves the queue
      if (it.phase === 'new' || it.phase === 'prepared') return 'pending'; // the create call carries it; a patch follows once created
      const client = env.client();
      if (!client) return 'pending';
      try {
        await client.patchItem(id, serverFields(patch, it.meta));
        return 'sent';
      } catch (e) {
        if (e instanceof ApiError) {
          if (e.code === 'ITEM_LOCKED' || e.status === 409 || e.status === 404) return 'phone-only';
          return 'pending';
        }
        return 'pending';
      }
    },
    async removeItem(id: string): Promise<void> {
      const it = env.queue.items.find((i) => i.id === id);
      const paths = it ? [it.localPath, it.source.type === 'file' ? it.source.path : undefined, it.recordDir] : [];
      await env.queue.remove(id);
      for (const p of paths) if (p) await env.files.remove(p).catch(() => undefined);
    },
  };
}
