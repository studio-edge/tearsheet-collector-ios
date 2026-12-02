// Adapters for native parts: expo-image, expo-video, FlashList, expo-clipboard (wired in M3a).
import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView as ExpoVideoView } from 'expo-video';
import { FlashList } from '@shopify/flash-list';
import { Text, View, type FlatListProps, type ImageStyle, type StyleProp } from 'react-native';

/** Cached picture (disk cache, small memory use with thousands of pictures). */
export function PictureView({ uri, style }: { uri: string; style?: StyleProp<ImageStyle> }) {
  return <Image source={{ uri }} style={style as never} contentFit="cover" cachePolicy="disk" recyclingKey={uri} />;
}

/** Video player with the plain system controls. */
export function VideoView({ uri, poster, durationText }: { uri: string; poster?: string | null; durationText?: string }) {
  const player = useVideoPlayer(uri, (p) => {
    p.loop = false;
  });
  return (
    <View style={{ alignItems: 'center', gap: 8 }}>
      <ExpoVideoView player={player} nativeControls style={{ width: 300, height: 300 }} />
      <Text>Video {durationText ?? ''}</Text>
      {poster ? null : <Text>No first frame is stored for this video.</Text>}
    </View>
  );
}

/** Fast list for thousands of tiles (FlashList). Same props as FlatList for the ones the gallery uses. */
export function TileList<T>(props: FlatListProps<T> & { listRef?: unknown }) {
  const { data, renderItem, keyExtractor, numColumns, listRef, ...rest } = props as unknown as Record<string, unknown>;
  // keyboardShouldPersistTaps: with a search field focused, the first tap on a tile must open it (not only close the keyboard)
  return <FlashList ref={listRef as never} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" data={data as T[]} renderItem={renderItem as never} keyExtractor={keyExtractor as never} numColumns={numColumns as number | undefined} {...(rest as object)} />;
}

export async function readClipboardText(): Promise<string> {
  try {
    return (await Clipboard.getStringAsync()) ?? '';
  } catch {
    return '';
  }
}

/** Which adapters run on the native package (shown in the Gallery settings). */
export const ADAPTER_STATE: { name: string; native: boolean }[] = [
  { name: 'photoPicker (expo-image-picker)', native: true },
  { name: 'documentPicker (expo-document-picker)', native: true },
  { name: 'videoThumbnail (expo-video-thumbnails)', native: true },
  { name: 'cachedImage (expo-image)', native: true },
  { name: 'videoPlayer (expo-video)', native: true },
  { name: 'fastList (flash-list)', native: true },
  { name: 'clipboard (expo-clipboard)', native: true },
];
