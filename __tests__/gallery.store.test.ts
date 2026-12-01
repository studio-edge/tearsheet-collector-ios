import { GalleryStore, PHONE_ONLY_NOTE } from '../src/gallery/store';
import { makeQueueOps } from '../src/gallery/queueOps';
import { Queue } from '../src/core/queue';
import { embedUrl, fixture, world, type World } from './helpers/world';

async function addFile(w: World, p: string, details = {}, name = 'IMG_1.jpg', itemSource: 'share' | 'photos' | 'files' = 'photos') {
  w.files.put(p, 'bytes of ' + p);
  const [it] = await w.q.add([{ source: { type: 'file', path: p, originalName: name }, details, itemSource }]);
  return it;
}

describe('gallery store from the queue', () => {
  it('makes a record for each queue item and follows the state to "in the library since"', async () => {
    const w = world();
    const it = await addFile(w, '/app/media/a.jpg', { tags: ['Halftone'], rating: 4, notes: 'n', folderId: 'f1', folderPath: ['Refs', 'Type'] });
    expect(await w.store.syncFromQueue(w.q.items)).toBeGreaterThan(0);
    let r = w.store.get(it.id)!;
    expect(r.state).toBe('waiting');
    expect(r.tags).toEqual(['Halftone']);
    expect(r.rating).toBe(4);
    expect(r.folderPath).toEqual(['Refs', 'Type']);
    expect(w.thumbsMade).toEqual(['/app/media/a.jpg']);
    expect(r.thumbPath).toBe('/thumbs/1.jpg');

    await w.q.run();
    await w.store.syncFromQueue(w.q.items);
    r = w.store.get(it.id)!;
    expect(r.state).toBe('waiting'); // uploaded, waiting for the PC
    expect(r.stateText).toMatch(/Waiting for the PC/);

    w.server.libraryImport(it.id, 'IMG 1');
    await w.q.refreshStatus();
    await w.store.syncFromQueue(w.q.items);
    r = w.store.get(it.id)!;
    expect(r.state).toBe('in-library');
    expect(r.stateText).toMatch(/In the library since .* \(IMG 1\)/);
    expect(r.mediaGone).toBe(true); // the phone removed its copy; the thumbnail stays
    expect(r.thumbPath).toBe('/thumbs/1.jpg');
    expect(w.thumbsMade).toHaveLength(1); // no second thumbnail
  });

  it('shows "uploading" while the bytes go and "failed" for an item that needs attention', async () => {
    const w = world();
    const it = await addFile(w, '/app/media/a.jpg');
    w.server.sizeLimit = 2;
    await w.q.run();
    await w.store.syncFromQueue(w.q.items);
    expect(w.store.get(it.id)!.state).toBe('failed');
    expect(w.store.get(it.id)!.reason).toMatch(/too large/);
    expect(w.store.query({ state: 'failed' })).toHaveLength(1);
    // created phase = uploading
    const w2 = world();
    const it2 = await addFile(w2, '/app/media/b.jpg');
    w2.server.failNext = { status: 503, count: 99, match: /file$/ };
    await w2.q.run();
    await w2.store.syncFromQueue(w2.q.items);
    expect(w2.q.items[0].phase).toBe('created');
    expect(w2.store.get(it2.id)!.state).toBe('uploading');
  });

  it('the store survives a restart and keeps records of items that are in the library', async () => {
    const w = world();
    const it = await addFile(w, '/app/media/a.jpg');
    await w.q.run();
    w.server.libraryImport(it.id, 'Done one');
    await w.q.refreshStatus();
    await w.store.syncFromQueue(w.q.items);
    const s2 = new GalleryStore({ kv: w.kv, files: { remove: async () => {} }, thumbs: { make: async () => null }, ops: { applyEdit: async () => 'sent', removeItem: async () => {} } });
    await s2.load();
    expect(s2.records).toHaveLength(1);
    expect(s2.get(it.id)!.state).toBe('in-library');
    // the queue forgets finished items later: the record stays
    await s2.syncFromQueue([], { loaded: true });
    expect(s2.records).toHaveLength(1);
    // an empty queue before it is loaded must not clear anything
    await s2.syncFromQueue([], { loaded: false });
    expect(s2.records).toHaveLength(1);
  });

  it('a carousel from a link is many records of one group, one tile', async () => {
    const w = world();
    w.webPages.set(embedUrl('CAR123'), { status: 200, body: fixture('embed-carousel.html') });
    await w.q.add([{ source: { type: 'link', url: 'https://www.instagram.com/p/CAR123/' }, details: { tags: ['T'] }, itemSource: 'import-center' }]);
    await w.q.run();
    await w.store.syncFromQueue(w.q.items);
    const tiles = w.store.query({});
    expect(tiles).toHaveLength(1);
    expect(tiles[0].count).toBe(w.q.items.length);
    expect(tiles[0].count).toBeGreaterThan(1);
    expect(tiles[0].records.map((r) => r.group!.index)).toEqual(tiles[0].records.map((_, i) => i + 1));
    expect(w.store.index().members(tiles[0].cover.group!.key)).toHaveLength(tiles[0].count);
  });
});

describe('edits', () => {
  it('before the item is created on the server: the create call carries the edit, a patch follows later', async () => {
    const w = world();
    const it = await addFile(w, '/app/media/a.jpg', { tags: ['Old'] });
    await w.store.syncFromQueue(w.q.items);
    const res = await w.store.edit(it.id, { tags: ['New', 'Second'], rating: 3, notes: 'hello', folderId: 'f9', folderPath: ['Work', 'Client A'] });
    expect(res).toBe('pending');
    expect(w.store.get(it.id)!.tags).toEqual(['New', 'Second']);
    expect(w.store.get(it.id)!.pendingPatch).toBeTruthy();
    expect(w.q.items[0].details.tags).toEqual(['New', 'Second']); // the queue item changed
    await w.q.run();
    // the server has the new values from the create call
    const srv = [...w.server.items.values()][0];
    expect(srv.meta.tags).toEqual(['New', 'Second']);
    expect(srv.meta.rating).toBe(3);
    expect(srv.meta.notes).toBe('hello');
    expect(srv.meta.folderId).toBe('f9');
    // the next sync sends the remembered patch once (harmless repeat) and clears it
    await w.store.syncFromQueue(w.q.items);
    expect(w.store.get(it.id)!.pendingPatch).toBeNull();
    expect(w.server.patches).toHaveLength(1);
  });

  it('while uploaded (waiting for the PC): the server gets a PATCH at once', async () => {
    const w = world();
    const it = await addFile(w, '/app/media/a.jpg', { tags: ['Old'] });
    await w.q.run();
    await w.store.syncFromQueue(w.q.items);
    const res = await w.store.edit(it.id, { tags: ['Fresh'], rating: 5 });
    expect(res).toBe('sent');
    expect(w.server.patches).toEqual([{ id: it.id, body: { tags: ['Fresh'], rating: 5 } }]);
    expect([...w.server.items.values()][0].meta.tags).toEqual(['Fresh']);
    expect(w.store.get(it.id)!.editNote).toBeNull();
  });

  it('a lost connection keeps the edit and sends it later', async () => {
    const w = world();
    const it = await addFile(w, '/app/media/a.jpg');
    await w.q.run();
    await w.store.syncFromQueue(w.q.items);
    w.server.online = false;
    expect(await w.store.edit(it.id, { notes: 'later' })).toBe('pending');
    expect(w.store.get(it.id)!.pendingPatch).toEqual({ notes: 'later' });
    w.server.online = true;
    await w.store.syncFromQueue(w.q.items);
    expect(w.store.get(it.id)!.pendingPatch).toBeNull();
    expect([...w.server.items.values()][0].meta.notes).toBe('later');
  });

  it('after the PC claimed it (ITEM_LOCKED) or added it, the edit stays on the phone and the screen says so', async () => {
    const w = world();
    const it = await addFile(w, '/app/media/a.jpg');
    await w.q.run();
    await w.store.syncFromQueue(w.q.items);
    w.server.claim(it.id);
    expect(await w.store.edit(it.id, { tags: ['X'] })).toBe('phone-only');
    expect(w.store.get(it.id)!.editNote).toBe(PHONE_ONLY_NOTE);
    expect(w.store.get(it.id)!.tags).toEqual(['X']); // the phone copy changed

    w.server.libraryImport(it.id, 'Lib');
    await w.q.refreshStatus();
    await w.store.syncFromQueue(w.q.items);
    expect(w.store.get(it.id)!.state).toBe('in-library');
    const calls = w.server.calls.length;
    expect(await w.store.edit(it.id, { rating: 2 })).toBe('phone-only');
    expect(w.server.calls.length).toBe(calls); // no request for an item that is in the library
    expect(w.store.get(it.id)!.rating).toBe(2);
    expect(w.store.get(it.id)!.editNote).toBe(PHONE_ONLY_NOTE);
    // a later sync does not lose the phone edit
    await w.store.syncFromQueue(w.q.items);
    expect(w.store.get(it.id)!.rating).toBe(2);
    expect(w.store.get(it.id)!.userEdited).toBe(true);
  });

  it('many items at once: folder, added tags (kept per item) and stars', async () => {
    const w = world();
    const a = await addFile(w, '/app/media/a.jpg', { tags: ['One'] }, 'A.jpg');
    const b = await addFile(w, '/app/media/b.jpg', { tags: ['two'] }, 'B.jpg');
    const c = await addFile(w, '/app/media/c.jpg', {}, 'C.jpg');
    await w.q.run();
    await w.store.syncFromQueue(w.q.items);
    w.server.libraryImport(c.id, 'C');
    await w.q.refreshStatus();
    await w.store.syncFromQueue(w.q.items);
    const ids = [a.id, b.id, c.id];
    const r1 = await w.store.editMany(ids, { addTags: ['Two', 'New'] });
    expect(r1).toEqual({ sent: 2, pending: 0, phoneOnly: 1 });
    expect(w.store.get(a.id)!.tags).toEqual(['One', 'Two', 'New']);
    expect(w.store.get(b.id)!.tags).toEqual(['two', 'New']); // "Two" is "two": no double
    expect(w.store.get(c.id)!.tags).toEqual(['Two', 'New']);
    await w.store.editMany(ids, { folder: { folderId: 'f1', folderPath: ['Refs'] }, rating: 4 });
    for (const id of ids) {
      expect(w.store.get(id)!.folderPath).toEqual(['Refs']);
      expect(w.store.get(id)!.rating).toBe(4);
    }
    expect(w.store.query({ folder: 'Refs', minStars: 4 }).flatMap((t) => t.records)).toHaveLength(3);
    expect([...w.server.items.values()].find((i) => i.meta.id === a.id)!.meta.tags).toEqual(['One', 'Two', 'New']);
  });
});

describe('delete from the phone', () => {
  it('removes the record, the queue item, the local files and the thumbnail; asks the server to delete an item it holds', async () => {
    const w = world();
    const it = await addFile(w, '/app/media/a.jpg');
    await w.q.run();
    await w.store.syncFromQueue(w.q.items);
    expect(w.server.items.size).toBe(1);
    await w.store.remove([it.id]);
    expect(w.store.records).toHaveLength(0);
    expect(w.q.items).toHaveLength(0);
    expect(w.server.items.size).toBe(0);
    expect(w.files.files.has('/app/media/a.jpg')).toBe(false);
    expect(w.removedFiles).toContain('/thumbs/1.jpg');
    // a restart does not bring it back
    const q2 = new Queue(w.env);
    await q2.load();
    expect(q2.items).toHaveLength(0);
  });

  it('deleting an item that is in the library only deletes the phone copy', async () => {
    const w = world();
    const it = await addFile(w, '/app/media/a.jpg');
    await w.q.run();
    w.server.libraryImport(it.id, 'Lib');
    await w.q.refreshStatus();
    await w.store.syncFromQueue(w.q.items);
    await w.store.remove([it.id]);
    expect(w.store.records).toHaveLength(0);
    expect(w.server.items.get(it.id)!.status).toBe('in-library'); // the library side is untouched
  });

  it('an item that the person removed in the Queue screen leaves the gallery too', async () => {
    const w = world();
    const a = await addFile(w, '/app/media/a.jpg');
    const b = await addFile(w, '/app/media/b.jpg', {}, 'B.jpg');
    await w.store.syncFromQueue(w.q.items);
    await w.q.remove(a.id);
    await w.store.syncFromQueue(w.q.items);
    expect(w.store.records.map((r) => r.id)).toEqual([b.id]);
  });

  it('seeds and removes fake test items', async () => {
    const w = world();
    await w.store.seedFake(1000);
    expect(w.store.records).toHaveLength(1000);
    expect(w.store.query({}).length).toBeLessThan(1000); // carousels are joined
    await w.store.syncFromQueue([], { loaded: true });
    expect(w.store.records).toHaveLength(1000); // fake items are "in the library": the sync keeps them
    await w.store.removeFake();
    expect(w.store.records).toHaveLength(0);
  });
});

describe('queue ops without a client', () => {
  it('returns "missing" for an unknown id and "pending" with no pairing', async () => {
    const w = world();
    const ops = makeQueueOps({ queue: w.q, client: () => null, files: { remove: async () => {} } });
    expect(await ops.applyEdit('nope', { notes: 'x' })).toBe('missing');
    const it = await addFile(w, '/app/media/a.jpg');
    await w.q.run();
    expect(await ops.applyEdit(it.id, { notes: 'x' })).toBe('pending');
  });
});
