// The App Group folder. The native lookup (modules/tearsheet-background, same candidate list and order as the
// Share Extension and the Safari extension) comes first, so all three processes use the same group. Expo's list
// (from the entitlements in the signature) is the fallback.
import { Directory, Paths } from 'expo-file-system';

import { nativeBackground } from '../../modules/tearsheet-background';

/** The groups of this app: the native lookup first, then the ones in the signature (no doubles). */
export function groupContainers(): Record<string, Directory> {
  const out: Record<string, Directory> = {};
  try {
    const info = nativeBackground?.info();
    if (info?.groupId && info.groupPath) out[info.groupId] = new Directory('file://' + info.groupPath.replace(/\/+$/, '') + '/');
  } catch {
    /* none */
  }
  try {
    for (const [id, dir] of Object.entries(Paths.appleSharedContainers)) if (!(id in out)) out[id] = dir;
  } catch {
    /* none */
  }
  return out;
}

export function groupDirectory(): Directory | null {
  try {
    const path = nativeBackground?.info().groupPath;
    if (path) return new Directory('file://' + path.replace(/\/+$/, '') + '/');
  } catch {
    /* use expo's list */
  }
  try {
    const all = Object.values(Paths.appleSharedContainers);
    return all[0] ?? null;
  } catch {
    return null;
  }
}
