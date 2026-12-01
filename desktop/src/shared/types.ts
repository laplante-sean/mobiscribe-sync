// Types shared by main, preload and renderer. Keep this file free of runtime imports.

export type DeviceState =
  | 'adb-missing' // no adb binary found / it failed to run
  | 'no-device'
  | 'unauthorized' // plugged in but the USB-debugging prompt hasn't been accepted
  | 'offline'
  | 'multiple' // more than one device; we refuse to guess
  | 'connected';

export interface DeviceStatus {
  state: DeviceState;
  adbPath: string | null;
  serial?: string;
  model?: string;
  androidVersion?: string;
  batteryPercent?: number;
  charging?: boolean;
  nNoteVersion?: string;
  locked?: boolean; // keyguard showing -> backup confirmation can't be automated
  error?: string;
  checkedAt: number;
}

export interface NetAuditSnapshot {
  allowed: number;
  blocked: number;
  lastBlocked: string[]; // most recent blocked URLs (for the UI badge / debugging)
}

export interface AppInfo {
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  userData: string;
}

export type ThemeSetting = 'auto' | 'light' | 'dark'; // auto = follow the OS (default)

/** Which handwriting transcription to show/use by default: the tablet's own (MyScript) or this app's OCR. */
export type TextSource = 'device' | 'app';

export interface Settings {
  adbPath: string | null; // null = auto-detect
  theme: ThemeSetting;
  textSource: TextSource; // default tab in the viewer, default for search ranking/exports
  ocrAuto: boolean; // recognize new/changed pages automatically after sync
  bluetoothAuto: boolean; // look for the tablet app over Bluetooth while open, and import what it sends
  usbStorageAuto: boolean; // import new nNote backups automatically when the tablet/SD card shows up as USB storage
  exportDir: string | null; // last folder used for exports
  exportPrefs: ExportPrefs;
  issueDestinations: IssueDestination[]; // where "Send to issue tracker" can go
  issueFolders: Record<string, string>; // nNote folder path ("/Work/") -> destination id (subfolders inherit)
}

// ---------------------------------------------------------------- send to issue tracker (browser hand-off)

export type IssueHost = 'github' | 'gitlab' | 'gitea';

export interface IssueDestination {
  id: string;
  name: string; // shown in the picker, e.g. "Work – meetings"
  host: IssueHost;
  baseUrl: string; // "https://github.com", "https://gitlab.com", "https://gitea.example.com"
  project: string; // "owner/repo" or "group/subgroup/project"
  labels: string; // comma-separated, applied when the issue is created (GitHub, GitLab)
}

export interface IssueDraftRequest {
  notebookUuid: string;
  range: string; // like ExportRequest.range
  textSource: TextSource;
}

export interface IssueDraft {
  ok: boolean;
  error?: string;
  title: string;
  body: string;
  pageIdx: number[]; // 0-based
  destinationId: string | null; // default for the notebook's folder
}

export interface IssueOpenRequest extends IssueDraftRequest {
  destinationId: string;
  title: string;
  body: string;
  image: boolean; // copy the page picture(s) to the clipboard
  background: boolean;
  rememberFolder: boolean; // make this the default destination for the notebook's folder
}

export interface IssueOpenResult {
  ok: boolean;
  error?: string;
  bodyInUrl: boolean; // false: the text was too long for a URL; copy it with copyIssueText
  image: 'all' | 'first' | null; // what's on the clipboard
}

// ---------------------------------------------------------------- export

export type ExportFormat = 'pdf' | 'png' | 'md' | 'docx';
export type ExportPaper = 'tablet' | 'letter' | 'a4'; // tablet = exact page size at 300 dpi

/** Remembered between exports. */
export interface ExportPrefs {
  format: ExportFormat;
  paper: ExportPaper;
  background: boolean; // include page templates/covers
  scale: 1 | 2 | 3; // PNG pixel scale (1 = tablet resolution, 1404×1872)
  searchable: boolean; // PDF: add an invisible text layer
  includeImages: boolean; // Markdown/Word: include page pictures
}

export interface ExportRequest extends ExportPrefs {
  notebookUuid: string;
  range: string; // 1-based, e.g. "1-3, 5"; "" = all pages
  textSource: TextSource; // which transcription text exports use (UI default = settings.textSource)
}

export interface ExportProgress {
  done: number;
  total: number;
  message: string;
}

export interface ExportResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  paths: string[]; // written files
}

// ---------------------------------------------------------------- library

export interface FolderSummary {
  path: string; // "/", "/Work/"
  name: string;
}

export interface NotebookSummary {
  uuid: string;
  title: string;
  folderPath: string;
  landscape: boolean;
  created: number | null;
  modified: number | null;
  pageCount: number;
  size: number;
  inTrash: boolean; // in nNote's recycle bin
  removed: boolean; // no longer on the device (kept here)
  coverSha256: string | null;
  lastChangedRun: number;
  firstSeenRun: number;
}

export interface PageSummary {
  uuid: string;
  idx: number;
  backgroundId: number | null;
  landscape: boolean;
  created: number | null;
  bookmarked: boolean;
  memo: string | null;
  layerCount: number;
  previewSha256: string | null;
  deviceOcr: string | null;
  parseError: string | null;
}

/** Tablet / SD card visible as USB storage with nNote backups (no adb). */
/** Bluetooth sync (the tablet app's "Start Bluetooth sync" screen), for the Import dialog. */
export interface BluetoothStatus {
  state: 'off' | 'looking' | 'receiving' | 'unavailable';
  text: string;
  last?: number; // when the last transfer finished (ms)
  fraction?: number; // 0..1 while receiving
}

/** What the page's Web Bluetooth pull returns to the main process (src/renderer/src/bluetooth.ts). */
export interface BluetoothPullResult {
  status: 'none' | 'nothing' | 'received' | 'failed' | 'unavailable';
  tablet?: string;
  name?: string;
  notebooks?: number;
  data?: Uint8Array;
  seconds?: number;
  error?: string;
}

export interface UsbStorageStatus {
  auto: boolean;
  error: string | null;
  sources: {
    id: string;
    device: string; // "WAVE", "E:"
    storage: string;
    kind: 'mtp' | 'drive' | 'gvfs';
    notebooks: number;
    newestBackup: number | null; // ms
    imported: boolean; // this exact backup was already imported
  }[];
}

/** How notebooks arrived: USB (adb backup), an SD card / folder of .note files, or Bluetooth (companion app). */
export type SyncSource = 'usb' | 'sdcard' | 'bluetooth' | 'usbstorage';

export interface SyncRun {
  id: number;
  startedAt: number;
  finishedAt: number | null;
  status: 'running' | 'ok' | 'error' | 'cancelled';
  deviceModel: string | null;
  source: SyncSource;
  backupBytes: number | null;
  filesTotal: number | null;
  filesNew: number | null;
  notebooksNew: number | null;
  notebooksUpdated: number | null;
  notebooksRemoved: number | null;
  error: string | null;
}

export interface LibrarySnapshot {
  folders: FolderSummary[];
  notebooks: NotebookSummary[];
  lastRun: SyncRun | null;
}

export type SyncStage =
  | 'idle'
  | 'preparing' // checking device, waking screen
  | 'confirming' // driving the on-device "Back up my data" dialog
  | 'transferring' // backup stream arriving over USB
  | 'indexing' // unpacking + storing + indexing
  | 'done'
  | 'error'
  | 'cancelled';

export interface SyncProgress {
  stage: SyncStage;
  message: string;
  bytes?: number;
  startedAt?: number;
  run?: SyncRun;
}

// ---------------------------------------------------------------- page viewer

export interface PageLayerInfo {
  uuid: string;
  name: string;
  visible: boolean; // visibility saved on the tablet
  error: string | null;
}

export interface PageLinkInfo {
  /** Hotspot as fractions of the page's width/height (for HTML overlay positioning). */
  x: number;
  y: number;
  w: number;
  h: number;
  targetPage: string;
  targetIdx: number | null; // null = page not in this notebook any more
}

export interface PageView {
  notebookUuid: string;
  pageUuid: string;
  idx: number;
  pageCount: number;
  width: number; // device px
  height: number;
  landscape: boolean;
  version: string; // changes when the page's content changes (cache-busting for URLs)
  layers: PageLayerInfo[];
  links: PageLinkInfo[];
  /** Why vector rendering isn't available (UI then shows the tablet's own image), or null. */
  fallback: string | null;
  hasBackground: boolean;
  previewSha256: string | null;
  bookmarked: boolean;
  memo: string | null;
  deviceOcr: string | null;
}

/** Vector ink (transparent SVG) for a page, served by the msync: protocol. */
export const pageInkUrl = (v: Pick<PageView, 'notebookUuid' | 'pageUuid' | 'version'>, hidden: string[] = []): string =>
  `msync://page/${v.notebookUuid}/${v.pageUuid}/ink.svg?v=${v.version}${hidden.length ? `&hide=${hidden.join(',')}` : ''}`;

/** Page background (template/cover) with the ink removed. */
export const pageBgUrl = (v: Pick<PageView, 'notebookUuid' | 'pageUuid' | 'version'>): string =>
  `msync://page/${v.notebookUuid}/${v.pageUuid}/bg.png?v=${v.version}`;

// ---------------------------------------------------------------- OCR (this app's handwriting recognition)

export interface OcrLine {
  /** Line box as fractions of the page width/height (for highlighting on the page). */
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  confidence: number; // 0..1, rough
  typed?: boolean; // a text box typed on the tablet (exact text)
}

export interface PageOcr {
  status: 'ok' | 'queued' | 'running' | 'error' | 'unavailable' | 'none';
  text: string;
  lines: OcrLine[];
  model: string | null;
  ms: number | null;
  updatedAt: number | null;
  error: string | null;
  stale: boolean; // page changed since this text was produced (re-recognition pending)
}

export interface OcrStatus {
  available: boolean; // model files present
  model: string;
  running: boolean;
  done: number; // pages finished in the current batch
  total: number; // pages in the current batch
  current: { notebookUuid: string; pageUuid: string } | null;
}

// ---------------------------------------------------------------- search

export type SearchSource = 'device' | 'app' | 'title' | 'memo';

export interface SearchHit {
  notebookUuid: string;
  notebookTitle: string;
  folderPath: string;
  pageUuid: string | null; // null = the notebook title/folder matched
  pageIdx: number | null;
  inTrash: boolean;
  removed: boolean;
  /** One snippet per source that matched. Matched words are wrapped in \u0001 … \u0002. */
  matches: { source: SearchSource; snippet: string }[];
}

export interface SearchResults {
  query: string;
  hits: SearchHit[];
  total: number;
  truncated: boolean;
}

/** URL for a stored file (e.g. a page preview PNG), served by the app's local msync: protocol. */
export const blobUrl = (sha256: string): string => `msync://blob/${sha256}`;

// ---------------------------------------------------------------- log

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  t: number; // ms
  level: LogLevel;
  scope: string; // "sync", "usb", "ocr", "device", …
  msg: string;
}

/** The API exposed on `window.msync` by the preload script. */
export interface MsyncApi {
  getAppInfo(): Promise<AppInfo>;
  getDeviceStatus(): Promise<DeviceStatus>;
  refreshDevice(): Promise<DeviceStatus>;
  onDeviceStatus(cb: (s: DeviceStatus) => void): () => void;
  getNetAudit(): Promise<NetAuditSnapshot>;
  onNetAudit(cb: (s: NetAuditSnapshot) => void): () => void;
  getSettings(): Promise<Settings>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  getLibrary(): Promise<LibrarySnapshot>;
  getPages(notebookUuid: string): Promise<PageSummary[]>;
  getRuns(): Promise<SyncRun[]>;
  getPageView(notebookUuid: string, pageUuid: string): Promise<PageView | null>;
  exportPages(req: ExportRequest): Promise<ExportResult>;
  onExportProgress(cb: (p: ExportProgress) => void): () => void;
  /** Compose an issue from pages (recognizes them first when this app's text is chosen; progress via onExportProgress). */
  draftIssue(req: IssueDraftRequest): Promise<IssueDraft>;
  /** Put the page picture(s) on the clipboard and open the prefilled New-issue page in the user's browser. */
  openIssue(req: IssueOpenRequest): Promise<IssueOpenResult>;
  copyIssueText(text: string): Promise<void>;
  /** Copy one page's picture (0-based index) or all selected pages as one picture. */
  copyIssueImage(req: IssueDraftRequest & { background: boolean; page: number | 'all' }): Promise<boolean>;
  revealFile(path: string): Promise<void>;
  getPageOcr(notebookUuid: string, pageUuid: string): Promise<PageOcr>;
  runOcr(notebookUuid: string | null, pageUuid: string | null, force: boolean): Promise<void>;
  getOcrStatus(): Promise<OcrStatus>;
  onOcrStatus(cb: (s: OcrStatus) => void): () => void;
  onOcrPage(cb: (p: { notebookUuid: string; pageUuid: string }) => void): () => void;
  search(query: string): Promise<SearchResults>;
  /** Choose a folder (SD card) or files and import the nNote notebooks found there. */
  importNotes(kind: 'folder' | 'files'): Promise<{ ok: boolean; cancelled?: boolean; count: number; error?: string }>;
  getUsbStorage(): Promise<UsbStorageStatus>;
  onUsbStorage(cb: (s: UsbStorageStatus) => void): () => void;
  /** Import a detected USB-storage source now (null = all). */
  importUsbStorage(id: string | null): Promise<number>;
  getBluetooth(): Promise<BluetoothStatus>;
  onBluetooth(cb: (s: BluetoothStatus) => void): () => void;
  /** Page -> main: progress text while a Bluetooth transfer runs. */
  bluetoothProgress(text: string, fraction?: number): void;
  onLibraryChanged(cb: () => void): () => void;
  startSync(): Promise<boolean>;
  cancelSync(): Promise<void>;
  getSyncProgress(): Promise<SyncProgress>;
  onSyncProgress(cb: (p: SyncProgress) => void): () => void;
  getLog(): Promise<LogEntry[]>;
  /** New log entries, in batches. */
  onLog(cb: (entries: LogEntry[]) => void): () => void;
  clearLog(): Promise<void>;
  copyLog(): Promise<void>;
  revealLogFile(): Promise<void>;
}

export const IPC = {
  appInfo: 'app:info',
  deviceGet: 'device:get',
  deviceRefresh: 'device:refresh',
  deviceStatus: 'device:status', // main -> renderer event
  netGet: 'net:get',
  netAudit: 'net:audit', // main -> renderer event
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  libraryGet: 'library:get',
  libraryPages: 'library:pages',
  libraryRuns: 'library:runs',
  pageView: 'page:view',
  exportStart: 'export:start',
  exportProgress: 'export:progress', // main -> renderer event
  revealFile: 'file:reveal',
  issueDraft: 'issue:draft',
  issueOpen: 'issue:open',
  issueCopyText: 'issue:copy-text',
  issueCopyImage: 'issue:copy-image',
  ocrGet: 'ocr:get',
  ocrRun: 'ocr:run',
  ocrStatusGet: 'ocr:status-get',
  ocrStatus: 'ocr:status', // main -> renderer event
  ocrPage: 'ocr:page', // main -> renderer event: a page's text changed
  search: 'search:query',
  importPick: 'import:pick',
  bluetoothGet: 'bluetooth:get',
  bluetoothStatus: 'bluetooth:status', // main -> renderer event
  bluetoothProgress: 'bluetooth:progress', // renderer -> main
  usbGet: 'usb:get',
  usbStatus: 'usb:status', // main -> renderer event
  usbImport: 'usb:import',
  libraryChanged: 'library:changed', // main -> renderer event
  syncStart: 'sync:start',
  syncCancel: 'sync:cancel',
  syncGet: 'sync:get',
  syncProgress: 'sync:progress', // main -> renderer event
  logGet: 'log:get',
  logEntries: 'log:entries', // main -> renderer event
  logClear: 'log:clear',
  logCopy: 'log:copy',
  logReveal: 'log:reveal',
} as const;
