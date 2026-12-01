import { useEffect, useState } from 'react';
import { Button, StyleSheet, View } from 'react-native';
import { Text } from '../ui/Themed';

import { nativeBackground } from '../../modules/tearsheet-background';
import { Image, FlashList, linkedModules, pickFiles, pickPhotos, videoThumbnail } from '../native/modules';
import { otaFacts } from '../native/ota';

const ONE_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/** Smoke uses of the native packages (M3a): the build must link each of them. Plain controls. */
export default function NativeSmoke() {
  const [bg, setBg] = useState('checking');
  const [mods, setMods] = useState<Record<string, boolean>>({});
  const [picked, setPicked] = useState('');
  const [thumb, setThumb] = useState('');
  const [groupText, setGroupText] = useState('');

  useEffect(() => {
    try {
      const info = nativeBackground?.info();
      setBg(info ? `ok ${info.identifier} group=${info.groupId || 'none'}` : 'module not linked');
    } catch (e) {
      setBg(`error ${String((e as Error)?.message ?? e)}`);
    }
    setMods(linkedModules());
    nativeBackground?.groupReport().then(setGroupText).catch((e: unknown) => setGroupText(String(e)));
  }, []);

  const photos = async () => {
    try {
      const list = await pickPhotos(0);
      setPicked(`photos: ${list.length} picked`);
      const video = list.find((a) => a.kind === 'video');
      if (video) setThumb((await videoThumbnail(video.uri)) ? 'video thumbnail ok' : 'video thumbnail failed');
    } catch (e) {
      setPicked(`photos error ${String((e as Error)?.message ?? e)}`);
    }
  };
  const files = async () => {
    try {
      const list = await pickFiles();
      setPicked(`files: ${list.length} picked`);
    } catch (e) {
      setPicked(`files error ${String((e as Error)?.message ?? e)}`);
    }
  };

  return (
    <View style={styles.box}>
      <Text style={styles.heading}>Native modules (M3a)</Text>
      <Text>Background transfers: {bg}</Text>
      <Text>Linked: {Object.entries(mods).map(([k, v]) => `${k}=${v ? 'yes' : 'no'}`).join(' ')}</Text>
      <Text selectable>App Group lookup: {groupText}</Text>
      <Text>Updates: {Object.entries(otaFacts()).map(([k, v]) => `${k}=${v}`).join(' ')}</Text>
      <Image source={{ uri: ONE_PIXEL }} cachePolicy="disk" style={styles.pixel} />
      <View style={styles.list}>
        <FlashList data={['list row 1', 'list row 2', 'list row 3']} renderItem={({ item }) => <Text>{item}</Text>} />
      </View>
      <Button title="Pick photos and videos" onPress={photos} />
      <Button title="Pick files" onPress={files} />
      <Text>{picked}</Text>
      <Text>{thumb}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: StyleSheet.hairlineWidth, padding: 8, gap: 4 },
  heading: { fontSize: 18, fontWeight: '600' },
  pixel: { width: 8, height: 8 },
  list: { height: 70 },
});
