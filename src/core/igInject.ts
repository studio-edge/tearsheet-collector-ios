// The script that the hidden reader web view runs inside a post page (generated from igParse.js and igRunner.js).
import { IG_PAGE_SCRIPT } from './igInjected.generated';

/** mode 'post' reads a post page; mode 'probe' only reports the state of the page path (used after a sign-out). */
export function pageScript(mode: 'post' | 'probe' | 'public'): string {
  return `window.__IG_MODE=${JSON.stringify(mode)};\n${IG_PAGE_SCRIPT}`;
}
