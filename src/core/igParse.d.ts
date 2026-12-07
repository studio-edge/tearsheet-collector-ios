export interface IgLeaf {
  kind: 'image' | 'video' | 'video-unreadable';
  url: string | null;
  width: number;
  height: number;
  poster: string | null;
  duration: number;
  alt?: string[];
}
export interface IgParsed {
  ok: boolean;
  code: string | null;
  author: string;
  caption: string;
  items: (IgLeaf & { url: string })[];
  videosUnreadable: number;
}
export function isInstagramHost(hostname: string): boolean;
export function postRefFromUrl(url: string): { kind: 'p' | 'reel' | 'tv'; code: string } | null;
export function shortcodeToMediaId(code: string): string | null;
export function leafOf(m: unknown): IgLeaf | null;
export function mediaOf(json: unknown): unknown;
export function mediaFromPageBlocks(texts: string[], code: string): { items: unknown[] } | null;
export function parsePost(json: unknown, wantedCode?: string | null): IgParsed;
