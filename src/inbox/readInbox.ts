// Reads the share records from the App Group folder (native modules: runs on the phone only).
import { Directory, File, Paths } from 'expo-file-system';

import { groupContainers } from '../native/group';
import { parseRecord, type ShareRecord } from './record';

export interface GroupFolder {
  groupId: string;
  path: string;
}

/** App Groups of the running app, read from its entitlements at run time. */
export function listGroupFolders(): GroupFolder[] {
  try {
    const containers = groupContainers();
    return Object.entries(containers).map(([groupId, dir]) => ({ groupId, path: dir.uri }));
  } catch {
    return [];
  }
}

export interface InboxResult {
  groups: GroupFolder[];
  records: ShareRecord[];
  errors: string[];
}

export async function readInbox(): Promise<InboxResult> {
  const groups = listGroupFolders();
  const records: ShareRecord[] = [];
  const errors: string[] = [];
  for (const group of groups) {
    const dir = new Directory(group.path, 'inbox');
    if (!dir.exists) continue;
    for (const entry of dir.list()) {
      if (!(entry instanceof Directory)) continue;
      let file = new File(entry.uri, 'record.json');
      if (!file.exists) file = new File(entry.uri, 'record.ingested.json');
      if (!file.exists) {
        errors.push(`no record.json in ${entry.name}`);
        continue;
      }
      try {
        const record = parseRecord(await file.text());
        if (record) records.push(record);
        else errors.push(`bad record.json in ${entry.name}`);
      } catch (e) {
        errors.push(`read error in ${entry.name}: ${String(e)}`);
      }
    }
  }
  records.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  return { groups, records, errors };
}
