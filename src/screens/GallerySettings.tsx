// Small settings of the gallery, imports and Import Center. Added to the Settings screen.
import { Button, Switch, View } from 'react-native';
import { Text } from '../ui/Themed';

import type { CoreState } from '../native/core';
import { core } from '../native/core';
import { gallery } from '../native/galleryCore';
import { ADAPTER_STATE } from '../native/views';
import { s } from './parts';

export default function GallerySettings({ state }: { state: CoreState }) {
  const st = state.settings;
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.heading}>Gallery and import</Text>
      <View style={s.row}>
        <Button title="Fewer per row" onPress={() => void core.saveSettings({ gridColumns: Math.max(2, st.gridColumns - 1) })} />
        <Text>Grid: {st.gridColumns} per row</Text>
        <Button title="More per row" onPress={() => void core.saveSettings({ gridColumns: Math.min(6, st.gridColumns + 1) })} />
      </View>
      <View style={s.row}>
        <Switch value={st.importMode === 'auto'} onValueChange={(v) => void core.saveSettings({ importMode: v ? 'auto' : 'details' })} accessibilityLabel="Auto Save for imports" />
        <Text>Photos and Files import: {st.importMode === 'auto' ? 'Auto Save' : 'Add Details'}</Text>
      </View>
      <View style={s.row}>
        <Switch value={st.checkClipboard} onValueChange={(v) => void core.saveSettings({ checkClipboard: v })} accessibilityLabel="Check clipboard on open" />
        <Text>Check the clipboard when the Import Center opens</Text>
      </View>
      <Text>Native parts on a fallback now: {ADAPTER_STATE.filter((a) => !a.native).map((a) => a.name).join(', ') || 'none'}</Text>
      <Text style={s.heading}>Test tools</Text>
      <Button title="Add 1000 test items to the gallery" onPress={() => void gallery.store.seedFake(1000)} />
      <Button title="Remove the test items" onPress={() => void gallery.store.removeFake()} />
    </View>
  );
}
