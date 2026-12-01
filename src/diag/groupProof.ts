// App Group proofs on the phone (native modules: runs on the phone only).
import { Directory, File, Paths } from 'expo-file-system';

import { groupContainers } from '../native/group';
import { bytesToLatin1, parseProfile, type ProfileInfo } from './profile';

export interface GroupProof {
  groupId: string;
  path: string;
  appWrote: string | null;
  appWriteError?: string;
  extensionFile: unknown | null;
  extensionFileError?: string;
}

/** The app writes diag/app-write.txt (the extension reads it) and reads diag/ext-write.json (the extension wrote it). */
export async function runGroupProof(): Promise<GroupProof[]> {
  const out: GroupProof[] = [];
  let containers: Record<string, Directory> = {};
  containers = groupContainers();
  for (const [groupId, dir] of Object.entries(containers)) {
    const proof: GroupProof = { groupId, path: dir.uri, appWrote: null, extensionFile: null };
    try {
      const diagDir = new Directory(dir.uri, 'diag');
      if (!diagDir.exists) diagDir.create({ intermediates: true });
      const stamp = new Date().toISOString();
      const f = new File(diagDir.uri, 'app-write.txt');
      if (!f.exists) f.create();
      await f.write(stamp);
      proof.appWrote = stamp;
    } catch (e) {
      proof.appWriteError = String(e);
    }
    try {
      const ext = new File(dir.uri, 'diag', 'ext-write.json');
      if (ext.exists) proof.extensionFile = JSON.parse(await ext.text());
    } catch (e) {
      proof.extensionFileError = String(e);
    }
    out.push(proof);
  }
  return out;
}

export async function readAppProfile(): Promise<ProfileInfo> {
  try {
    const f = new File(Paths.bundle, 'embedded.mobileprovision');
    if (!f.exists) return { present: false };
    return parseProfile(bytesToLatin1(await f.bytes()));
  } catch (e) {
    return { present: false, error: String(e) };
  }
}
