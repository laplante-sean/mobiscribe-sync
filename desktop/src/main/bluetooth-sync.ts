// Bluetooth sync: while the app is open, look for the MobiScribe Sync tablet app over Bluetooth LE every few seconds;
// when it's there (its "Start Bluetooth sync" screen is open), pull the notebooks and import them. No pairing, no
// "Receive files" dialog.
//
// The radio is driven by Chromium's Web Bluetooth in the page (src/renderer/src/bluetooth.ts), started from here with a
// user gesture; 'select-bluetooth-device' picks the tablet (or ends the scan when none shows up). Bluetooth is local
// radio, not network: nothing here goes through the network stack the lockdown guards.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { WebContents } from 'electron';
import type { BluetoothPullResult, BluetoothStatus } from '../shared/types';
import type { SyncService } from './sync';
import { log } from './log';

const EVERY_MS = 12_000; // between looks
const SCAN_MS = 8_000; // how long one look lasts
const OFF_RETRY_MS = 60_000; // Bluetooth off or missing: look again less often

export class BluetoothSync {
  private wc: WebContents | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private pick: { cb: (id: string) => void; timer: NodeJS.Timeout } | null = null;
  private state: BluetoothStatus = { state: 'off', text: 'Bluetooth sync is off.' };
  private listeners = new Set<(s: BluetoothStatus) => void>();
  private unavailableLogged = false;

  constructor(
    private readonly sync: SyncService,
    private readonly enabled: () => boolean,
    private readonly dir: string,
  ) {}

  /** Attach to the window's page (Web Bluetooth runs there). */
  attach(wc: WebContents): void {
    this.wc = wc;
    // The page's Bluetooth diagnostics ("bluetooth: …" on the console) go to the app log as debug entries.
    wc.on('console-message', (e) => {
      const msg = (e as unknown as { message?: string }).message;
      if (typeof msg === 'string' && msg.startsWith('bluetooth: ')) log.debug('bluetooth', msg.slice(11, 300));
    });
    wc.on('select-bluetooth-device', (event, devices, callback) => {
      event.preventDefault();
      // Called again as more devices show up; answer once. The scan only reports devices advertising our service.
      if (!this.pick) {
        const timer = setTimeout(() => this.choose(''), SCAN_MS);
        this.pick = { cb: callback, timer };
      }
      const first = devices[0];
      if (first) this.choose(first.deviceId);
    });
  }

  private choose(id: string): void {
    const p = this.pick;
    if (!p) return;
    this.pick = null;
    clearTimeout(p.timer);
    p.cb(id); // '' ends the scan: requestDevice fails with NotFoundError
  }

  start(): void {
    this.stop();
    this.schedule(2000);
    this.set(this.enabled() ? { state: 'looking', text: 'Looking for the tablet over Bluetooth…' } : { state: 'off', text: 'Bluetooth sync is off.' });
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  status(): BluetoothStatus {
    return { ...this.state };
  }

  onChange(l: (s: BluetoothStatus) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** From the page while receiving. */
  progress(text: string, fraction?: number): void {
    this.set({ state: 'receiving', text, fraction });
  }

  private set(s: BluetoothStatus): void {
    this.state = s;
    for (const l of this.listeners) l(this.status());
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
  }

  private async tick(): Promise<void> {
    if (!this.enabled()) {
      if (this.state.state !== 'off') this.set({ state: 'off', text: 'Bluetooth sync is off.' });
      return this.schedule(EVERY_MS);
    }
    const wc = this.wc;
    if (this.running || this.sync.running || !wc || wc.isDestroyed() || wc.isLoading()) return this.schedule(EVERY_MS);
    this.running = true;
    let next = EVERY_MS;
    try {
      const r = (await wc.executeJavaScript('window.__msyncBluetoothPull ? window.__msyncBluetoothPull() : null', true)) as BluetoothPullResult | null;
      if (!r) return;
      if (r.status === 'unavailable') {
        if (!this.unavailableLogged) log.info('bluetooth', `Bluetooth isn't available (${r.error ?? 'off'}); Bluetooth sync waits until it is.`);
        this.unavailableLogged = true;
        this.set({ state: 'unavailable', text: "Bluetooth is off or missing on this computer." });
        next = OFF_RETRY_MS;
        return;
      }
      this.unavailableLogged = false;
      if (r.status === 'none') {
        // Keep the last result on screen ("Imported 3 notebooks…") until something new happens.
        if (this.state.state !== 'looking') this.set({ state: 'looking', text: 'Looking for the tablet over Bluetooth…' });
        return;
      }
      if (r.status === 'nothing') {
        log.info('bluetooth', `${r.tablet ?? 'Tablet'}: nothing new to send.`);
        this.set({ state: 'looking', text: `Up to date with ${r.tablet ?? 'the tablet'}.`, last: Date.now() });
        next = 60_000; // the tablet stays visible while its screen is open: don't ask again right away
        return;
      }
      if (r.status === 'failed') {
        log.warn('bluetooth', `Bluetooth transfer from ${r.tablet ?? 'the tablet'} failed: ${r.error}`);
        this.set({ state: 'looking', text: `Transfer failed (${r.error}). Trying again…` });
        return;
      }
      this.set({ state: 'receiving', text: `Importing what arrived from ${r.tablet ?? 'the tablet'}…`, fraction: 1 });
      await this.importReceived(wc, r);
      next = 60_000;
    } catch (e) {
      log.warn('bluetooth', `Bluetooth sync: ${(e as Error).message}`);
    } finally {
      this.running = false;
      this.schedule(next);
    }
  }

  private async importReceived(wc: WebContents, r: BluetoothPullResult): Promise<void> {
    const data = r.data instanceof Uint8Array ? r.data : new Uint8Array(r.data ?? []);
    const name = path.basename(r.name ?? 'bluetooth.msync').replace(/[^\w.-]/g, '_');
    const file = path.join(this.dir, name.endsWith('.msync') ? name : `${name}.msync`);
    log.info('bluetooth', `Received ${r.notebooks ?? '?'} notebooks from ${r.tablet ?? 'the tablet'} over Bluetooth (${Math.round(data.length / 1024)} KB in ${Math.round(r.seconds ?? 0)} s).`);
    let count = 0;
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(file, data);
      count = await this.sync.importFrom([file], 'bluetooth', r.tablet ? `${r.tablet} (Bluetooth)` : 'Bluetooth');
    } catch (e) {
      await wc.executeJavaScript('window.__msyncBluetoothAbort && window.__msyncBluetoothAbort()').catch(() => undefined);
      this.set({ state: 'looking', text: `Couldn't import what arrived: ${(e as Error).message}` });
      throw e;
    } finally {
      rmSync(file, { force: true });
    }
    await wc.executeJavaScript('window.__msyncBluetoothAck && window.__msyncBluetoothAck()').catch(() => undefined);
    this.set({ state: 'looking', text: `Imported ${count} notebook${count === 1 ? '' : 's'} from ${r.tablet ?? 'the tablet'}.`, last: Date.now() });
  }
}
