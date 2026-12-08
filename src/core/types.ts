// Shared types of the phone core. Constants copy INBOX_CONTRACT.md (v1). Pure TypeScript.

export const CONTRACT_V = 1;
export const SINGLE_MAX = 52_428_800; // single PUT up to 50 MB (phone rule)
export const PART_SIZE = 52_428_800;
export const FILE_MAX = 209_715_200;
/** The inbox refuses a file over 200 MB (INBOX_CONTRACT.md: `MEDIA_MAX` 209,715,200 bytes, error TOO_LARGE, HTTP 413). */
export const INBOX_MAX_BYTES = 209_715_200;
export const RETRY_WAITS_MS = [5_000, 30_000, 120_000, 600_000, 1_800_000]; // then every 30 min

export type ItemKind = 'image' | 'video' | 'file' | 'link';
export type ItemSource = 'share' | 'import-center' | 'photos' | 'files' | 'safari';

export interface GroupInfo {
  key: string;
  index: number;
  count: number;
}

export interface ItemMeta {
  v: 1;
  id: string;
  kind: ItemKind;
  name: string;
  fileName?: string;
  mime?: string;
  size?: number;
  sha256?: string;
  width?: number;
  height?: number;
  duration?: number;
  sourceUrl?: string | null;
  pageUrl?: string | null;
  author?: string | null;
  caption?: string | null;
  tags?: string[];
  folderId?: string | null;
  folderPath?: string[] | null;
  notes?: string;
  rating?: number;
  capturedAt: number;
  group?: GroupInfo | null;
  source: ItemSource;
  app: { version: string; build: string };
}

export type ServerStatus =
  | 'uploading'
  | 'ready'
  | 'claimed'
  | 'in-library'
  | 'rejected'
  | 'deleted'
  | 'expired';

export interface UploadInfo {
  mode: 'none' | 'single' | 'multipart' | 'done';
  partSize: number | null;
  partCount: number | null;
  parts: { n: number; size: number }[] | null;
}

export interface ItemState {
  id: string;
  status: ServerStatus;
  attempts: number;
  message: string | null;
  libraryAt: number | null;
  libraryName: string | null;
  assetId: string | null;
  updatedAt?: number;
}

/** Details the user chose in "Add Details" (or defaults of "Auto Save"). */
export interface Details {
  folderId?: string | null;
  folderPath?: string[] | null;
  tags?: string[];
  rating?: number;
  notes?: string;
}

// ---- queue ----

/** Where an item is on its way. Each phase ends when its result is stored on disk. */
export type Phase =
  | 'new' // nothing done yet (link not resolved, or local file not measured)
  | 'prepared' // local file exists, sha256 known, meta complete
  | 'created' // server knows the item (P5 done)
  | 'sending' // round 9: the bytes are handed to an iOS background session; iOS sends them, also when the app is not in front
  | 'uploaded' // bytes complete on the server, waiting for the desktop
  | 'done'; // in-library

export type QStatus = 'queued' | 'retry' | 'attention' | 'done';

export type Source =
  | { type: 'file'; path: string; originalName?: string; mime?: string }
  | { type: 'link'; url: string; page?: string; bookmark?: boolean; title?: string }
  | { type: 'remote'; url: string; pageUrl?: string; headers?: Record<string, string>; /** Round 12: lower variants of the same video (largest first), the last fallback. */ alt?: string[]; /** Round 12: nominal bitrate of the chosen variant (for the error record). */ bitrate?: number };

/** One line of the history of an item (diagnostics, fix round 2): each step with time, result, HTTP status, bytes, path. */
export interface HistoryLine {
  t: number;
  step: string;
  result: string;
  http?: number;
  bytes?: number;
  path?: string;
  exists?: boolean;
  /** The result JSON of the native module, as text. */
  native?: string;
  /** Round 9: speed of a download or an upload in MB/s (bytes / seconds of this step). */
  mbps?: number;
  error?: string;
}

export interface QueueItem {
  /** The link that this item came from (Try again starts the chain from it again). */
  linkUrl?: string;
  history?: HistoryLine[];
  id: string;
  createdAt: number;
  phase: Phase;
  status: QStatus;
  /** What to do in phase `new`. */
  source: Source;
  details: Details;
  itemSource: ItemSource;
  /** Local file (in the app folder or the App Group) once known. */
  localPath?: string;
  meta?: ItemMeta;
  upload?: UploadInfo;
  /** Slide info from a resolved Instagram post. */
  pending?: {
    group?: GroupInfo;
    author?: string;
    caption?: string;
    pageUrl?: string;
    name?: string;
    kind?: ItemKind;
    sourceUrl?: string;
    /** Round 9: preview address (cover of a video), length in seconds, the real slide number and count of the post, the slide he shared from. */
    cover?: string;
    duration?: number;
    slideNo?: number;
    slideCount?: number;
    sharedIndex?: number;
  };
  retries: number;
  /** The server dropped the item (expired or deleted): "Try again" makes a new server id. */
  gone?: boolean;
  hashFails?: number;
  /** How often a missing file made the phone fetch it again from the link. */
  refetches?: number;
  urlRefreshed?: boolean;
  nextAt: number;
  reason?: string;
  libraryAt?: number | null;
  libraryName?: string | null;
  /** The share record folder to remove after `done`. */
  recordDir?: string;
  /** Round 9: waits for the selection page of its share (the queue does not run it). Released at once by Save, or after 2 minutes without a page. */
  hold?: boolean;
  holdAt?: number;
  /** Round 9: when the upload was handed to iOS. */
  handedAt?: number;
}

export interface Pairing {
  serverUrl: string;
  phoneId: string;
  personName: string;
  pairedAt: number;
}

export interface Settings {
  serverUrl: string;
  /** 'details' = Add Details; 'auto' = Auto Save. */
  saveMode: 'details' | 'auto';
  /** Instagram links always use Auto Save (GUESS). */
  autoForInstagram: boolean;
  otaUrl: string;
  /** Test only: when set, requests to https://www.instagram.com/ go to this address (the mock server of the simulator tests). */
  testHost: string;
  /** Test only (the CI simulator build): the selection grid of build-15 and build-16, to show the fault of 2026-12-08 again. */
  legacyGrid?: boolean;
  /** Test only (the CI simulator build): a small inbox limit, so that a mock file is "over the limit". */
  testMaxBytes?: number;
  /** Test only: move downloaded files with the JavaScript File.move of expo-file-system (the old way), to reproduce a fault. */
  legacyMove: boolean;
  otaEnabled: boolean;
  /** Gallery grid: pictures per row (M3b). */
  gridColumns: number;
  /** Save step of the Photos, Files and Import Center parts (M3b): 'details' or 'auto'. */
  importMode: 'details' | 'auto';
  /** Look for links on the clipboard when the Import Center opens (J25, default off). */
  checkClipboard: boolean;
  /** Round 9: "Save without asking" (default off). On = a share goes through at once, without the selection page. */
  saveWithoutAsking: boolean;
  /** Round 9: how many files of one share download at the same time (measured; default 4). */
  shareParallel?: number;
  /** Round 9: test switch: downloads always use the iOS background session (default: foreground while the app is in front). */
  forceBackgroundDownload?: boolean;
  /** Round 9: the folder of the last selection page (remembered). */
  lastFolderId: string | null;
  lastFolderPath: string[] | null;
}

export const DEFAULT_SETTINGS: Settings = {
  serverUrl: 'https://team.studioedge.in',
  saveMode: 'details',
  autoForInstagram: true,
  otaUrl: '',
  testHost: '',
  legacyMove: false,
  otaEnabled: false,
  gridColumns: 3,
  importMode: 'details',
  checkClipboard: false,
  saveWithoutAsking: false,
  lastFolderId: null,
  lastFolderPath: null,
};

export interface CatalogFolder {
  id: string;
  parentId: string | null;
  name: string;
}

export interface Catalog {
  v?: number;
  libraryId?: string;
  libraryName?: string;
  publishedAt?: number;
  folders: CatalogFolder[];
  tags: { name: string; count: number }[];
  etag?: string;
}
