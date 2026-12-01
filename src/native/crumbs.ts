// Breadcrumbs (round 4): short lines that the app writes to Documents/crumbs.log, with synchronous file calls so that a line
// written just before an error or a kill is on the disk. They answer: did the process end (a new process id), or was the
// root view mounted again (mount counters)? The Diagnostics screen shows the last lines and the CI run keeps the file.
import { File, Paths } from 'expo-file-system';

/** A random id for this process run (a new id in the log = a new process). */
export const PROCESS_ID = Math.random().toString(36).slice(2, 8);
const counters: Record<string, number> = {};

function file(): File {
  return new File(Paths.document, 'crumbs.log');
}

export function crumb(message: string): void {
  try {
    const f = file();
    const old = f.exists ? f.textSync() : '';
    const keep = old.length > 20_000 ? old.slice(old.length - 12_000) : old;
    f.writeSync(`${keep}${new Date().toISOString().slice(11, 23)} ${PROCESS_ID} ${message}\n`);
  } catch {
    /* breadcrumbs must never break the app */
  }
}

/** Counts how often a view was mounted in this process and writes the count. */
export function mounted(name: string): void {
  counters[name] = (counters[name] ?? 0) + 1;
  crumb(`mount ${name} #${counters[name]}`);
}

export function crumbTail(n = 25): string[] {
  try {
    const f = file();
    return f.exists ? f.textSync().split('\n').filter(Boolean).slice(-n) : [];
  } catch {
    return [];
  }
}

/** Global JavaScript error handler: writes the error text, then lets the old handler run. */
export function installErrorCrumbs(): void {
  try {
    const eu = (globalThis as unknown as { ErrorUtils?: { getGlobalHandler(): (e: Error, fatal?: boolean) => void; setGlobalHandler(h: (e: Error, fatal?: boolean) => void): void } }).ErrorUtils;
    if (!eu) return;
    const old = eu.getGlobalHandler();
    eu.setGlobalHandler((e, fatal) => {
      crumb(`GLOBAL ERROR fatal=${String(fatal)} ${String(e?.message)} ${String(e?.stack ?? '').slice(0, 400).replace(/\n/g, ' | ')}`);
      old(e, fatal);
    });
  } catch {
    /* ignore */
  }
}
