// Launches the BUILT app (out/) with a Chromium NetLog and the app's own request audit, lets it
// run for a while (UI loads, adb is polled), then asserts nothing tried to leave the machine.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAllowedUrl } from '../../src/main/net-lockdown';

const root = path.resolve(__dirname, '../..');
const electronBin = (await import('electron')).default as unknown as string;

let dir = '';
let audit: { requests: { url: string; allowed: boolean }[]; device: { state: string } };
let netlog: { events: { params?: Record<string, unknown> }[] };

beforeAll(() => {
  if (!existsSync(path.join(root, 'out/main/index.js'))) throw new Error('Build first: npm run build');
  dir = mkdtempSync(path.join(tmpdir(), 'msync-audit-'));
  const res = spawnSync(electronBin, [root, `--log-net-log=${path.join(dir, 'netlog.json')}`], {
    env: {
      ...process.env,
      MSYNC_NET_AUDIT: path.join(dir, 'audit.json'),
      MSYNC_USER_DATA: path.join(dir, 'userData'),
      MSYNC_AUDIT_MS: '8000',
      ELECTRON_RENDERER_URL: '', // force the production file:// path
    },
    timeout: 90000,
    encoding: 'utf8',
  });
  if (!existsSync(path.join(dir, 'audit.json'))) {
    throw new Error(`App did not produce an audit (status ${res.status}):\n${res.stderr}`);
  }
  audit = JSON.parse(readFileSync(path.join(dir, 'audit.json'), 'utf8'));
  // Chromium may leave the netlog without its closing brackets; tolerate that.
  let raw = readFileSync(path.join(dir, 'netlog.json'), 'utf8').trim();
  if (!raw.endsWith('}')) raw = raw.replace(/,\s*$/, '') + ']}';
  netlog = JSON.parse(raw);
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('no network', () => {
  it('the app loaded something (sanity)', () => {
    expect(audit.requests.length).toBeGreaterThan(0);
    expect(audit.requests.some((r) => r.url.startsWith('file:') && r.url.endsWith('index.html'))).toBe(true);
  });

  it('app-level audit: zero blocked (nothing even tried)', () => {
    expect(audit.requests.filter((r) => !r.allowed).map((r) => r.url)).toEqual([]);
  });

  it('Chromium NetLog: every URL is local and no hostname was resolved', () => {
    const urls = new Set<string>();
    const hosts = new Set<string>();
    for (const ev of netlog.events) {
      const p = ev.params ?? {};
      if (typeof p.url === 'string') urls.add(p.url);
      if (typeof p.host === 'string') hosts.add(p.host);
      const ep = p.host_port_pair ?? p.endpoint ?? p.address;
      if (typeof ep === 'string') hosts.add(ep);
    }
    expect([...urls].filter((u) => !isAllowedUrl(u))).toEqual([]);
    expect([...hosts]).toEqual([]);
  });
});
