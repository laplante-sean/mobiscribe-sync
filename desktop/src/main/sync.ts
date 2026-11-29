// Orchestrates one sync: device check → backup → unpack → ingest into the library. One at a time.
import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { BackupError, runBackup } from './backup';
import type { DeviceMonitor } from './device-monitor';
import type { Library } from './library/library';
import { abToTar, readTar } from './nnote/ab';
import type { SyncProgress } from '../shared/types';

export class SyncService {
  private progress: SyncProgress = { stage: 'idle', message: '' };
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

  private emit(p: Partial<SyncProgress> & Pick<SyncProgress, 'stage' | 'message'>): void {
    this.progress = { startedAt: this.progress.startedAt, ...p };
    for (const l of this.listeners) l(this.progress);
  }

  private async run(signal: AbortSignal): Promise<void> {
    const startedAt = Date.now();
    this.progress = { stage: 'preparing', message: 'Checking the tablet…', startedAt };
    this.emit({ stage: 'preparing', message: 'Checking the tablet…' });
    const status = await this.devices.refresh();
    const adb = this.devices.adb;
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
      const { run } = this.library.ingest(runId, entries, buf.length);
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
