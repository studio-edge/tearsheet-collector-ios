// One line of words per queue item for the Queue screen. Pure code.
import type { QueueItem } from './types';

export function describeItem(it: QueueItem): { title: string; state: string } {
  let title = it.meta?.name ?? it.pending?.name;
  if (!title) {
    title = it.source.type === 'file' ? (it.source.originalName ?? it.id.slice(0, 8)) : it.source.url;
  }
  let state: string;
  if (it.status === 'done') {
    state = it.libraryAt
      ? `In the library since ${new Date(it.libraryAt).toISOString().replace('T', ' ').slice(0, 16)}${it.libraryName ? ` (${it.libraryName})` : ''}`
      : 'In the library';
  } else if (it.status === 'attention') state = `Needs attention: ${it.reason ?? 'unknown reason'}`;
  else if (it.status === 'retry') state = `Waiting to try again (try ${it.retries}): ${it.reason ?? ''}`;
  else if (it.phase === 'uploaded') state = 'Uploaded. Waiting for the PC to add it.';
  else if (it.phase === 'created') state = 'Uploading';
  else if (it.phase === 'prepared') state = 'Ready to send';
  else state = it.source.type === 'link' ? 'Reading the link' : it.source.type === 'remote' ? 'Downloading' : 'Preparing';
  return { title, state };
}

/** The last lines of an item history as short text (queue screen, item view). */
export function historyLines(it: { history?: { t: number; step: string; result: string; http?: number; bytes?: number; exists?: boolean; error?: string }[] }, n = 5): string[] {
  return (it.history ?? []).slice(-n).map((h) => {
    const time = new Date(h.t).toISOString().slice(11, 19);
    const bits = [h.http ? `HTTP ${h.http}` : '', h.bytes ? `${h.bytes} bytes` : '', h.exists === undefined ? '' : h.exists ? 'file there' : 'NO FILE', h.error ?? ''].filter(Boolean).join(', ');
    return `${time} ${h.step}: ${h.result}${bits ? ' (' + bits + ')' : ''}`;
  });
}
