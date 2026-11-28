// Minimal adb wrapper. Works from WSL (calling Windows adb.exe) and natively.
// No network: only spawns the local adb binary.
import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import path from 'node:path';

const execFileP = promisify(execFile);

export const isWSL = () =>
  process.platform === 'linux' && /microsoft/i.test(safeRead('/proc/version'));

function safeRead(p) {
  try { return readFileSync(p, 'utf8'); } catch { return ''; }
}

/** Locate adb. Order: $ADB, WinGet/SDK installs (via /mnt/c on WSL), PATH. */
export function findAdb() {
  if (process.env.ADB) return process.env.ADB;
  const candidates = [];
  const winUsersRoots = process.platform === 'win32'
    ? [path.join(process.env.SystemDrive || 'C:', 'Users')]
    : ['/mnt/c/Users'];
  for (const root of winUsersRoots) {
    let users = [];
    try { users = readdirSync(root); } catch { /* ignore */ }
    for (const u of users) {
      const local = path.join(root, u, 'AppData', 'Local');
      const winget = path.join(local, 'Microsoft', 'WinGet', 'Packages');
      try {
        for (const pkg of readdirSync(winget)) {
          if (pkg.startsWith('Google.PlatformTools')) {
            candidates.push(path.join(winget, pkg, 'platform-tools', 'adb.exe'));
          }
        }
      } catch { /* ignore */ }
      candidates.push(path.join(local, 'Android', 'Sdk', 'platform-tools', 'adb.exe'));
    }
  }
  for (const c of candidates) if (existsSync(c)) return c;
  return process.platform === 'win32' ? 'adb.exe' : 'adb';
}

const ADB = findAdb();
const adbIsWindowsExe = /\.exe$/i.test(ADB) && process.platform !== 'win32';
// adb.exe launched from a \\wsl.localhost cwd prints UNC warnings; run it from /tmp.
const spawnOpts = adbIsWindowsExe ? { cwd: '/tmp' } : {};

/** Convert a local path into one adb itself can open (Windows path when adb.exe runs from WSL). */
export async function toAdbPath(p) {
  if (!adbIsWindowsExe) return p;
  const { stdout } = await execFileP('wslpath', ['-w', path.resolve(p)]);
  return stdout.trim();
}

export async function adb(args, { timeout = 30000, maxBuffer = 64 * 1024 * 1024, encoding = 'utf8' } = {}) {
  const { stdout } = await execFileP(ADB, args, { ...spawnOpts, timeout, maxBuffer, encoding });
  return stdout;
}

export const shell = (cmd, opts) => adb(['shell', cmd], opts);

export function spawnAdb(args) {
  return spawn(ADB, args, { ...spawnOpts, stdio: ['ignore', 'pipe', 'pipe'] });
}

export async function devices() {
  const out = await adb(['devices', '-l']);
  return out.split(/\r?\n/).slice(1).filter(Boolean).map((line) => {
    const [serial, state, ...rest] = line.trim().split(/\s+/);
    const props = Object.fromEntries(rest.map((kv) => kv.split(':')));
    return { serial, state, ...props };
  });
}

export const adbPath = ADB;
