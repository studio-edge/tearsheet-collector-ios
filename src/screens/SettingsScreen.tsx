import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { Button, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { Text, TextInput } from '../ui/Themed';

import type { CoreState } from '../native/core';
import { core } from '../native/core';
import { applyOta } from '../native/ota';
import GallerySettings from './GallerySettings';
import InstagramSettings from './InstagramSettings';

export default function SettingsScreen({ state }: { state: CoreState }) {
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [pasted, setPasted] = useState('');
  const [server, setServer] = useState(state.settings.serverUrl);
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);
  const [otaText, setOtaText] = useState('');
  const busy = useRef(false);

  const doPair = async (text: string) => {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setMessage('Pairing...');
    const r = await core.pair(text, server !== state.settings.serverUrl ? server : undefined);
    setMessage(r.message);
    setWorking(false);
    busy.current = false;
    if (r.ok) {
      setScanning(false);
      setPasted('');
      core.tick();
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.title}>Settings</Text>

      <Text style={styles.heading}>Pairing</Text>
      {state.paired ? (
        <View style={styles.card}>
          <Text selectable>Paired as {state.paired.personName}</Text>
          <Text selectable>Server: {state.paired.serverUrl}</Text>
          <Text>Folders in the catalog: {state.catalogFolders}, tags: {state.catalogTags}</Text>
          <Button title="Reload the folder and tag lists" onPress={() => core.syncCatalog().then(() => setMessage('Lists reloaded.'))} />
          <Button title="Unpair this phone" onPress={() => core.unpair()} />
        </View>
      ) : (
        <Text>Not paired. In TEARSHEET on the computer open Settings, then Phone, and show the code.</Text>
      )}
      {state.authRequired ? <Text style={styles.error}>The server does not accept this phone any more. Pair again.</Text> : null}

      <Text>Server address</Text>
      <TextInput style={styles.input} value={server} onChangeText={setServer} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
      {scanning ? (
        <View style={styles.camera}>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={working ? undefined : (r) => doPair(r.data)}
          />
        </View>
      ) : null}
      {permission && !permission.granted ? <Text>The camera is off. Allow it to scan the code, or paste the text below.</Text> : null}
      <Button
        title={scanning ? 'Stop the camera' : 'Scan the QR code'}
        onPress={async () => {
          if (scanning) return setScanning(false);
          if (!permission?.granted) {
            const p = await requestPermission();
            if (!p.granted) return;
          }
          setScanning(true);
        }}
      />
      <Text>Or paste the pairing text</Text>
      <TextInput style={styles.input} value={pasted} onChangeText={setPasted} autoCapitalize="none" autoCorrect={false} placeholder="tscollector://pair?..." />
      <Button title="Pair with the pasted text" disabled={!pasted.trim() || working} onPress={() => doPair(pasted)} />
      {message ? <Text selectable>{message}</Text> : null}

      <Text style={styles.heading}>Save mode</Text>
      <View style={styles.row}>
        <Text style={styles.flex}>Auto Save (save at once, no questions)</Text>
        <Switch value={state.settings.saveMode === 'auto'} onValueChange={(v) => core.saveSettings({ saveMode: v ? 'auto' : 'details' })} />
      </View>
      <Text>Off = Add Details: the share sheet asks for folder, tags, stars and a note.</Text>
      <View style={styles.row}>
        <Text style={styles.flex}>Instagram links always use Auto Save</Text>
        <Switch value={state.settings.autoForInstagram} onValueChange={(v) => core.saveSettings({ autoForInstagram: v })} />
      </View>

      <View style={styles.row}>
        <Text style={styles.flex}>Save without asking (a share goes through at once: no selection page)</Text>
        <Switch value={state.settings.saveWithoutAsking} onValueChange={(v) => core.saveSettings({ saveWithoutAsking: v })} />
      </View>
      <Text>Off = after a share the app shows what it found (all ticked), and asks for folder and tags.</Text>

      <Text>Uploads and downloads run in an iOS background session: they go on when you leave the app.</Text>

      <GallerySettings state={state} />

      <InstagramSettings />

      <Text style={styles.heading}>Updates over the air</Text>
      <View style={styles.row}>
        <Text style={styles.flex}>Use an update address (off by default)</Text>
        <Switch value={state.settings.otaEnabled} onValueChange={(v) => { core.saveSettings({ otaEnabled: v }); setOtaText(applyOta(v, state.settings.otaUrl)); }} />
      </View>
      <TextInput style={styles.input} value={state.settings.otaUrl} placeholder="https://..." autoCapitalize="none" autoCorrect={false} onChangeText={(t) => core.saveSettings({ otaUrl: t })} />
      <Text>{otaText || 'Not applied in this run.'}</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 8 },
  title: { fontSize: 28, fontWeight: '700' },
  heading: { fontSize: 18, fontWeight: '600', marginTop: 16 },
  card: { borderWidth: StyleSheet.hairlineWidth, padding: 8, gap: 4 },
  input: { borderWidth: StyleSheet.hairlineWidth, padding: 8 },
  camera: { height: 260, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  flex: { flex: 1 },
  error: { color: 'red' },
});
