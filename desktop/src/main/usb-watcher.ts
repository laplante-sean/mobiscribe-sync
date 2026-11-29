// Polls for the tablet (or an SD card) showing up as USB storage with nNote backups, and imports new backups
// automatically. A backup is "new" when its file list (names, sizes, dates) hasn't been imported before.
import type { Library } from './library/library';
import type { SyncService } from './sync';
import { fingerprint, materialize, newestBackup, scanStorage, type StorageSource } from './usb-storage';
import type { UsbStorageStatus } from '../shared/types';
import { log } from './log';

const POLL_MS = 8000;

export class UsbStorageWatcher {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private sources: StorageSource[] = [];
  private listeners = new Set<(s: UsbStorageStatus) => void>();
  private lastError: string | null = null;

  constructor(
    private readonly library: Library,
    private readonly sync: SyncService,
    private readonly auto: () => boolean,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  onChange(l: (s: UsbStorageStatus) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private imported(s: StorageSource): boolean {
    return !!this.library.db.prepare('SELECT 1 FROM imports WHERE key=?').get(`usb:${fingerprint(s)}`);
  }

  status(): UsbStorageStatus {
    return {
      auto: this.auto(),
      error: this.lastError,
      sources: this.sources.map((s) => ({
        id: `${s.kind}:${s.device}:${s.storage}`,
        device: s.device,
        storage: s.storage,
        kind: s.kind,
        notebooks: s.files.length,
        newestBackup: newestBackup(s) || null,
        imported: this.imported(s),
      })),
    };
  }

  private emit(): void {
    const s = this.status();
    for (const l of this.listeners) l(s);
  }

  /** Scan now; auto-import new backups if enabled. */
  async tick(): Promise<void> {
    if (this.busy || this.sync.running) return;
    this.busy = true;
    try {
      const before = JSON.stringify(this.status());
      const prev = new Set(this.sources.map((s) => `${s.kind}:${s.device}:${s.storage}`));
      this.sources = await scanStorage();
      for (const s of this.sources) {
        if (!prev.has(`${s.kind}:${s.device}:${s.storage}`))
          log.info('usb', `Found ${s.device} (${s.storage}) with ${s.files.length} nNote backup file${s.files.length === 1 ? '' : 's'}`);
      }
      const now = new Set(this.sources.map((s) => `${s.kind}:${s.device}:${s.storage}`));
      for (const id of prev) if (!now.has(id)) log.info('usb', `${id.split(':')[1]} is no longer connected`);
      if (JSON.stringify(this.status()) !== before) this.emit();
      if (this.auto()) {
        for (const s of this.sources) if (!this.imported(s)) await this.importSource(s);
      }
    } finally {
      this.busy = false;
    }
  }

  /** Import one detected source (from the UI's "Import now", or automatically). */
  async importNow(id: string | null): Promise<number> {
    const targets = this.sources.filter((s) => id === null || `${s.kind}:${s.device}:${s.storage}` === id);
    let n = 0;
    for (const s of targets) n += await this.importSource(s);
    return n;
  }

  private async importSource(s: StorageSource): Promise<number> {
    if (this.sync.running) return 0;
    const key = `usb:${fingerprint(s)}`;
    let count = 0;
    let local: Awaited<ReturnType<typeof materialize>> | null = null;
    try {
      log.info('usb', `Copying ${s.files.length} backup file${s.files.length === 1 ? '' : 's'} from ${s.device}…`);
      const t0 = Date.now();
      local = await materialize(s);
      log.debug('usb', `Copied in ${((Date.now() - t0) / 1000).toFixed(1)} s to ${local.dir}`);
      count = await this.sync.importFrom([local.dir], s.kind === 'drive' ? 'sdcard' : 'usbstorage', `${s.device}`);
      this.lastError = null;
    } catch (e) {
      this.lastError = (e as Error).message;
      log.error('usb', this.lastError);
    } finally {
      local?.cleanup();
      // Mark even on failure so a broken backup doesn't retry every 8 s; a new backup changes the fingerprint.
      this.library.db.prepare('INSERT OR IGNORE INTO imports(key, imported_at) VALUES (?, ?)').run(key, Date.now());
      this.emit();
    }
    return count;
  }
}
