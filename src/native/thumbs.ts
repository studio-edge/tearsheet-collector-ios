// Preview pictures of the gallery. Used by the gallery and by the queue (before it deletes the original, F9).
import { Directory, File, Paths } from 'expo-file-system';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as VideoThumbnails from 'expo-video-thumbnails';

export const thumbDir = () => new Directory(Paths.document, 'thumbs');

/**
 * Image: a 1024 px JPEG (q 0.6, about 100 KB) that stays after the queue deletes the original (rule: the picture
 * item view keeps showing this preview). Video: the first frame (expo-video-thumbnails); the video file itself is not kept.
 */
export async function makeThumb(path: string, kind: string, fileName: string): Promise<string | null> {
  if (kind !== 'image' && kind !== 'video') return null;
  const dir = thumbDir();
  if (!dir.exists) dir.create({ intermediates: true });
  let src = path;
  if (kind === 'video') {
    try {
      src = (await VideoThumbnails.getThumbnailAsync(path, { time: 500, quality: 0.6 })).uri;
    } catch {
      return null;
    }
  }
  const out = await manipulateAsync(src, [{ resize: { width: 1024 } }], { compress: 0.6, format: SaveFormat.JPEG });
  const dest = new File(dir.uri, fileName);
  if (dest.exists) dest.delete();
  await new File(out.uri).move(dest);
  return dest.uri;
}

