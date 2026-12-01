// Photos and Files import, and the Import Center (links). Plain system controls.
import { useEffect, useState } from 'react';
import { Button, ScrollView, View } from 'react-native';
import { Text, TextInput } from '../ui/Themed';

import type { CoreState } from '../native/core';
import { gallery } from '../native/galleryCore';
import { detailsFromFields, fieldsFromDetails, SaveStep, s, useVersion } from './parts';
import { core } from '../native/core';
import { PickerUnavailable } from '../imports/importFlow';

export function PhotosFilesScreen({ state }: { state: CoreState }) {
  const [auto, setAuto] = useState(state.settings.importMode === 'auto');
  const [fields, setFields] = useState(fieldsFromDetails({}));
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (kind: 'photos' | 'files') => {
    setBusy(true);
    setMessage('');
    try {
      const picked = await gallery.pick(kind);
      if (picked.length === 0) {
        setMessage('Nothing picked.');
        return;
      }
      const { text } = await gallery.importPicked(picked, auto ? {} : detailsFromFields(fields), kind);
      setMessage(text);
    } catch (e) {
      setMessage(e instanceof PickerUnavailable ? e.message : `Import failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }} keyboardShouldPersistTaps="handled">
      <Text style={s.title}>Import</Text>
      <Text>Pick pictures, videos or files. They go into the queue and to your TEARSHEET library.</Text>
      <SaveStep auto={auto} onAuto={setAuto} value={fields} onChange={setFields} catalog={gallery.catalog()} />
      {!state.paired ? <Text style={s.error}>Not paired yet. The items wait in the queue until you pair.</Text> : null}
      <Button title="Pick from Photos" disabled={busy} onPress={() => void run('photos')} />
      <Button title="Pick from Files" disabled={busy} onPress={() => void run('files')} />
      {message ? <Text>{message}</Text> : null}
    </ScrollView>
  );
}

export function LinksScreen({ state }: { state: CoreState }) {
  const version = useVersion(core.subscribe.bind(core));
  const [text, setText] = useState('');
  const [auto, setAuto] = useState(true);
  const [fields, setFields] = useState(fieldsFromDetails({}));
  const [message, setMessage] = useState('');
  void version;

  useEffect(() => {
    if (!state.settings.checkClipboard) return;
    void gallery.clipboardText().then((t) => {
      if (t && /https?:\/\//i.test(t)) setText((cur) => (cur ? cur : t));
    });
  }, [state.settings.checkClipboard]);

  const rows = gallery.links.rows();
  const sum = gallery.links.summary();

  const add = async () => {
    const r = await gallery.addLinks(text, auto ? {} : detailsFromFields(fields));
    setMessage(r.added || r.joined || r.invalid ? `${r.added} link(s) added, ${r.joined} double(s) joined, ${r.invalid} not valid.` : 'No link found in the text.');
    if (r.added) setText('');
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }} keyboardShouldPersistTaps="handled">
      <Text style={s.title}>Import Center</Text>
      <Text>Paste links, one per line, or any text with links in it.</Text>
      <TextInput style={[s.input, { minHeight: 90 }]} multiline value={text} onChangeText={setText} placeholder="paste links here" autoCapitalize="none" autoCorrect={false} />
      <SaveStep auto={auto} onAuto={setAuto} value={fields} onChange={setFields} catalog={gallery.catalog()} />
      <Button title="Add links" onPress={() => void add()} />
      {message ? <Text>{message}</Text> : null}
      <Text style={s.heading}>
        {sum.total} link(s): {sum.waiting} waiting, {sum.working} sending, {sum.sent} at the PC, {sum['in-library']} in the library, {sum.failed} failed
      </Text>
      <View style={s.row}>
        {sum.failed ? <Button title="Try all failed again" onPress={() => void gallery.links.retryAllFailed().then(() => core.tick())} /> : null}
        {sum['in-library'] ? <Button title="Clear finished" onPress={() => void gallery.links.clearFinished().then(() => core.tick())} /> : null}
      </View>
      {rows.map((r) => (
        <View key={r.entry.id} style={s.card}>
          <Text numberOfLines={2} selectable>{r.entry.url}</Text>
          <Text style={r.state === 'failed' ? s.error : undefined}>{r.result}</Text>
          {r.canRetry && r.state === 'failed' ? <Button title="Try again" onPress={() => void gallery.links.retry(r.entry.id).then(() => core.tick())} /> : null}
          <Button title="Remove" onPress={() => void gallery.links.remove(r.entry.id).then(() => core.tick())} />
        </View>
      ))}
    </ScrollView>
  );
}
