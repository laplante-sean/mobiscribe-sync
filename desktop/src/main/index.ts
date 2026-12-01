import { installNodeNetGuard } from './node-net-guard';
installNodeNetGuard(); // before anything else can open a socket
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, nativeTheme, protocol, session, shell } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { applyCommandLineLockdown, installSessionLockdown, lockDownWebContents, NetAudit } from './net-lockdown';
import { DeviceMonitor } from './device-monitor';
import { SettingsStore } from './settings';
import { Library } from './library/library';
import { isSha256 } from './library/blobs';
import { SyncService } from './sync';
import { PageService } from './pages';
import { ExportService } from './export';
import { OcrService } from './ocr/service';
import { SearchIndex } from './search';
import { BluetoothSync } from './bluetooth-sync';
import { UsbStorageWatcher } from './usb-watcher';
import { IssueService } from './issue';
import { captureConsole, formatEntry, log } from './log';
import { sanitizeDestinations, sanitizeIssueFolders } from './settings';
import { sanitizeExportPrefs } from './settings';
import { IPC, type AppInfo, type ExportRequest, type IssueDraftRequest, type IssueOpenRequest, type ExportResult, type Settings, type ThemeSetting } from '../shared/types';

// Dev server URL is injected by electron-vite in dev only. Its origin is the only non-file
// origin the lockdown will ever allow.
const DEV_URL = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL || null : null;
const DEV_ORIGIN = DEV_URL ? new URL(DEV_URL).origin : null;

// Env hooks for tests/agents (see AGENTS.md).
const AUDIT_FILE = process.env.MSYNC_NET_AUDIT ?? null;
const AUDIT_MS = Number(process.env.MSYNC_AUDIT_MS ?? 6000);
const SCREENSHOT = process.env.MSYNC_SCREENSHOT ?? null;
if (process.env.MSYNC_USER_DATA) app.setPath('userData', process.env.MSYNC_USER_DATA);

captureConsole();
log.setDir(path.join(app.getPath('userData'), 'logs'));
applyCommandLineLockdown(app, DEV_ORIGIN);
// Our local file protocol (library blobs). Must be registered before 'ready'.
protocol.registerSchemesAsPrivileged([{ scheme: 'msync', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const audit = new NetAudit();
const settings = new SettingsStore(path.join(app.getPath('userData'), 'settings.json'));
const devices = new DeviceMonitor(() => settings.get().adbPath);
const library = new Library(path.join(app.getPath('userData'), 'library'));
const sync = new SyncService(library, devices);
const pages = new PageService(library);
// OCR model files: bundled as extra resources when packaged; resources/models in dev (npm run fetch-models).
const MODELS_ROOT = app.isPackaged ? path.join(process.resourcesPath, 'models') : path.join(app.getAppPath(), 'resources', 'models');
const ocr = new OcrService(library, pages, MODELS_ROOT);
const search = new SearchIndex(library, ocr.modelKey);
search.ensure();
ocr.onSaved((p) => search.updateAppText(p.notebookUuid, p.pageUuid));
const exporter = new ExportService(library, pages, DEV_ORIGIN, ocr);
const bluetooth = new BluetoothSync(sync, () => settings.get().bluetoothAuto, path.join(app.getPath('userData'), 'bluetooth'));
// Test hook: MSYNC_ISSUE_LOG=<file> records the New-issue URL instead of opening the browser.
const issues = new IssueService(library, exporter, settings, async (url) => {
  if (process.env.MSYNC_ISSUE_LOG) {
    const items = await clipboard.read().catch(() => []);
    const png = items[0]?.types.includes('image/png') ? await items[0].getType('image/png') : null;
    const size = png instanceof Blob ? nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer())).getSize() : null;
    writeFileSync(process.env.MSYNC_ISSUE_LOG, `${url}\nclipboard: ${size ? `image ${size.width}x${size.height}` : (items[0]?.types.join(',') ?? 'empty')}\n`, { flag: 'a' });
  }
  else await shell.openExternal(url);
});
const usbStorage = new UsbStorageWatcher(library, sync, () => settings.get().usbStorageAuto);

let win: BrowserWindow | null = null;

// Theme: 'auto' follows the OS (Windows dark mode etc.). nativeTheme drives the renderer's
// prefers-color-scheme, which the CSS uses, plus native window chrome.
const BG = { light: '#f6f5f1', dark: '#1b1b19' };
function applyTheme(t: ThemeSetting): void {
  nativeTheme.themeSource = t === 'auto' ? 'system' : t;
}
const windowBg = (): string => (nativeTheme.shouldUseDarkColors ? BG.dark : BG.light);
applyTheme(settings.get().theme);
nativeTheme.on('updated', () => win?.setBackgroundColor(windowBg()));

function createWindow(): void {
  const [ww, wh] = (process.env.MSYNC_WINDOW_SIZE ?? '1280x860').split('x').map(Number);
  win = new BrowserWindow({
    width: ww || 1280,
    height: wh || 860,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'MobiScribe Sync',
    backgroundColor: windowBg(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  lockDownWebContents(win.webContents, DEV_ORIGIN);
  bluetooth.attach(win.webContents);
  win.once('ready-to-show', () => {
    if (!AUDIT_FILE && !SCREENSHOT) win?.show();
  });
  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'));

  if (SCREENSHOT) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        // Optional: run a UI action first (e.g. a click), then let it render.
        if (process.env.MSYNC_SCREENSHOT_JS) {
          const out: unknown = await win!.webContents.executeJavaScript(process.env.MSYNC_SCREENSHOT_JS).catch((e: Error) => `ERROR ${e.message}`);
          console.log('[screenshot-js]', JSON.stringify(out)?.slice(0, 2000));
          await new Promise((r) => setTimeout(r, 1500));
        }
        const img = await win!.webContents.capturePage();
        writeFileSync(SCREENSHOT, img.toPNG());
        app.quit();
      }, AUDIT_MS);
    });
  }
  if (AUDIT_FILE) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        writeFileSync(AUDIT_FILE, JSON.stringify({ requests: audit.log, device: devices.status }, null, 2));
        app.quit();
      }, AUDIT_MS);
    });
  }
}

const UUID = /^[0-9a-f-]{36}$/;
const IMMUTABLE = 'max-age=31536000, immutable'; // URLs carry a content hash/version

/**
 * Local-only protocol (no network):
 *   msync://blob/<sha256>                     a library file (only blobs the library knows)
 *   msync://page/<nb>/<page>/ink.svg?v&hide=  vector ink, transparent
 *   msync://page/<nb>/<page>/bg.png?v         page background with the ink removed
 */
function registerLocalProtocol(): void {
  const notFound = (): Response => new Response('Not found', { status: 404 });
  protocol.handle('msync', (req) => {
    try {
      const u = new URL(req.url);
      const parts = u.pathname.split('/').filter(Boolean);
      if (u.hostname === 'blob') {
        const sha = parts[0] ?? '';
        if (!isSha256(sha) || !library.hasBlob(sha)) return notFound();
        const data = readFileSync(library.blobs.pathOf(sha));
        return new Response(new Uint8Array(data), { headers: { 'content-type': sniffType(data), 'cache-control': IMMUTABLE } });
      }
      if (u.hostname === 'page' && parts.length === 3 && UUID.test(parts[0]!) && UUID.test(parts[1]!)) {
        const [nb, page, file] = parts as [string, string, string];
        if (file === 'ink.svg') {
          const hidden = (u.searchParams.get('hide') ?? '').split(',').filter((h) => UUID.test(h));
          const svg = pages.inkSvg(nb, page, hidden);
          return svg ? new Response(svg, { headers: { 'content-type': 'image/svg+xml', 'cache-control': IMMUTABLE } }) : notFound();
        }
        if (file === 'bg.png') {
          const png = pages.backgroundPng(nb, page);
          return png ? new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png', 'cache-control': IMMUTABLE } }) : notFound();
        }
      }
      return notFound();
    } catch (e) {
      console.error('[msync]', req.url, e);
      return new Response('Error', { status: 500 });
    }
  });
}

function sniffType(b: Buffer): string {
  if (b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x7b || b[0] === 0x5b) return 'application/json';
  return 'application/octet-stream';
}

const exportedPaths = new Set<string>();

/** Export: validate → save dialog (or MSYNC_EXPORT_DIR for tests) → render → remember prefs/folder. */
async function runExport(raw: ExportRequest): Promise<ExportResult> {
  try {
    const prefs = sanitizeExportPrefs(raw);
    const req: ExportRequest = {
      ...prefs,
      notebookUuid: String(raw.notebookUuid),
      range: String(raw.range ?? ''),
      textSource: raw.textSource === 'app' || raw.textSource === 'device' ? raw.textSource : settings.get().textSource,
    };
    const { baseName } = exporter.plan(req); // validates the range before any dialog
    const startDir = settings.get().exportDir ?? app.getPath('documents');
    let target: string | undefined;
    const testDir = process.env.MSYNC_EXPORT_DIR;
    const FILE_TYPES = { pdf: ['PDF', 'pdf'], md: ['Markdown', 'md'], docx: ['Word document', 'docx'] } as const;
    if (testDir) target = req.format === 'png' ? path.join(testDir, baseName) : path.join(testDir, `${baseName}.${FILE_TYPES[req.format][1]}`);
    else if (req.format !== 'png') {
      const [name, ext] = FILE_TYPES[req.format];
      const r = await dialog.showSaveDialog(win!, {
        title: `Export ${name}`,
        defaultPath: path.join(startDir, `${baseName}.${ext}`),
        filters: [{ name, extensions: [ext] }],
      });
      target = r.canceled ? undefined : r.filePath;
    } else {
      const r = await dialog.showOpenDialog(win!, {
        title: 'Choose a folder for the PNG files',
        defaultPath: startDir,
        properties: ['openDirectory', 'createDirectory'],
        buttonLabel: 'Export here',
      });
      target = r.canceled ? undefined : r.filePaths[0];
    }
    if (!target) return { ok: false, cancelled: true, paths: [] };
    settings.set({ exportPrefs: prefs, exportDir: req.format === 'png' ? target : path.dirname(target) });
    log.info('export', `Exporting ${baseName} as ${req.format.toUpperCase()} to ${target}`);
    const res = await exporter.run(req, { path: target }, (p) => win?.webContents.send(IPC.exportProgress, p));
    log.add(res.ok ? 'info' : 'error', 'export', res.ok ? `Wrote ${res.paths.length} file${res.paths.length === 1 ? '' : 's'}` : `Export failed: ${res.error}`);
    for (const p of res.paths) exportedPaths.add(p);
    return res;
  } catch (e) {
    log.error('export', `Export failed: ${(e as Error).message}`);
    return { ok: false, error: (e as Error).message, paths: [] };
  }
}

function registerIpc(): void {
  ipcMain.handle(IPC.appInfo, (): AppInfo => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: `${process.platform}/${process.arch}`,
    userData: app.getPath('userData'),
  }));
  ipcMain.handle(IPC.deviceGet, () => devices.status);
  ipcMain.handle(IPC.deviceRefresh, () => devices.refresh());
  ipcMain.handle(IPC.netGet, () => audit.snapshot());
  ipcMain.handle(IPC.settingsGet, () => settings.get());
  ipcMain.handle(IPC.settingsSet, async (_e, patch: Partial<Settings>) => {
    const clean: Partial<Settings> = {};
    if ('adbPath' in patch) clean.adbPath = typeof patch.adbPath === 'string' && patch.adbPath.trim() ? patch.adbPath.trim() : null;
    if (patch.textSource === 'device' || patch.textSource === 'app') clean.textSource = patch.textSource;
    if (typeof patch.ocrAuto === 'boolean') clean.ocrAuto = patch.ocrAuto;
    if (typeof patch.usbStorageAuto === 'boolean') clean.usbStorageAuto = patch.usbStorageAuto;
    if (typeof patch.bluetoothAuto === 'boolean') clean.bluetoothAuto = patch.bluetoothAuto;
    if (Array.isArray(patch.issueDestinations)) {
      clean.issueDestinations = sanitizeDestinations(patch.issueDestinations);
      clean.issueFolders = sanitizeIssueFolders(settings.get().issueFolders, clean.issueDestinations);
    }
    if (patch.issueFolders && typeof patch.issueFolders === 'object')
      clean.issueFolders = sanitizeIssueFolders(patch.issueFolders, clean.issueDestinations ?? settings.get().issueDestinations);
    if (patch.theme === 'auto' || patch.theme === 'light' || patch.theme === 'dark') clean.theme = patch.theme;
    const next = settings.set(clean);
    if (clean.theme) applyTheme(clean.theme);
    if ('adbPath' in clean) await devices.refresh();
    return next;
  });
  ipcMain.handle(IPC.libraryGet, () => library.snapshot());
  ipcMain.handle(IPC.libraryPages, (_e, uuid: unknown) => (typeof uuid === 'string' ? library.pages(uuid) : []));
  ipcMain.handle(IPC.libraryRuns, () => library.runs());
  ipcMain.handle(IPC.pageView, (_e, nb: unknown, page: unknown) =>
    typeof nb === 'string' && typeof page === 'string' ? pages.view(nb, page) : null,
  );
  ipcMain.handle(IPC.exportStart, (_e, raw: ExportRequest) => runExport(raw));
  const draftReq = (r: Partial<IssueDraftRequest> | null): IssueDraftRequest => ({
    notebookUuid: String(r?.notebookUuid ?? ''),
    range: String(r?.range ?? ''),
    textSource: r?.textSource === 'app' || r?.textSource === 'device' ? r.textSource : settings.get().textSource,
  });
  ipcMain.handle(IPC.issueDraft, (_e, r: Partial<IssueDraftRequest>) => issues.draft(draftReq(r), (p) => win?.webContents.send(IPC.exportProgress, p)));
  ipcMain.handle(IPC.issueOpen, async (_e, r: Partial<IssueOpenRequest>) => {
    const res = await issues.open({
      ...draftReq(r),
      destinationId: String(r?.destinationId ?? ''),
      title: String(r?.title ?? ''),
      body: String(r?.body ?? ''),
      image: r?.image === true,
      background: r?.background === true,
      rememberFolder: r?.rememberFolder === true,
    });
    const dest = settings.get().issueDestinations.find((d) => d.id === r?.destinationId);
    if (res.ok) log.info('issue', `Opened a new ${dest?.host ?? ''} issue for ${dest?.project ?? '?'} in the browser${res.image ? ' (page picture on the clipboard)' : ''}`);
    else log.warn('issue', res.error ?? 'Could not open the issue page');
    return res;
  });
  ipcMain.handle(IPC.issueCopyText, (_e, t: unknown) => issues.copyText(typeof t === 'string' ? t : ''));
  ipcMain.handle(IPC.issueCopyImage, async (_e, r: Partial<IssueDraftRequest> & { background?: unknown; page?: unknown }) => {
    try {
      return await issues.copyImage({ ...draftReq(r), background: r?.background === true, page: typeof r?.page === 'number' ? r.page : 'all' });
    } catch {
      return false;
    }
  });
  const str = (v: unknown): string | null => (typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v) ? v : null);
  ipcMain.handle(IPC.ocrGet, (_e, nb: unknown, page: unknown) => {
    const n = str(nb);
    const p = str(page);
    return n && p ? ocr.get(n, p) : null;
  });
  ipcMain.handle(IPC.ocrRun, (_e, nb: unknown, page: unknown, force: unknown) => ocr.enqueue(str(nb), str(page), force === true));
  ipcMain.handle(IPC.ocrStatusGet, () => ocr.status());
  ocr.onStatus((s) => win?.webContents.send(IPC.ocrStatus, s));
  ocr.onPage((p) => win?.webContents.send(IPC.ocrPage, p));
  // Recognize new/changed pages after each sync (setting), and once at startup for anything outstanding.
  sync.onLibraryChanged(() => {
    search.rebuild(); // titles, folders, memos and the tablet's text may all have changed
    if (settings.get().ocrAuto) ocr.enqueue(null, null);
  });
  ipcMain.handle(IPC.importPick, async (_e, kind: unknown) => {
    if (sync.running) return { ok: false, count: 0, error: 'A sync is already running.' };
    // Test hook: MSYNC_IMPORT_DIR skips the dialog (like MSYNC_EXPORT_DIR).
    const r = process.env.MSYNC_IMPORT_DIR
      ? { canceled: false, filePaths: [process.env.MSYNC_IMPORT_DIR] }
      :
      kind === 'files'
        ? await dialog.showOpenDialog(win!, {
            title: 'Import nNote notebooks',
            properties: ['openFile', 'multiSelections'],
            filters: [{ name: 'nNote notebooks', extensions: ['note', 'msync'] }],
          })
        : await dialog.showOpenDialog(win!, {
            title: "Choose the SD card (or its nNote folder)",
            properties: ['openDirectory'],
            buttonLabel: 'Import from here',
          });
    if (r.canceled || !r.filePaths.length) return { ok: false, cancelled: true, count: 0 };
    try {
      const count = await sync.importFrom(r.filePaths, kind === 'files' ? 'bluetooth' : 'sdcard');
      return { ok: count > 0, count, error: count ? undefined : 'No nNote notebook files (.note / .msync) were found there.' };
    } catch (e) {
      return { ok: false, count: 0, error: (e as Error).message };
    }
  });
  ipcMain.handle(IPC.usbGet, () => usbStorage.status());
  ipcMain.handle(IPC.usbImport, (_e, id: unknown) => usbStorage.importNow(typeof id === 'string' ? id : null));
  usbStorage.onChange((s) => win?.webContents.send(IPC.usbStatus, s));
  ipcMain.handle(IPC.bluetoothGet, () => bluetooth.status());
  ipcMain.on(IPC.bluetoothProgress, (_e, text: unknown, fraction: unknown) => {
    if (typeof text === 'string') bluetooth.progress(text.slice(0, 200), typeof fraction === 'number' && fraction >= 0 && fraction <= 1 ? fraction : undefined);
  });
  bluetooth.onChange((s) => win?.webContents.send(IPC.bluetoothStatus, s));
  ipcMain.handle(IPC.search, (_e, q: unknown) => search.search(typeof q === 'string' ? q.slice(0, 500) : '', settings.get().textSource));
  ipcMain.handle(IPC.revealFile, (_e, p: unknown) => {
    // Only reveal files this app exported (no arbitrary path probing from the UI).
    if (typeof p === 'string' && exportedPaths.has(p)) shell.showItemInFolder(p);
  });
  ipcMain.handle(IPC.syncStart, () => sync.start());
  ipcMain.handle(IPC.syncCancel, () => sync.cancel());
  ipcMain.handle(IPC.syncGet, () => sync.state);

  devices.onChange((s) => win?.webContents.send(IPC.deviceStatus, s));
  // Log device / OCR transitions (not every poll).
  let lastDevice = '';
  devices.onChange((s) => {
    const key = `${s.state}|${s.serial ?? ''}|${s.locked ? 1 : 0}`;
    if (key === lastDevice) return;
    lastDevice = key;
    const msg =
      s.state === 'connected'
        ? `${s.model ?? 'Tablet'} connected over USB (adb)${s.serial ? `, ${s.serial}` : ''}${s.batteryPercent !== undefined ? `, battery ${s.batteryPercent}%` : ''}${s.locked ? ', locked' : ''}`
        : { 'no-device': 'No tablet connected over adb', unauthorized: 'Tablet connected, but USB debugging is not allowed yet', offline: 'Tablet is offline', multiple: 'More than one Android device is connected', 'adb-missing': `adb not found${s.error ? `: ${s.error}` : ''}` }[s.state];
    log.add(s.state === 'connected' || s.state === 'no-device' ? 'info' : 'warn', 'device', msg);
  });
  let ocrWasRunning = false;
  ocr.onStatus((s) => {
    if (s.running && !ocrWasRunning) log.info('ocr', `Recognizing handwriting on ${s.total} page${s.total === 1 ? '' : 's'}…`);
    if (!s.running && ocrWasRunning) log.info('ocr', `Handwriting recognition finished (${s.done}/${s.total})`);
    ocrWasRunning = s.running;
  });
  log.onEntries((e) => win?.webContents.send(IPC.logEntries, e));
  ipcMain.handle(IPC.logGet, () => log.entries());
  ipcMain.handle(IPC.logClear, () => log.clear());
  ipcMain.handle(IPC.logCopy, () => clipboard.writeText(log.entries().map(formatEntry).join('\n')));
  ipcMain.handle(IPC.logReveal, () => {
    if (log.filePath) shell.showItemInFolder(log.filePath);
  });
  audit.onChange((s) => win?.webContents.send(IPC.netAudit, s));
  sync.onProgress((p) => win?.webContents.send(IPC.syncProgress, p));
  sync.onLibraryChanged(() => win?.webContents.send(IPC.libraryChanged));
}

app.whenReady().then(() => {
  log.info('app', `MobiScribe Sync ${app.getVersion()} started (${process.platform}/${process.arch}, Electron ${process.versions.electron})`);
  installSessionLockdown(session.defaultSession, DEV_ORIGIN, audit);
  registerLocalProtocol();
  registerIpc();
  createWindow();
  devices.start();
  if (!AUDIT_FILE || process.env.MSYNC_AUDIT_BLUETOOTH) bluetooth.start();
  if (!AUDIT_FILE || process.env.MSYNC_AUDIT_USB) usbStorage.start();
  if (settings.get().ocrAuto && (!AUDIT_FILE || process.env.MSYNC_AUDIT_OCR)) setTimeout(() => ocr.enqueue(null, null), AUDIT_FILE ? 500 : 4000);
  // Agent/test hook: start a sync automatically once the device is seen.
  if (process.env.MSYNC_AUTOSYNC) {
    const off = devices.onChange((s) => {
      if (s.state === 'connected') {
        off();
        sync.start();
      }
    });
  }
});

app.on('window-all-closed', () => {
  devices.stop();
  sync.cancel();
  app.quit();
});

// Quit cleanly: the OCR worker must release its native model before the process exits.
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !ocr.hasWorker) return;
  e.preventDefault();
  quitting = true;
  void ocr.dispose().finally(() => app.quit());
});
app.on('will-quit', () => library.close());
