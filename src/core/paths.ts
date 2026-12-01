// Path forms (fix round 3). On a real iPhone the same folder has several spellings:
//   /private/var/mobile/Containers/Shared/AppGroup/<UUID>        (the native container lookup)
//   file:///var/mobile/Containers/Shared/AppGroup/<UUID>/        (Expo Paths and Directory.uri)
// /var is a link to /private/var. A simulator has no such pair. An install of the app (a new signing, AltStore refresh,
// a new install) gets new container UUIDs, so a path stored by an earlier run points to a folder that is gone.
// These pure functions compare paths by their canonical form and move a stored path to the container of the current run.

const CONTAINER = /(\/Containers\/(?:Data\/Application|Shared\/AppGroup)\/)([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})/;

/** The plain path: no file:// scheme, no /private prefix, percent codes decoded, no double or trailing slash. */
export function canonicalPath(p: string): string {
  let s = String(p);
  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\//i, '');
    try {
      s = decodeURIComponent(s);
    } catch {
      /* keep as it is */
    }
  }
  s = s.replace(/\/{2,}/g, '/');
  if (s.startsWith('/private/var/') || s === '/private/var') s = s.slice('/private'.length);
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s;
}

/**
 * The form that the queue stores: a path inside a container becomes "doc:<relative>" (app data, Documents) or "grp:<relative>"
 * (App Group). It has no container id, so it survives a new install (a new container id) and any spelling (/private/var).
 * Other paths stay as they are.
 */
export function toStoredPath(p: string, roots: { doc?: string | null; grp?: string | null }): string {
  if (/^(doc|grp):/.test(p)) return p;
  const c = canonicalPath(p);
  for (const [tag, r] of [['doc', roots.doc], ['grp', roots.grp]] as const) {
    if (!r) continue;
    const base = canonicalPath(r);
    if (c === base) return `${tag}:`;
    if (c.startsWith(base + '/')) return `${tag}:${c.slice(base.length + 1)}`;
  }
  return p;
}

/** The absolute path (with file://) of a stored path in this run. A legacy absolute path of an earlier install is rebased. */
export function fromStoredPath(p: string, roots: { doc?: string | null; grp?: string | null }): string {
  const m = /^(doc|grp):(.*)$/.exec(p);
  if (!m) return rebaseContainer(p, [roots.doc, roots.grp]);
  const base = m[1] === 'doc' ? roots.doc : roots.grp;
  if (!base) return p;
  const b = base.replace(/\/+$/, '');
  return m[2] ? `${b}/${m[2]}` : b;
}

/** True when both texts name the same file or folder (the same canonical form). */
export function samePath(a: string, b: string): boolean {
  return canonicalPath(a) === canonicalPath(b);
}

/** Every spelling worth checking in a diagnostic: as given, plain, with /private, with file://. */
export function pathVariants(p: string): string[] {
  const plain = canonicalPath(p);
  const list = [p, plain, plain.startsWith('/var/') ? '/private' + plain : plain, 'file://' + plain];
  return [...new Set(list)];
}

/** The container kind and id of a path: {kind: 'Data/Application' | 'Shared/AppGroup', uuid}, or null. */
export function containerOf(p: string): { kind: string; uuid: string } | null {
  const m = CONTAINER.exec(canonicalPath(p));
  return m ? { kind: m[1].slice('/Containers/'.length, -1), uuid: m[2].toUpperCase() } : null;
}

/**
 * Moves a stored absolute path to the containers of the current run. `roots` are paths inside the current containers
 * (for example Paths.document and the App Group folder, in any spelling). A path whose container id differs from the
 * current one of the same kind gets the current id. Other paths stay as they are. The spelling (file://, /private) is kept.
 */
export function rebaseContainer(p: string, roots: (string | null | undefined)[]): string {
  const own = containerOf(p);
  if (!own) return p;
  for (const r of roots) {
    if (!r) continue;
    const cur = containerOf(r);
    if (cur && cur.kind === own.kind && cur.uuid !== own.uuid) {
      return p.replace(new RegExp(own.uuid, 'i'), cur.uuid);
    }
  }
  return p;
}
