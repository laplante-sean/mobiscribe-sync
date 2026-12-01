// Bluetooth sync, page side: pull a bundle of notebooks from the MobiScribe Sync tablet app over Bluetooth LE
// (Web Bluetooth, no pairing). Started by the main process (src/main/bluetooth-sync.ts), which picks the tablet in
// 'select-bluetooth-device' and imports what arrives. Protocol: android/sync-companion/.../SyncLink.java.
//
// Web Bluetooth is local radio, not network: it doesn't touch the network lockdown.

import type { BluetoothPullResult } from '../../shared/types';

export const SERVICE = '7a1e0101-8c2d-4b8e-9b6a-3d0c5e6f7a10';
const CONTROL = '7a1e0102-8c2d-4b8e-9b6a-3d0c5e6f7a10';
const DATA = '7a1e0103-8c2d-4b8e-9b6a-3d0c5e6f7a10';
const IDLE_MS = 8_000; // nothing usable for this long: give up on this link (the next look reconnects and resumes)
const STALL_MS = 2_000; // nothing new for this long before the end: ask the tablet to send from where we are
const RESEND_GAP_MS = 700; // don't repeat a resend request faster than this

// Minimal Web Bluetooth types (not in TypeScript's DOM lib).
interface Characteristic extends EventTarget {
  value?: DataView;
  startNotifications(): Promise<Characteristic>;
  writeValueWithResponse(v: BufferSource): Promise<void>;
}
interface GattServer {
  connected: boolean;
  connect(): Promise<GattServer>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<{ getCharacteristic(uuid: string): Promise<Characteristic> }>;
}
interface Device extends EventTarget {
  name?: string;
  gatt?: GattServer;
}
interface WebBluetooth {
  requestDevice(o: { filters: { services: string[] }[] }): Promise<Device>;
}

let open: { server: GattServer; control: Characteristic; sha: string } | null = null;
/** What arrived before a link dropped: the next transfer of the same bundle (same SHA-256) resumes from here. */
let partial: { sha: string; buf: Uint8Array<ArrayBuffer>; got: number } | null = null;

const enc = new TextEncoder();
const hex = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

function progress(text: string, fraction?: number): void {
  window.msync.bluetoothProgress(text, fraction);
}

/** Find the tablet (the main process chooses it, or gives up), connect, ask for the notebooks, receive them. */
async function pull(): Promise<BluetoothPullResult> {
  const bt = (navigator as unknown as { bluetooth?: WebBluetooth }).bluetooth;
  if (!bt) return { status: 'unavailable', error: 'Web Bluetooth is not available' };
  let device: Device;
  try {
    device = await bt.requestDevice({ filters: [{ services: [SERVICE] }] });
  } catch (e) {
    const name = (e as DOMException).name;
    // NotFoundError: no tablet nearby (the scan ended without one). Others: Bluetooth off or missing.
    return name === 'NotFoundError' ? { status: 'none' } : { status: 'unavailable', error: `${name}: ${(e as Error).message}` };
  }
  const server = await device.gatt!.connect();
  try {
    const svc = await server.getPrimaryService(SERVICE);
    const control = await svc.getCharacteristic(CONTROL);
    const data = await svc.getCharacteristic(DATA);

    let header: { size: number; sha: string; notebooks: number; name: string } | null = null;
    let buf: Uint8Array<ArrayBuffer> | null = null;
    let got = 0;
    let lastReport = 0;
    let resumedAt = 0;
    let lastAsk = 0;
    let gaps = 0;
    let windowSize = 0; // the tablet sends this much per "from" (0: everything)
    let windowEnd = 0;
    let packets = 0;
    let rejected = 0;
    let lastOff = -1;
    let lastStats = Date.now();
    const started = Date.now();
    const done = new Promise<void>((resolve, reject) => {
      let idle = setTimeout(() => reject(new Error('the tablet stopped sending')), IDLE_MS);
      // Windows can lose notifications under load: ask again from the first missing byte.
      const ask = (why: string, next = false): void => {
        const now = Date.now();
        if (!next && now - lastAsk < RESEND_GAP_MS) return;
        lastAsk = now;
        if (!next) {
          gaps++;
          console.debug(`bluetooth: resend from ${got} (${why})`);
        }
        if (windowSize && header) windowEnd = Math.min(header.size, got + windowSize);
        control.writeValueWithResponse(enc.encode(`from ${got}`)).catch(() => undefined);
      };
      let stall: ReturnType<typeof setTimeout> | null = null;
      const watchStall = (): void => {
        if (stall) clearTimeout(stall);
        stall = setTimeout(() => {
          if (header && got < header.size) {
            lastAsk = 0;
            ask('stalled');
            watchStall();
          }
        }, STALL_MS);
      };
      device.addEventListener('gattserverdisconnected', () => {
        clearTimeout(idle);
        if (stall) clearTimeout(stall);
        reject(new Error('the Bluetooth link dropped'));
      });
      const alive = (): void => {
        clearTimeout(idle);
        idle = setTimeout(() => reject(new Error('the tablet stopped sending')), IDLE_MS);
      };
      data.addEventListener('characteristicvaluechanged', () => {
        const v = data.value!;
        const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
        if (!header) {
          alive();
          const text = new TextDecoder().decode(bytes);
          const m = /^MSYNC1 size=(\d+)(?: window=(\d+))?(?: sha256=([0-9a-f]{64}))?(?: notebooks=(\d+))?(?: name=(.+))?$/.exec(text);
          if (!m) return reject(new Error(`unexpected reply from the tablet: ${text.slice(0, 60)}`));
          header = { size: Number(m[1]), sha: m[3] ?? '', notebooks: Number(m[4] ?? 0), name: m[5] ?? 'bluetooth.msync' };
          windowSize = Number(m[2] ?? 0);
          if (header.size === 0) {
            clearTimeout(idle);
            return resolve();
          }
          if (header.size > 512 * 1024 * 1024) return reject(new Error('bundle too large'));
          if (partial && partial.sha === header.sha && partial.buf.length === header.size) {
            buf = partial.buf;
            got = partial.got;
          } else {
            buf = new Uint8Array(header.size);
            got = 0;
          }
          resumedAt = got;
          partial = { sha: header.sha, buf, got };
          watchStall();
          // Tell the tablet where to start (0, or where the last attempt stopped).
          if (windowSize) windowEnd = Math.min(header.size, got + windowSize);
          lastAsk = Date.now();
          control.writeValueWithResponse(enc.encode(`from ${got}`)).catch((e: Error) => reject(e));
          progress(
            `Receiving ${header.notebooks} notebook${header.notebooks === 1 ? '' : 's'} from ${device.name ?? 'the tablet'} over Bluetooth${got ? ` (resuming at ${Math.floor((got * 100) / header.size)}%)` : ''}…`,
            got / header.size,
          );
          return;
        }
        // Data: 4-byte little-endian offset, then the bytes. Keep only the next expected piece.
        if (bytes.length < 5) return;
        const off = v.getUint32(0, true);
        packets++;
        lastOff = off;
        if (Date.now() - lastStats > 5000) {
          lastStats = Date.now();
          console.debug(`bluetooth: ${packets} packets, ${rejected} out of place, last at ${lastOff}, have ${got} of ${header.size}`);
        }
        if (off !== got) {
          rejected++;
          if (off > got) ask(`gap at ${got}, got ${off}`);
          return; // a duplicate (after a resend) or out of order after a gap
        }
        const n = Math.min(bytes.length - 4, header.size - got);
        buf!.set(bytes.subarray(4, 4 + n), got);
        got += n;
        if (partial) partial.got = got;
        alive();
        watchStall();
        const now = Date.now();
        if (now - lastReport > 1000) {
          lastReport = now;
          const rate = (got - resumedAt) / Math.max(0.001, (now - started) / 1000);
          const left = rate > 0 ? Math.ceil((header.size - got) / rate) : 0;
          const eta = left >= 90 ? `about ${Math.round(left / 60)} min left` : `${left} s left`;
          progress(
            `Receiving ${header.notebooks} notebook${header.notebooks === 1 ? '' : 's'} from ${device.name ?? 'the tablet'} over Bluetooth: ${Math.round(rate / 1024)} KB/s, ${eta}`,
            got / header.size,
          );
        }
        if (got >= header.size) {
          clearTimeout(idle);
          if (stall) clearTimeout(stall);
          resolve();
        } else if (windowSize && got >= windowEnd) {
          ask('next window', true); // the window is complete: ask for the next one
        }
      });
    });
    await data.startNotifications();
    await control.writeValueWithResponse(enc.encode('send'));
    await done;
    const h = header as { size: number; sha: string; notebooks: number; name: string } | null;
    if (!h || h.size === 0) {
      server.disconnect();
      return { status: 'nothing', tablet: device.name };
    }
    const sha = hex(await crypto.subtle.digest('SHA-256', buf!));
    if (sha !== h.sha) {
      partial = null;
      throw new Error('the transfer was damaged (checksum mismatch); it will be retried');
    }
    partial = null;
    open = { server, control, sha };
    const secs = (Date.now() - started) / 1000;
    if (gaps) console.debug(`bluetooth: ${gaps} resend request(s) during the transfer`);
    return { status: 'received', tablet: device.name, name: h.name, notebooks: h.notebooks, data: buf!, seconds: secs };
  } catch (e) {
    try {
      server.disconnect();
    } catch {
      /* already gone */
    }
    return { status: 'failed', tablet: device.name, error: (e as Error).message };
  }
}

/** The bundle is saved: tell the tablet (it marks those notebooks as sent), then disconnect. */
async function ack(): Promise<void> {
  const o = open;
  open = null;
  if (!o) return;
  try {
    if (o.server.connected) await o.control.writeValueWithResponse(enc.encode(`ack ${o.sha}`));
  } finally {
    o.server.disconnect();
  }
}

/** Saving or importing failed: disconnect without confirming, so the tablet sends the same notebooks next time. */
function abort(): void {
  const o = open;
  open = null;
  try {
    o?.server.disconnect();
  } catch {
    /* already gone */
  }
}

declare global {
  interface Window {
    __msyncBluetoothPull?: () => Promise<BluetoothPullResult>;
    __msyncBluetoothAck?: () => Promise<void>;
    __msyncBluetoothAbort?: () => void;
  }
}

window.__msyncBluetoothPull = pull;
window.__msyncBluetoothAck = ack;
window.__msyncBluetoothAbort = abort;
