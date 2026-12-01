// One place for the native packages that the screens of M3b use (through these adapters).
// Each has a small smoke function that the Diagnostics screen calls, so the build links it.
import { Image } from 'expo-image';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import * as Clipboard from 'expo-clipboard';
import * as VideoThumbnails from 'expo-video-thumbnails';
import { createVideoPlayer, type VideoThumbnail } from 'expo-video';

export { FlashList } from '@shopify/flash-list';
export { Image };

export interface PickedAsset {
  uri: string;
  name: string;
  kind: 'image' | 'video' | 'file';
  mime?: string;
  size?: number;
  width?: number;
  height?: number;
  duration?: number;
}

/** Photos picker (PHPicker): many pictures and videos, no full-library permission. Files are copied to the cache. */
export async function pickPhotos(limit = 0): Promise<PickedAsset[]> {
  const r = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images', 'videos'],
    allowsMultipleSelection: true,
    selectionLimit: limit,
    orderedSelection: true,
    quality: 1,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
  });
  if (r.canceled) return [];
  return r.assets.map((a) => ({
    uri: a.uri,
    name: a.fileName ?? a.uri.split('/').pop() ?? 'photo',
    kind: a.type === 'video' ? 'video' : 'image',
    mime: a.mimeType,
    size: a.fileSize,
    width: a.width,
    height: a.height,
    duration: a.duration ? a.duration / 1000 : undefined, // the picker gives milliseconds
  }));
}

/** Files app picker: many files, copied to the cache. */
export async function pickFiles(): Promise<PickedAsset[]> {
  const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: '*/*' });
  if (r.canceled) return [];
  return r.assets.map((a) => ({
    uri: a.uri,
    name: a.name,
    kind: a.mimeType?.startsWith('image/') ? 'image' : a.mimeType?.startsWith('video/') ? 'video' : 'file',
    mime: a.mimeType,
    size: a.size,
  }));
}

/** A thumbnail of a video as an image reference for the Image component (expo-video). */
export async function videoThumbnail(uri: string, atSeconds = 0.5, maxWidth = 320): Promise<VideoThumbnail | null> {
  const player = createVideoPlayer(uri);
  try {
    const list = await player.generateThumbnailsAsync([atSeconds], { maxWidth });
    return list[0] ?? null;
  } catch {
    return null;
  } finally {
    player.release();
  }
}

/** What the build links, for the Diagnostics screen. */
export function linkedModules(): Record<string, boolean> {
  return {
    imagePicker: typeof ImagePicker.launchImageLibraryAsync === 'function',
    documentPicker: typeof DocumentPicker.getDocumentAsync === 'function',
    videoThumbnails: typeof createVideoPlayer === 'function',
    clipboard: typeof Clipboard.getStringAsync === 'function',
    videoFirstFrame: typeof VideoThumbnails.getThumbnailAsync === 'function',
    image: typeof Image === 'function' || typeof Image === 'object',
  };
}
