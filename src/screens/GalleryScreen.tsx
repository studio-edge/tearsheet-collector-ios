// The phone gallery: a grid of what this phone saved, with filters, search, an item view, edits and
// delete. Plain system controls (DECISIONS item 4).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, FlatList, Modal, Pressable, SafeAreaView, ScrollView, View, useWindowDimensions, PlatformColor } from 'react-native';
import { Text, TextInput } from '../ui/Themed';

import { formatDuration, folderText } from '../gallery/index';
import type { GalleryKind, GalleryQuery, GalleryRecord, GalleryState, SortKey, Tile } from '../gallery/types';
import { historyLines } from '../core/describe';
import { core } from '../native/core';
import { crumb, mounted } from '../native/crumbs';
import { gallery } from '../native/galleryCore';
import { resolveStoredPath } from '../native/paths';
import { PictureView, TileList, VideoView } from '../native/views';
import { detailsFromFields, DetailsFields, fieldsFromDetails, FolderPicker, s, Stars, useVersion, type FieldsValue } from './parts';
import { parseTags } from '../gallery/folders';

const SORTS: SortKey[] = ['newest', 'oldest', 'name'];
const KINDS: (GalleryKind | null)[] = [null, 'image', 'video', 'link'];
const KIND_LABEL: Record<string, string> = { all: 'All kinds', image: 'Pictures', video: 'Videos', link: 'Links', file: 'Files' };
const STATES: (GalleryState | null)[] = [null, 'waiting', 'uploading', 'in-library', 'failed'];
const STATE_LABEL: Record<string, string> = { all: 'Any state', waiting: 'Waiting', uploading: 'Uploading', 'in-library': 'In the library', failed: 'Failed' };

function next<T>(list: T[], cur: T): T {
  return list[(list.indexOf(cur) + 1) % list.length];
}

function thumbOf(r: GalleryRecord): string | null {
  if (r.thumbPath) return resolveStoredPath(r.thumbPath);
  if (r.kind === 'image' && r.mediaPath && !r.mediaGone) return resolveStoredPath(r.mediaPath);
  return null;
}

function TileCard({ tile, width, selected, onPress, onLongPress }: { tile: Tile; width: number; selected: boolean; onPress: () => void; onLongPress: () => void }) {
  const r = tile.cover;
  const uri = thumbOf(r);
  const extra = [tile.count > 1 ? `${tile.count} slides` : '', r.kind === 'video' ? formatDuration(r.duration) || 'video' : '', r.kind === 'link' ? 'link' : '', r.rating ? `${r.rating} stars` : ''].filter(Boolean).join(' | ');
  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} style={{ width, padding: 2 }} accessibilityLabel={`tile ${r.name}`}>
      <View style={{ width: width - 4, height: width - 4, backgroundColor: '#ddd', borderWidth: selected ? 3 : 0 }}>
        {uri ? <PictureView uri={uri} style={{ width: '100%', height: '100%' }} /> : <Text style={{ padding: 4 }}>{r.kind}</Text>}
      </View>
      <Text numberOfLines={1} style={{ fontSize: 11 }}>{selected ? '[x] ' : ''}{r.name}</Text>
      <Text numberOfLines={1} style={{ fontSize: 11 }}>{STATE_LABEL[tile.state]}{extra ? ` | ${extra}` : ''}</Text>
    </Pressable>
  );
}

/** One item or one carousel, full size, with its fields and the edit form. */
function ItemView({ tile, onClose, version }: { tile: Tile; onClose: () => void; version: number }) {
  useEffect(() => {
    mounted('ItemView');
    return () => crumb('UNMOUNT ItemView');
  }, []);
  const { width } = useWindowDimensions();
  const slides = tile.cover.group && tile.cover.group.count > 1 ? gallery.store.index().members(tile.cover.group.key) : tile.records;
  const [at, setAt] = useState(0);
  const rec = slides[Math.min(at, slides.length - 1)] ?? tile.cover;
  const fresh = gallery.store.get(rec.id) ?? rec;
  void version;
  const [editing, setEditing] = useState(false);
  const [fields, setFields] = useState<FieldsValue>(fieldsFromDetails({}));
  const [message, setMessage] = useState('');
  const catalog = gallery.catalog();

  const startEdit = () => {
    setFields({ folderId: fresh.folderId ?? null, folderPath: fresh.folderPath ?? null, tagsText: fresh.tags.join(', '), rating: fresh.rating, notes: fresh.notes });
    setEditing(true);
  };
  const save = async () => {
    const d = detailsFromFields(fields);
    const res = await gallery.store.edit(fresh.id, { folderId: d.folderId ?? null, folderPath: d.folderPath ?? null, tags: d.tags ?? [], rating: d.rating ?? 0, notes: d.notes ?? '' });
    setMessage(res === 'sent' ? 'Saved. The server has the change.' : res === 'pending' ? 'Saved on the phone. It goes to the server when the item is sent.' : 'Saved on the phone only. The item is already in the library.');
    setEditing(false);
  };
  const del = (ids: string[], what: string) =>
    Alert.alert('Delete from this phone?', `${what}\nThe copy in the TEARSHEET library on the PC is not deleted.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => gallery.store.remove(ids).then(onClose) },
    ]);

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ backgroundColor: PlatformColor('systemBackground'), flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 12, gap: 8 }} keyboardShouldPersistTaps="handled">
          <Button title="Close" onPress={onClose} />
          <FlatList
            data={slides}
            horizontal
            pagingEnabled
            keyExtractor={(r) => r.id}
            style={{ height: width }}
            onMomentumScrollEnd={(e) => setAt(Math.round(e.nativeEvent.contentOffset.x / width))}
            renderItem={({ item }) => {
              const t = thumbOf(item);
              const full = item.kind === 'image' && item.mediaPath && !item.mediaGone ? item.mediaPath : t;
              return (
                <View style={{ width: width - 24, height: width, alignItems: 'center', justifyContent: 'center', marginRight: 24 }}>
                  {item.kind === 'video' && item.mediaPath && !item.mediaGone ? (
                    <VideoView uri={item.mediaPath} poster={t} durationText={formatDuration(item.duration)} />
                  ) : full ? (
                    <PictureView uri={full} style={{ width: width - 24, height: width - 24 }} />
                  ) : (
                    <Text>{item.kind === 'link' ? 'Link' : 'No picture on the phone'}</Text>
                  )}
                </View>
              );
            }}
          />
          {slides.length > 1 ? <Text>Slide {Math.min(at, slides.length - 1) + 1} of {slides.length}</Text> : null}
          {fresh.mediaGone ? <Text>The phone removed its copy after the PC added it. The full file is in the library.</Text> : null}
          <Text style={s.heading}>{fresh.name}</Text>
          <Text>{fresh.stateText}</Text>
          {fresh.reason && fresh.state !== 'in-library' ? <Text style={s.error}>{fresh.reason}</Text> : null}
          <Text>Kind: {fresh.kind}{fresh.duration ? `, ${formatDuration(fresh.duration)}` : ''}</Text>
          <Text>Folder: {folderText(fresh.folderPath) || 'none'}</Text>
          <Text>Tags: {fresh.tags.join(', ') || 'none'}</Text>
          <Text>Stars: {fresh.rating || 'none'}</Text>
          <Text>Note: {fresh.notes || 'none'}</Text>
          {fresh.author ? <Text>Author: {fresh.author}</Text> : null}
          {fresh.sourceUrl ? <Text selectable>Source: {fresh.sourceUrl}</Text> : null}
          {fresh.pageUrl && fresh.pageUrl !== fresh.sourceUrl ? <Text selectable>Page: {fresh.pageUrl}</Text> : null}
          {fresh.caption ? <Text>Caption: {fresh.caption}</Text> : null}
          {(() => {
            const qi = core.queue.items.find((i) => i.id === fresh.id);
            return qi ? historyLines(qi, 5).map((l, i) => <Text key={i} style={{ fontSize: 11 }} selectable>{l}</Text>) : null;
          })()}
          <Text>Saved: {new Date(fresh.createdAt).toISOString().replace('T', ' ').slice(0, 16)}</Text>
          {fresh.editNote ? <Text style={s.error}>{fresh.editNote}</Text> : null}
          {fresh.state === 'in-library' ? <Text>Edits made now stay on this phone only.</Text> : null}
          {message ? <Text>{message}</Text> : null}
          {editing ? (
            <View style={s.card}>
              <DetailsFields value={fields} onChange={setFields} catalog={catalog} />
              <Button title="Save changes" onPress={save} />
              <Button title="Cancel edit" onPress={() => setEditing(false)} />
            </View>
          ) : (
            <Button title="Edit" onPress={startEdit} />
          )}
          <Button title="Delete from phone" onPress={() => del([fresh.id], fresh.name)} />
          {slides.length > 1 ? <Button title={`Delete all ${slides.length} slides from phone`} onPress={() => del(slides.map((x) => x.id), `${slides.length} slides`)} /> : null}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

type Bulk = null | 'folder' | 'tags' | 'stars';

export default function GalleryScreen({ columns }: { columns: number }) {
  useEffect(() => {
    mounted('GalleryScreen');
    return () => crumb('UNMOUNT GalleryScreen');
  }, []);
  const version = useVersion(gallery.store.subscribe.bind(gallery.store));
  const { width } = useWindowDimensions();
  const [q, setQ] = useState<GalleryQuery>({ sort: 'newest' });
  // a new search or filter starts at the top of the list (the scroll place of the old list made the first results invisible)
  const listRef = useRef<{ scrollToOffset?: (o: { offset: number; animated: boolean }) => void } | null>(null);
  useEffect(() => {
    listRef.current?.scrollToOffset?.({ offset: 0, animated: false });
  }, [q.search, q.kind, q.state, q.minStars, q.folder, q.tag, q.sort]);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [bulk, setBulk] = useState<Bulk>(null);
  const [bulkTags, setBulkTags] = useState('');
  const [bulkStars, setBulkStars] = useState(0);
  const [pickFolder, setPickFolder] = useState<'filter' | null>(null);
  const [pickTag, setPickTag] = useState(false);
  const [bulkMsg, setBulkMsg] = useState('');

  // `version` is the signal that the store changed.
  const tiles = useMemo(() => gallery.store.query(q), [version, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const idx = gallery.store.index();
  const counts = useMemo(() => idx.counts(), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const folders = useMemo(() => idx.folders(), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const tags = useMemo(() => idx.tags(), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const cols = Math.max(2, Math.min(6, columns));
  const cell = Math.floor(width / cols);
  const openTile = open ? tiles.find((t) => t.key === open) ?? null : null;
  const selectedIds = [...selected];

  const toggle = (t: Tile) => {
    const ids = t.records.map((r) => r.id);
    const all = ids.every((id) => selected.has(id));
    const n = new Set(selected);
    for (const id of ids) all ? n.delete(id) : n.add(id);
    setSelected(n);
  };
  const set = (p: Partial<GalleryQuery>) => setQ({ ...q, ...p });

  const doBulk = async (what: Bulk, folder?: { folderId: string | null; folderPath: string[] | null }) => {
    let r;
    if (what === 'folder' && folder) r = await gallery.store.editMany(selectedIds, { folder });
    else if (what === 'tags') r = await gallery.store.editMany(selectedIds, { addTags: parseTags(bulkTags) });
    else if (what === 'stars') r = await gallery.store.editMany(selectedIds, { rating: bulkStars });
    if (r) setBulkMsg(`${selectedIds.length} item(s) changed: ${r.sent} sent to the server, ${r.pending} will be sent, ${r.phoneOnly} stay on the phone only.`);
    setBulk(null);
    setSelected(new Set());
    setSelectMode(false);
  };
  const bulkDelete = () =>
    Alert.alert('Delete from this phone?', `${selectedIds.length} item(s).\nThe copies in the TEARSHEET library on the PC are not deleted.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => gallery.store.remove(selectedIds).then(() => { setSelected(new Set()); setSelectMode(false); }) },
    ]);

  return (
    <View style={{ flex: 1 }}>
      <View style={{ padding: 8, gap: 4 }}>
        <TextInput style={s.input} placeholder="Search name, note, tags, address" value={q.search ?? ''} onChangeText={(t) => set({ search: t })} autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" />
        <View style={s.row}>
          <Button title={`Sort: ${q.sort}`} onPress={() => set({ sort: next(SORTS, q.sort ?? 'newest') })} />
          <Button title={KIND_LABEL[q.kind ?? 'all']} onPress={() => set({ kind: next(KINDS, q.kind ?? null) })} />
          <Button title={STATE_LABEL[q.state ?? 'all']} onPress={() => set({ state: next(STATES, q.state ?? null) })} />
          <Button title={q.minStars ? `${q.minStars}+ stars` : 'Any stars'} onPress={() => set({ minStars: ((q.minStars ?? 0) + 1) % 6 })} />
          <Button title={q.folder ? `Folder: ${q.folder}` : 'Any folder'} onPress={() => (q.folder ? set({ folder: null }) : setPickFolder('filter'))} />
          <Button title={q.tag ? `Tag: ${q.tag}` : 'Any tag'} onPress={() => (q.tag ? set({ tag: null }) : setPickTag(true))} />
          <Button title={selectMode ? 'Done selecting' : 'Select'} onPress={() => { setSelectMode(!selectMode); setSelected(new Set()); }} />
        </View>
        <Text>{tiles.length} tile(s) of {gallery.store.records.length} item(s). Waiting {counts.waiting}, uploading {counts.uploading}, in the library {counts['in-library']}, failed {counts.failed}.</Text>
        {bulkMsg ? <Text>{bulkMsg}</Text> : null}
        {selectMode ? (
          <View style={s.row}>
            <Text>{selectedIds.length} selected</Text>
            <Button title="Set folder" disabled={!selectedIds.length} onPress={() => setBulk('folder')} />
            <Button title="Add tags" disabled={!selectedIds.length} onPress={() => setBulk('tags')} />
            <Button title="Set stars" disabled={!selectedIds.length} onPress={() => setBulk('stars')} />
            <Button title="Delete selected" disabled={!selectedIds.length} onPress={bulkDelete} />
          </View>
        ) : null}
      </View>
      {tiles.length === 0 ? <Text style={{ padding: 12 }}>{gallery.store.records.length === 0 ? 'Nothing saved on this phone yet. Share a picture or a link to TEARSHEET.' : 'No item matches the filters.'}</Text> : null}
      <TileList
        listRef={listRef}
        key={`cols-${cols}`}
        data={tiles}
        numColumns={cols}
        keyExtractor={(t: Tile) => t.key}
        renderItem={({ item }: { item: Tile }) => (
          <TileCard
            tile={item}
            width={cell}
            selected={item.records.every((r) => selected.has(r.id))}
            onPress={() => {
              crumb(`tile press mode=${selectMode ? 'select' : 'open'} key=${item.key.slice(0, 12)}`);
              if (selectMode) toggle(item);
              else setOpen(item.key);
            }}
            onLongPress={() => { setSelectMode(true); toggle(item); }}
          />
        )}
      />
      {openTile ? <ItemView tile={openTile} version={version} onClose={() => setOpen(null)} /> : null}
      <FolderPicker
        catalog={{ folders: folders.map((f) => ({ id: f.path, parentId: null, name: f.path })), tags: [] }}
        visible={pickFolder === 'filter'}
        onClose={() => setPickFolder(null)}
        onPick={(id) => { set({ folder: id }); setPickFolder(null); }}
      />
      <Modal visible={pickTag} animationType="slide" onRequestClose={() => setPickTag(false)}>
        <SafeAreaView style={{ backgroundColor: PlatformColor('systemBackground'), flex: 1, padding: 12, gap: 8 }}>
          <Text style={s.title}>Filter by tag</Text>
          <FlatList data={tags} keyExtractor={(t) => t.name} renderItem={({ item }) => <Button title={`${item.name} (${item.count})`} onPress={() => { set({ tag: item.name }); setPickTag(false); }} />} />
          <Button title="Cancel" onPress={() => setPickTag(false)} />
        </SafeAreaView>
      </Modal>
      <FolderPicker catalog={gallery.catalog()} visible={bulk === 'folder'} onClose={() => setBulk(null)} onPick={(id, path) => void doBulk('folder', { folderId: id, folderPath: path })} />
      <Modal visible={bulk === 'tags'} animationType="slide" onRequestClose={() => setBulk(null)}>
        <SafeAreaView style={{ backgroundColor: PlatformColor('systemBackground'), flex: 1, padding: 12, gap: 8 }}>
          <Text style={s.title}>Add tags to {selectedIds.length} item(s)</Text>
          <TextInput style={s.input} value={bulkTags} onChangeText={setBulkTags} placeholder="tag one, tag two" autoCapitalize="none" autoCorrect={false} />
          <Button title="Add tags" onPress={() => void doBulk('tags')} />
          <Button title="Cancel" onPress={() => setBulk(null)} />
        </SafeAreaView>
      </Modal>
      <Modal visible={bulk === 'stars'} animationType="slide" onRequestClose={() => setBulk(null)}>
        <SafeAreaView style={{ backgroundColor: PlatformColor('systemBackground'), flex: 1, padding: 12, gap: 8 }}>
          <Text style={s.title}>Stars for {selectedIds.length} item(s)</Text>
          <Stars value={bulkStars} onChange={setBulkStars} />
          <Button title="Set stars" onPress={() => void doBulk('stars')} />
          <Button title="Cancel" onPress={() => setBulk(null)} />
        </SafeAreaView>
      </Modal>
    </View>
  );
}
