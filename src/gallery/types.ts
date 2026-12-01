// Types of the phone gallery (what this phone saved). Pure TypeScript.
import type { GroupInfo, ItemSource } from '../core/types';

export type GalleryState = 'waiting' | 'uploading' | 'in-library' | 'failed';
export type GalleryKind = 'image' | 'video' | 'link' | 'file';

/** The fields a person can change. */
export interface EditPatch {
  folderId?: string | null;
  folderPath?: string[] | null;
  tags?: string[];
  rating?: number;
  notes?: string;
}

export interface GalleryRecord {
  id: string;
  createdAt: number;
  name: string;
  kind: GalleryKind;
  state: GalleryState;
  /** Words for the screen: "In the library since ...". */
  stateText: string;
  reason?: string;
  libraryAt?: number | null;
  libraryName?: string | null;
  folderId?: string | null;
  folderPath?: string[] | null;
  tags: string[];
  rating: number;
  notes: string;
  sourceUrl?: string | null;
  pageUrl?: string | null;
  author?: string | null;
  caption?: string | null;
  group?: GroupInfo | null;
  width?: number;
  height?: number;
  duration?: number;
  /** The local file while the phone still has it. */
  mediaPath?: string | null;
  /** After the upload is in the library the phone removes its copy (queue rule). */
  mediaGone?: boolean;
  thumbPath?: string | null;
  thumbTried?: boolean;
  source: ItemSource;
  /** The person changed folder, tags, stars or note here. */
  userEdited?: boolean;
  /** Words under the item when an edit stays on the phone. */
  editNote?: string | null;
  /** An edit not yet sent to the server. */
  pendingPatch?: EditPatch | null;
  /** Signature of the fields that come from the queue (change detection). */
  sig?: string;
}

export type SortKey = 'newest' | 'oldest' | 'name';

export interface GalleryQuery {
  sort?: SortKey;
  /** Folder path text, "A / B". An item in a sub-folder matches too. */
  folder?: string | null;
  tag?: string | null;
  minStars?: number;
  kind?: GalleryKind | null;
  state?: GalleryState | null;
  search?: string;
}

/** One tile of the grid: one item, or a carousel as one tile. */
export interface Tile {
  key: string;
  cover: GalleryRecord;
  records: GalleryRecord[];
  count: number;
  state: GalleryState;
}

export type EditResult = 'sent' | 'pending' | 'phone-only' | 'missing';
