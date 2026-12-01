// Small shared pieces for the M3b screens. Plain system controls only.
import { useEffect, useState } from 'react';
import { Button, FlatList, Modal, SafeAreaView, StyleSheet, Switch, View, PlatformColor } from 'react-native';
import { Text, TextInput } from '../ui/Themed';

import type { Catalog, Details } from '../core/types';
import { filterFolders, folderOptions, parseTags, suggestTags } from '../gallery/folders';
import { folderText } from '../gallery/index';

/** Re-draws the screen when `subscribe` says something changed. */
export function useVersion(subscribe: (fn: () => void) => () => void): number {
  const [v, setV] = useState(0);
  useEffect(() => subscribe(() => setV((x) => x + 1)), [subscribe]);
  return v;
}

export function Stars({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  return (
    <View style={s.row}>
      {[0, 1, 2, 3, 4, 5].map((n) => (
        <Button key={n} title={n === 0 ? 'none' : value === n ? `[${n}]` : String(n)} onPress={() => onChange(n)} />
      ))}
    </View>
  );
}

export function FolderPicker({ catalog, visible, onPick, onClose }: { catalog: Catalog | null; visible: boolean; onPick: (id: string | null, path: string[] | null) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const options = filterFolders(folderOptions(catalog), q);
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ backgroundColor: PlatformColor('systemBackground'), flex: 1, padding: 12, gap: 8 }}>
        <Text style={s.title}>Choose a folder</Text>
        {!catalog ? <Text>No folder list yet. Pair the phone and open Settings to load the lists.</Text> : null}
        <TextInput style={s.input} placeholder="Search folders" value={q} onChangeText={setQ} autoCapitalize="none" autoCorrect={false} />
        <Button title="No folder" onPress={() => { onPick(null, null); setQ(''); }} />
        <FlatList
          data={options}
          keyExtractor={(o) => o.id}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => <Button title={item.text} onPress={() => { onPick(item.id, item.path); setQ(''); }} />}
        />
        <Button title="Cancel" onPress={onClose} />
      </SafeAreaView>
    </Modal>
  );
}

export interface FieldsValue {
  folderId: string | null;
  folderPath: string[] | null;
  tagsText: string;
  rating: number;
  notes: string;
}

export function fieldsFromDetails(d: Details): FieldsValue {
  return { folderId: d.folderId ?? null, folderPath: d.folderPath ?? null, tagsText: (d.tags ?? []).join(', '), rating: d.rating ?? 0, notes: d.notes ?? '' };
}
export function detailsFromFields(v: FieldsValue): Details {
  const tags = parseTags(v.tagsText);
  const d: Details = {};
  if (v.folderId) d.folderId = v.folderId;
  if (v.folderPath?.length) d.folderPath = v.folderPath;
  if (tags.length) d.tags = tags;
  if (v.rating > 0) d.rating = v.rating;
  if (v.notes.trim()) d.notes = v.notes.trim();
  return d;
}

/** Folder, tags, stars and note: the same four fields as the save step of the Share Extension. */
export function DetailsFields({ value, onChange, catalog, show = { folder: true, tags: true, rating: true, notes: true } }: { value: FieldsValue; onChange: (v: FieldsValue) => void; catalog: Catalog | null; show?: { folder?: boolean; tags?: boolean; rating?: boolean; notes?: boolean } }) {
  const [picking, setPicking] = useState(false);
  const suggestions = suggestTags(catalog, value.tagsText, parseTags(value.tagsText));
  return (
    <View style={{ gap: 6 }}>
      {show.folder ? (
        <View style={{ gap: 4 }}>
          <Text>Folder: {folderText(value.folderPath) || 'none'}</Text>
          <Button title="Choose folder" onPress={() => setPicking(true)} />
          <FolderPicker catalog={catalog} visible={picking} onClose={() => setPicking(false)} onPick={(id, path) => { onChange({ ...value, folderId: id, folderPath: path }); setPicking(false); }} />
        </View>
      ) : null}
      {show.tags ? (
        <View style={{ gap: 4 }}>
          <Text>Tags (separate with commas)</Text>
          <TextInput style={s.input} value={value.tagsText} onChangeText={(t) => onChange({ ...value, tagsText: t })} autoCapitalize="none" autoCorrect={false} placeholder="tags" />
          <View style={s.wrap}>
            {suggestions.map((t) => (
              <Button key={t} title={`+ ${t}`} onPress={() => onChange({ ...value, tagsText: [...parseTags(value.tagsText), t].join(', ') })} />
            ))}
          </View>
        </View>
      ) : null}
      {show.rating ? (
        <View>
          <Text>Stars</Text>
          <Stars value={value.rating} onChange={(n) => onChange({ ...value, rating: n })} />
        </View>
      ) : null}
      {show.notes ? (
        <View>
          <Text>Note</Text>
          <TextInput style={[s.input, { minHeight: 60 }]} value={value.notes} onChangeText={(t) => onChange({ ...value, notes: t })} multiline placeholder="note" />
        </View>
      ) : null}
    </View>
  );
}

/** "Auto Save" or "Add Details": a switch and, when it is Add Details, the fields. */
export function SaveStep({ auto, onAuto, value, onChange, catalog }: { auto: boolean; onAuto: (b: boolean) => void; value: FieldsValue; onChange: (v: FieldsValue) => void; catalog: Catalog | null }) {
  return (
    <View style={{ gap: 6 }}>
      <View style={s.row}>
        <Switch value={auto} onValueChange={onAuto} accessibilityLabel="Auto Save" />
        <Text>{auto ? 'Auto Save (no details)' : 'Add Details'}</Text>
      </View>
      {!auto ? <DetailsFields value={value} onChange={onChange} catalog={catalog} /> : null}
    </View>
  );
}

export const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  title: { fontSize: 28, fontWeight: '700' },
  heading: { fontSize: 18, fontWeight: '600', marginTop: 8 },
  input: { borderWidth: StyleSheet.hairlineWidth, padding: 8 },
  card: { borderWidth: StyleSheet.hairlineWidth, padding: 8, gap: 4 },
  error: { color: 'red' },
  bold: { fontWeight: '600' },
});
