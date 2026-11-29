// adb client: spawns the user's installed adb (Windows adb.exe; also works from WSL in dev).
// Pure Node, no Electron imports, so it can be unit-tested. Port of tools/lib/adb.mjs.

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DeviceStatus } from '../shared/types';

const execFileP = promisify(execFile);

export const NNOTE_PKG = 'ntx.note2';

const isWSL = (): boolean => {
  if (process.platform !== 'linux') return false;
  try {
    return /microsoft/i.test(readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
};

/** Candidate adb locations, most specific first. `override` comes from settings. */
export function adbCandidates(override?: string | null): string[] {
  const out: string[] = [];
  if (override) out.push(override);
  if (process.env.ADB) out.push(process.env.ADB);
  const userRoots: string[] = [];
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      // %LOCALAPPDATA% is …\Users\<me>\AppData\Local
      userRoots.push(path.resolve(process.env.LOCALAPPDATA, '..', '..'));
    }
  } else if (isWSL()) {
    try {
      for (const u of readdirSync('/mnt/c/Users')) userRoots.push(path.join('/mnt/c/Users', u));
    } catch {
      /* ignore */
    }
  }
  for (const home of userRoots) {
    const local = path.join(home, 'AppData', 'Local');
    const winget = path.join(local, 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const pkg of readdirSync(winget)) {
        if (pkg.startsWith('Google.PlatformTools')) out.push(path.join(winget, pkg, 'platform-tools', 'adb.exe'));
      }
    } catch {
      /* ignore */
    }
    out.push(path.join(local, 'Android', 'Sdk', 'platform-tools', 'adb.exe'));
  }
  if (process.env.ANDROID_HOME) out.push(path.join(process.env.ANDROID_HOME, 'platform-tools', process.platform === 'win32' || isWSL() ? 'adb.exe' : 'adb'));
  return out;
}

/** Find an adb binary: explicit/known locations first, then PATH. */
export async function findAdb(override?: string | null): Promise<string | null> {
  for (const c of adbCandidates(override)) if (existsSync(c)) return c;
  for (const name of process.platform === 'win32' ? ['adb.exe'] : ['adb', 'adb.exe']) {
    try {
      await execFileP(name, ['version'], { timeout: 5000, windowsHide: true });
      return name;
    } catch {
      /* not on PATH */
    }
  }
  return null;
}

export interface DeviceLine {
  serial: string;
  state: string;
  props: Record<string, string>;
}

/** Parse `adb devices -l`. */
export function parseDevices(out: string): DeviceLine[] {
  const lines = out.split(/\r?\n/);
  // A freshly started daemon prints "* daemon …" lines before the header.
  const header = lines.findIndex((l) => l.startsWith('List of devices'));
  return lines
    .slice(header + 1)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('*'))
    .map((line) => {
      const [serial = '', state = '', ...rest] = line.split(/\s+/);
      const props: Record<string, string> = {};
      for (const kv of rest) {
        const i = kv.indexOf(':');
        if (i > 0) props[kv.slice(0, i)] = kv.slice(i + 1);
      }
      return { serial, state, props };
    });
}

/** Parse `dumpsys battery`. */
export function parseBattery(out: string): { level?: number; charging?: boolean } {
  const level = /^\s*level:\s*(\d+)/m.exec(out)?.[1];
  const status = /^\s*status:\s*(\d+)/m.exec(out)?.[1];
  const powered = /^\s*(AC|USB|Wireless) powered:\s*true/m.test(out);
  return {
    level: level ? Number(level) : undefined,
    // BatteryManager: 2 = charging, 5 = full
    charging: status ? status === '2' || status === '5' || powered : powered,
  };
}

export class Adb {
  private readonly cwd: string | undefined;
  private readonly winExeFromWsl: boolean;

  constructor(readonly bin: string) {
    this.winExeFromWsl = /\.exe$/i.test(bin) && process.platform !== 'win32';
    // adb.exe started with a \\wsl.localhost cwd prints UNC warnings; use a Linux-native dir.
    this.cwd = this.winExeFromWsl ? '/tmp' : undefined;
  }

  async run(args: string[], { timeout = 30000 } = {}): Promise<string> {
    const { stdout } = await execFileP(this.bin, args, {
      cwd: this.cwd,
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  }

  shell(cmd: string, opts?: { timeout?: number }): Promise<string> {
    return this.run(['shell', cmd], opts);
  }

  spawn(args: string[]): ChildProcess {
    return spawn(this.bin, args, { cwd: this.cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  }

  /** Convert a local path into one adb can open (Windows path when adb.exe runs from WSL). */
  async toAdbPath(p: string): Promise<string> {
    if (!this.winExeFromWsl) return p;
    const { stdout } = await execFileP('wslpath', ['-w', path.resolve(p)]);
    return stdout.trim();
  }

  async devices(): Promise<DeviceLine[]> {
    return parseDevices(await this.run(['devices', '-l'], { timeout: 15000 }));
  }

  /** Full status for the status indicator. Never throws. */
  async status(): Promise<DeviceStatus> {
    const base = { adbPath: this.bin, checkedAt: Date.now() };
    let devs: DeviceLine[];
    try {
      devs = await this.devices();
    } catch (e) {
      return { ...base, state: 'adb-missing', error: errMsg(e) };
    }
    if (devs.length === 0) return { ...base, state: 'no-device' };
    if (devs.length > 1) return { ...base, state: 'multiple', error: `${devs.length} devices connected` };
    const d = devs[0]!;
    if (d.state === 'unauthorized') return { ...base, state: 'unauthorized', serial: d.serial };
    if (d.state !== 'device') return { ...base, state: 'offline', serial: d.serial, error: d.state };
    try {
      // One round-trip for everything; sections separated by markers.
      const out = await this.shell(
        'echo @model; getprop ro.product.model; echo @android; getprop ro.build.version.release; ' +
          'echo @battery; dumpsys battery; echo @nnote; dumpsys package ' + NNOTE_PKG + ' | grep -m1 versionName; ' +
          'echo @window; dumpsys window | grep -m1 isKeyguardShowing',
        { timeout: 15000 },
      );
      const sec = sections(out);
      const bat = parseBattery(sec.battery ?? '');
      return {
        ...base,
        state: 'connected',
        serial: d.serial,
        model: sec.model?.trim() || d.props.model,
        androidVersion: sec.android?.trim(),
        batteryPercent: bat.level,
        charging: bat.charging,
        nNoteVersion: /versionName=(\S+)/.exec(sec.nnote ?? '')?.[1],
        locked: /isKeyguardShowing=true/.test(sec.window ?? ''),
      };
    } catch (e) {
      return { ...base, state: 'connected', serial: d.serial, model: d.props.model, error: errMsg(e) };
    }
  }
}

function sections(out: string): Record<string, string> {
  const res: Record<string, string> = {};
  let cur = '';
  for (const line of out.split(/\r?\n/)) {
    const m = /^@(\w+)$/.exec(line.trim());
    if (m) cur = m[1]!;
    else if (cur) res[cur] = (res[cur] ?? '') + line + '\n';
  }
  return res;
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 300);
