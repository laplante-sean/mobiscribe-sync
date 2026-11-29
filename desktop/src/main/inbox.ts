// Bluetooth inbox: a folder (e.g. where Windows saves files received over Bluetooth) that is watched for new
// nNote notebook files / companion-app bundles, which are imported automatically. Local folder only.
import { readdirSync, statSync, watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import type { Library } from './library/library';
import type { SyncService } from './sync';
import { isBundle, isNoteFile } from './import';
import { log } from './log';

const RESCAN_MS = 10_000;
const SETTLE_MS = 2_000; // a file must keep the same size this long (transfer finished)

export class InboxWatcher {
  private dir: string | null = null;
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  private pending = new Map<string, { size: number; since: number }>();
  private scanning = false;

  constructor(
    private readonly library: Library,
    private readonly sync: SyncService,
  ) {}

  /** Start watching `dir` (or stop with null). */
  setDir(dir: string | null): void {
    this.stop();
    this.dir = dir;
    if (!dir) return;
    try {
      this.watcher = watch(dir, { persistent: false }, () => this.kick());
      this.watcher.on('error', () => undefined); // folder removed etc.: the periodic rescan keeps trying
    } catch {
      /* not accessible right now: rescan will retry */
    }
    this.timer = setInterval(() => this.kick(), RESCAN_MS);
    this.kick();
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.pending.clear();
  }

  private kick(): void {
    if (this.scanning) return;
    this.scanning = true;
    void this.scan().finally(() => (this.scanning = false));
  }

  private key(name: string, size: number, mtime: number): string {
    return `${name}|${size}|${Math.round(mtime)}`;
  }

  private async scan(): Promise<void> {
    const dir = this.dir;
    if (!dir) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    const seen = this.library.db.prepare('SELECT 1 FROM imports WHERE key=?');
    const ready: { file: string; key: string }[] = [];
    let waiting = false;
    for (const n of names) {
      if (!isNoteFile(n) && !isBundle(n)) continue;
      const file = path.join(dir, n);
      let st;
      try {
        st = statSync(file);
      } catch {
        continue;
      }
      const key = this.key(n, st.size, st.mtimeMs);
      if (seen.get(key)) continue;
      const p = this.pending.get(file);
      if (!p || p.size !== st.size) {
        this.pending.set(file, { size: st.size, since: Date.now() });
        waiting = true;
      } else if (Date.now() - p.since >= SETTLE_MS) ready.push({ file, key });
      else waiting = true;
    }
    if (waiting) setTimeout(() => this.kick(), SETTLE_MS + 200);
    if (!ready.length || this.sync.running) {
      if (ready.length) setTimeout(() => this.kick(), 5000); // a sync is running: try again shortly
      return;
    }
    log.info('inbox', `New in the Bluetooth inbox: ${ready.map((r) => path.basename(r.file)).join(', ')}`);
    try {
      await this.sync.importFrom(
        ready.map((r) => r.file),
        'bluetooth',
      );
    } catch {
      /* reported through sync progress; the files are still marked so a bad file doesn't loop forever */
    }
    const mark = this.library.db.prepare('INSERT OR IGNORE INTO imports(key, imported_at) VALUES (?, ?)');
    for (const r of ready) {
      mark.run(r.key, Date.now());
      this.pending.delete(r.file);
    }
  }
}
