// Sandboxed preload: the only bridge between the UI and Node/Electron. Expose narrow, typed calls.
import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type MsyncApi, type DeviceStatus, type NetAuditSnapshot, type SyncProgress, type ExportProgress, type OcrStatus, type UsbStorageStatus, type LogEntry, type BluetoothStatus } from '../shared/types';

function subscribe<T>(channel: string, cb: (v: T) => void): () => void {
  const h = (_e: Electron.IpcRendererEvent, v: T): void => cb(v);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
}

const api: MsyncApi = {
  getAppInfo: () => ipcRenderer.invoke(IPC.appInfo),
  getDeviceStatus: () => ipcRenderer.invoke(IPC.deviceGet),
  refreshDevice: () => ipcRenderer.invoke(IPC.deviceRefresh),
  onDeviceStatus: (cb) => subscribe<DeviceStatus>(IPC.deviceStatus, cb),
  getNetAudit: () => ipcRenderer.invoke(IPC.netGet),
  onNetAudit: (cb) => subscribe<NetAuditSnapshot>(IPC.netAudit, cb),
  getSettings: () => ipcRenderer.invoke(IPC.settingsGet),
  setSettings: (patch) => ipcRenderer.invoke(IPC.settingsSet, patch),
  getLibrary: () => ipcRenderer.invoke(IPC.libraryGet),
  getPages: (uuid) => ipcRenderer.invoke(IPC.libraryPages, uuid),
  getRuns: () => ipcRenderer.invoke(IPC.libraryRuns),
  getPageView: (nb, page) => ipcRenderer.invoke(IPC.pageView, nb, page),
  exportPages: (req) => ipcRenderer.invoke(IPC.exportStart, req),
  onExportProgress: (cb) => subscribe<ExportProgress>(IPC.exportProgress, cb),
  draftIssue: (req) => ipcRenderer.invoke(IPC.issueDraft, req),
  openIssue: (req) => ipcRenderer.invoke(IPC.issueOpen, req),
  copyIssueText: (t) => ipcRenderer.invoke(IPC.issueCopyText, t),
  copyIssueImage: (req) => ipcRenderer.invoke(IPC.issueCopyImage, req),
  revealFile: (p) => ipcRenderer.invoke(IPC.revealFile, p),
  getPageOcr: (nb, page) => ipcRenderer.invoke(IPC.ocrGet, nb, page),
  runOcr: (nb, page, force) => ipcRenderer.invoke(IPC.ocrRun, nb, page, force),
  getOcrStatus: () => ipcRenderer.invoke(IPC.ocrStatusGet),
  onOcrStatus: (cb) => subscribe<OcrStatus>(IPC.ocrStatus, cb),
  onOcrPage: (cb) => subscribe<{ notebookUuid: string; pageUuid: string }>(IPC.ocrPage, cb),
  search: (q) => ipcRenderer.invoke(IPC.search, q),
  importNotes: (kind) => ipcRenderer.invoke(IPC.importPick, kind),
  getBluetooth: () => ipcRenderer.invoke(IPC.bluetoothGet),
  onBluetooth: (cb) => subscribe<BluetoothStatus>(IPC.bluetoothStatus, cb),
  bluetoothProgress: (text, fraction) =>
    ipcRenderer.send(IPC.bluetoothProgress, typeof text === 'string' ? text.slice(0, 200) : '', typeof fraction === 'number' ? fraction : undefined),
  getUsbStorage: () => ipcRenderer.invoke(IPC.usbGet),
  onUsbStorage: (cb) => subscribe<UsbStorageStatus>(IPC.usbStatus, cb),
  importUsbStorage: (id) => ipcRenderer.invoke(IPC.usbImport, id),
  onLibraryChanged: (cb) => subscribe<void>(IPC.libraryChanged, () => cb()),
  startSync: () => ipcRenderer.invoke(IPC.syncStart),
  cancelSync: () => ipcRenderer.invoke(IPC.syncCancel),
  getSyncProgress: () => ipcRenderer.invoke(IPC.syncGet),
  onSyncProgress: (cb) => subscribe<SyncProgress>(IPC.syncProgress, cb),
  getLog: () => ipcRenderer.invoke(IPC.logGet),
  onLog: (cb) => subscribe<LogEntry[]>(IPC.logEntries, cb),
  clearLog: () => ipcRenderer.invoke(IPC.logClear),
  copyLog: () => ipcRenderer.invoke(IPC.logCopy),
  revealLogFile: () => ipcRenderer.invoke(IPC.logReveal),
};

contextBridge.exposeInMainWorld('msync', api);
