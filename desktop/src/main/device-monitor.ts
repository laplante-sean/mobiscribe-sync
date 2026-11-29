import { Adb, findAdb } from './adb';
import type { DeviceStatus } from '../shared/types';

const QUICK_MS = 3000; // cheap `adb devices` poll
const FULL_MS = 60000; // refresh battery etc. even if nothing changed

/** Polls adb and emits DeviceStatus whenever something user-visible changes. */
export class DeviceMonitor {
  private adb_: Adb | null = null;
  private current: DeviceStatus = { state: 'no-device', adbPath: null, checkedAt: 0 };
  private timer: NodeJS.Timeout | null = null;
  private lastFull = 0;
  private inflight: Promise<void> | null = null;
  private listeners = new Set<(s: DeviceStatus) => void>();

  constructor(private getOverride: () => string | null) {}

  get status(): DeviceStatus {
    return this.current;
  }

  /** The adb client in use (null until adb has been found). */
  get adb(): Adb | null {
    return this.adb_;
  }

  onChange(l: (s: DeviceStatus) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  start(): void {
    void this.tick(true);
    this.timer = setInterval(() => void this.tick(false), QUICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Re-detect adb (e.g. after the path setting changed) and do a full refresh. */
  async refresh(): Promise<DeviceStatus> {
    this.adb_ = null;
    await this.tick(true);
    return this.current;
  }

  /** Serialize polls. A forced (full) tick waits for any running poll, then runs fresh. */
  private tick(forceFull: boolean): Promise<void> {
    if (this.inflight) return forceFull ? this.inflight.then(() => this.tick(true)) : this.inflight;
    this.inflight = this.doTick(forceFull).finally(() => (this.inflight = null));
    return this.inflight;
  }

  private async doTick(forceFull: boolean): Promise<void> {
    {
      if (!this.adb_) {
        const bin = await findAdb(this.getOverride());
        if (!bin) return this.emit({ state: 'adb-missing', adbPath: null, checkedAt: Date.now(), error: 'adb not found' });
        this.adb_ = new Adb(bin);
      }
      let full = forceFull || Date.now() - this.lastFull > FULL_MS;
      if (!full) {
        // Quick check: did the attached device set change?
        try {
          const devs = await this.adb_.devices();
          const sig = devs.map((d) => `${d.serial}:${d.state}`).join(',');
          const cur = this.current.serial ? `${this.current.serial}:${stateToAdb(this.current.state)}` : '';
          full = sig !== cur || this.current.state === 'adb-missing';
        } catch {
          full = true;
        }
      }
      if (full) {
        this.lastFull = Date.now();
        const s = await this.adb_.status();
        if (s.state === 'adb-missing') this.adb_ = null; // try re-detecting next time
        this.emit(s);
      }
    }
  }

  private emit(s: DeviceStatus): void {
    this.current = s;
    for (const l of this.listeners) l(s);
  }
}

function stateToAdb(s: DeviceStatus['state']): string {
  return s === 'connected' ? 'device' : s;
}
