// Folder list and tag helpers for the forms. Pure code.
import type { Catalog } from '../core/types';

export interface FolderOption {
  id: string;
  path: string[];
  text: string;
}

export function folderOptions(catalog: Catalog | null | undefined): FolderOption[] {
  if (!catalog) return [];
  const byId = new Map(catalog.folders.map((f) => [f.id, f]));
  const out: FolderOption[] = [];
  for (const f of catalog.folders) {
    const path: string[] = [];
    let cur: typeof f | undefined = f;
    for (let guard = 0; cur && guard < 50; guard++) {
      path.unshift(cur.name);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    out.push({ id: f.id, path, text: path.join(' / ') });
  }
  return out.sort((a, b) => a.text.localeCompare(b.text, undefined, { sensitivity: 'base' }));
}

export function filterFolders(options: FolderOption[], query: string): FolderOption[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return options;
  return options.filter((o) => words.every((w) => o.text.toLowerCase().includes(w)));
}

/** "a, b #c" into ["a","b","c"]; no doubles (case does not count). */
export function parseTags(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/[,\n;#]+/)) {
    const t = raw.trim();
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t.slice(0, 60));
  }
  return out;
}

export function suggestTags(catalog: Catalog | null | undefined, typed: string, have: string[], limit = 8): string[] {
  if (!catalog) return [];
  const last = typed.split(/[,\n;#]+/).pop()?.trim().toLowerCase() ?? '';
  const taken = new Set(have.map((t) => t.toLowerCase()));
  return catalog.tags
    .filter((t) => !taken.has(t.name.toLowerCase()) && (last === '' || t.name.toLowerCase().includes(last)))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((t) => t.name);
}
