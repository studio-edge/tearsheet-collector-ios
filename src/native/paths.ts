// A stored absolute path, moved to the containers of the current run (a new install has new container ids).
import { Paths } from 'expo-file-system';

import { fromStoredPath, toStoredPath } from '../core/paths';
import { groupDirectory } from './group';

function roots() {
  return { doc: Paths.document.uri, grp: groupDirectory()?.uri ?? null };
}

/** A stored path (relative form or an old absolute path) as an absolute path of this run. */
export function resolveStoredPath(p: string): string {
  try {
    return fromStoredPath(p, roots());
  } catch {
    return p;
  }
}

/** The form that the queue stores (no container id in it). */
export function storePath(p: string): string {
  try {
    return toStoredPath(p, roots());
  } catch {
    return p;
  }
}
