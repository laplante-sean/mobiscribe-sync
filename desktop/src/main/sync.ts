// Orchestrates one sync: device check → backup → unpack → ingest into the library. One at a time.
import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { BackupError, runBackup } from './backup';
import type { DeviceMonitor } from './device-monitor';
import type { Library } from './library/library';
import { abToTar, readTar } from './nnote/ab';
import type { SyncProgress, SyncSource } from '../shared/types';
import { loadNoteSources } from './import';
import { log } from './log';

export class SyncService {
  private progress: SyncProgress = { stage: 'idle', message: '' };
  private lastLogged: { stage?: string; message?: string } = {};
  private abort: AbortController | null = null;
  private listeners = new Set<(p: SyncProgress) => void>();
  private libListeners = new Set<() => void>();

  constructor(
    private readonly library: Library,
    private readonly devices: DeviceMonitor,
  ) {}

  get state(): SyncProgress {
    return this.progress;
  }
  get running(): boolean {
    return this.abort !== null;
  }
  onProgress(l: (p: SyncProgress) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  /** Fires after a sync changed the library. */
  onLibraryChanged(l: () => void): () => void {
    this.libListeners.add(l);
    return () => this.libListeners.delete(l);
  }

  cancel(): void {
    this.abort?.abort();
  }

  /** Starts a sync in the background; progress arrives via onProgress. Returns false if one is already running. */
  start(): boolean {
    if (this.abort) return false;
    this.abort = new AbortController();
    void this.run(this.abort.signal).finally(() => (this.abort = null));
    return true;
  }

  /**
   * Import .note files / companion-app bundles (SD card, Bluetooth inbox, any folder) instead of a USB backup.
   * Resolves with the number of notebooks found (0 = nothing importable). Throws if a sync is already running.
   */
  async importFrom(paths: string[], source: Exclude<SyncSource, 'usb'>, label?: string): Promise<number> {
    if (this.abort) throw new Error('A sync is already running.');
    this.abort = new AbortController();
    const startedAt = Date.now();
    const from = label ? ` from ${label}` : '';
    log.info('import', `Import (${source}) from ${paths.length === 1 ? paths[0] : `${paths.length} paths: ${paths.join(', ')}`}`);
    this.progress = { stage: 'indexing', message: `Looking for notebooks${from}…`, startedAt };
    this.emit({ stage: 'indexing', message: `Looking for notebooks${from}…` });
    let runId: number | null = null;
    try {
      await new Promise((r) => setImmediate(r));
      const notes = loadNoteSources(paths);
      if (!notes.length) {
        this.emit({ stage: 'error', message: 'No nNote notebook files (.note / .msync) were found there.' });
        return 0;
      }
      for (const n of notes) log.debug('import', `Found ${n.label ?? n.folderPath} (${(n.data.length / 1024).toFixed(0)} KB)`);
      this.emit({ stage: 'indexing', message: `Importing ${notes.length} notebook${notes.length === 1 ? '' : 's'}${from}…` });
      await new Promise((r) => setImmediate(r));
      runId = this.library.beginRun({ model: label ?? (source === 'sdcard' ? 'SD card / folder' : source === 'usbstorage' ? 'USB storage' : 'Bluetooth') }, source);
      const { run } = this.library.importNotes(runId, notes);
      this.emit({ stage: 'done', message: summarize(run).replace('Synced', 'Imported'), run });
      for (const l of this.libListeners) l();
      return notes.length;
    } catch (e) {
      const msg = `Import failed: ${(e as Error).message}`;
      const run = runId !== null ? this.library.failRun(runId, 'error', msg) : undefined;
      this.emit({ stage: 'error', message: msg, run });
      throw e;
    } finally {
      this.abort = null;
    }
  }

  private emit(p: Partial<SyncProgress> & Pick<SyncProgress, 'stage' | 'message'>): void {
    // Log stage/message changes (not every byte count).
    if (p.stage !== this.lastLogged.stage || p.message !== this.lastLogged.message) {
      this.lastLogged = { stage: p.stage, message: p.message };
      log.add(p.stage === 'error' ? 'error' : p.stage === 'cancelled' ? 'warn' : 'info', 'sync', p.message);
    }
    this.progress = { startedAt: this.progress.startedAt, ...p };
    for (const l of this.listeners) l(this.progress);
  }

  private async run(signal: AbortSignal): Promise<void> {
    const startedAt = Date.now();
    this.progress = { stage: 'preparing', message: 'Checking the tablet…', startedAt };
    this.emit({ stage: 'preparing', message: 'Checking the tablet…' });
    const status = await this.devices.refresh();
    const adb = this.devices.adb;
    log.debug('sync', `Device: ${status.state}${status.model ? ` · ${status.model} (${status.serial})` : ''}${status.locked ? ' · locked' : ''} · adb ${status.adbPath ?? 'not found'}`);
    if (status.state !== 'connected' || !adb) {
      this.emit({ stage: 'error', message: status.state === 'unauthorized' ? 'Allow USB debugging on the tablet first.' : 'No tablet connected.' });
      return;
    }
    if (status.locked) {
      this.emit({ stage: 'error', message: 'The tablet is locked. Unlock it and try again.' });
      return;
    }
    const runId = this.library.beginRun({ serial: status.serial, model: status.model });
    const tmpDir = path.join(this.library.root, 'tmp');
    mkdirSync(tmpDir, { recursive: true });
    const abFile = path.join(tmpDir, `backup-${runId}.ab`);
    try {
      await runBackup(adb, abFile, {
        signal,
        onStage: (stage, message) => this.emit({ stage, message }),
        onBytes: (bytes) => this.emit({ stage: 'transferring', message: 'Copying notebooks over USB…', bytes }),
      });
      this.emit({ stage: 'indexing', message: 'Saving and indexing notebooks…' });
      await new Promise((r) => setImmediate(r)); // let the UI paint the stage change
      const buf = readFileSync(abFile);
      const entries = readTar(abToTar(buf).tar);
      log.debug('sync', `Backup: ${(buf.length / 1024 / 1024).toFixed(1)} MB, ${entries.length} files`);
      const t0 = Date.now();
      const { run } = this.library.ingest(runId, entries, buf.length);
      log.debug('sync', `Indexed in ${((Date.now() - t0) / 1000).toFixed(1)} s; whole sync ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
      // Keep the most recent raw backup for troubleshooting; snapshots live in the blob store.
      renameSync(abFile, path.join(this.library.root, 'last-backup.ab'));
      this.emit({ stage: 'done', message: summarize(run), run });
      for (const l of this.libListeners) l();
    } catch (e) {
      const cancelled = signal.aborted;
      const msg = e instanceof BackupError || cancelled ? (e as Error).message : `Sync failed: ${(e as Error).message}`;
      const run = this.library.failRun(runId, cancelled ? 'cancelled' : 'error', msg);
      rmSync(abFile, { force: true });
      this.emit({ stage: cancelled ? 'cancelled' : 'error', message: cancelled ? 'Sync cancelled.' : msg, run });
    }
  }
}

function summarize(run: NonNullable<SyncProgress['run']>): string {
  const parts: string[] = [];
  if (run.notebooksNew) parts.push(`${run.notebooksNew} new`);
  if (run.notebooksUpdated) parts.push(`${run.notebooksUpdated} updated`);
  if (run.notebooksRemoved) parts.push(`${run.notebooksRemoved} removed from tablet`);
  return parts.length ? `Synced: ${parts.join(', ')}.` : 'Synced. Everything was already up to date.';
}
