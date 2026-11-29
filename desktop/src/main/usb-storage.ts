// "USB storage" sync: no adb, no developer mode, no tablet app. The tablet is plugged in as a plain USB device
// (File transfer / MTP), the user runs nNote's Backup, and we find `nNote/**/*.note` and import it.
//
// Where the files can show up:
//   - Windows MTP ("portable device", no drive letter): reached through the Explorer shell (Shell.Application COM)
//     from a local PowerShell child process. Copying is asynchronous, so we wait until the expected bytes are there.
//   - A drive letter with \nNote (USB mass storage, or an SD card in a card reader).
//   - Linux: GVFS MTP mounts (/run/user/<uid>/gvfs/mtp:host=…/<storage>/nNote).
// All local; nothing here touches the network.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

export interface StorageFile {
  rel: string; // path under nNote/, "/" separated, e.g. "Work/Meetings.note"
  size: number;
  mtime: number; // ms
}

export interface StorageSource {
  kind: 'mtp' | 'drive' | 'gvfs';
  device: string; // e.g. "WAVE", "E:"
  storage: string; // e.g. "Internal shared storage"
  nnotePath: string | null; // readable path to the nNote folder (drive / gvfs); null for MTP (must be copied)
  files: StorageFile[];
}

/** Stable identity of what's on the device: changes when a new backup is written. */
export function fingerprint(s: StorageSource): string {
  const body = [...s.files].sort((a, b) => a.rel.localeCompare(b.rel)).map((f) => `${f.rel}|${f.size}|${Math.round(f.mtime / 1000)}`).join('\n');
  return createHash('sha256').update(`${s.device}\n${s.storage}\n${body}`).digest('hex');
}

export const newestBackup = (s: StorageSource): number => s.files.reduce((m, f) => Math.max(m, f.mtime), 0);

// ---------------------------------------------------------------- filesystem (drives, gvfs)

/** List *.note files under an nNote folder on a normal filesystem. */
export function listNoteFiles(nnoteDir: string, max = 5000): StorageFile[] {
  const out: StorageFile[] = [];
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > 8 || out.length >= max) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = path.join(dir, n);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p, `${rel}${n}/`, depth + 1);
      else if (/\.note$/i.test(n)) out.push({ rel: `${rel}${n}`, size: st.size, mtime: st.mtimeMs });
    }
  };
  walk(nnoteDir, '', 0);
  return out;
}

/** Windows drive letters (other than the system drive) with an nNote folder at the root. */
function scanDrives(): StorageSource[] {
  if (process.platform !== 'win32') return [];
  const sys = (process.env.SystemDrive ?? 'C:').toUpperCase();
  const out: StorageSource[] = [];
  for (let c = 68; c <= 90; c++) {
    const drive = `${String.fromCharCode(c)}:`;
    if (drive === sys) continue;
    const nn = `${drive}\\nNote`;
    if (!existsSync(nn)) continue;
    const files = listNoteFiles(nn);
    if (files.length) out.push({ kind: 'drive', device: drive, storage: drive, nnotePath: nn, files });
  }
  return out;
}

/** Linux GVFS MTP mounts. */
export function scanGvfs(root = `/run/user/${process.getuid?.() ?? 1000}/gvfs`): StorageSource[] {
  const out: StorageSource[] = [];
  let mounts: string[] = [];
  try {
    mounts = readdirSync(root).filter((m) => m.startsWith('mtp:'));
  } catch {
    return out;
  }
  for (const m of mounts) {
    let storages: string[] = [];
    try {
      storages = readdirSync(path.join(root, m));
    } catch {
      continue;
    }
    for (const st of storages) {
      const nn = path.join(root, m, st, 'nNote');
      if (!existsSync(nn)) continue;
      const files = listNoteFiles(nn);
      const device = decodeURIComponent(m.replace(/^mtp:host=/, '')).replace(/_[0-9A-Z]+$/, '');
      if (files.length) out.push({ kind: 'gvfs', device, storage: st, nnotePath: nn, files });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Windows MTP via PowerShell + Explorer shell

const isWSL = (): boolean => {
  if (process.platform !== 'linux') return false;
  try {
    return /microsoft/i.test(readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
};
const powershellAvailable = (): boolean => process.platform === 'win32' || isWSL();

/** Lists every portable device storage that has an nNote folder, with its .note files (JSON on stdout). */
export const SCAN_PS = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$shell = New-Object -ComObject Shell.Application
$out = @()
function Walk($folder, $rel, $depth, $files) {
  if ($depth -gt 8) { return }
  foreach ($i in $folder.Items()) {
    if ($i.IsFolder) { Walk $i.GetFolder ($rel + $i.Name + '/') ($depth + 1) $files }
    elseif ($i.Name -like '*.note') {
      $m = $i.ExtendedProperty('System.DateModified')
      $files.Add([pscustomobject]@{ rel = $rel + $i.Name; size = [int64]$i.ExtendedProperty('System.Size'); mtime = $(if ($m) { [int64](([DateTimeOffset]$m.ToUniversalTime()).ToUnixTimeMilliseconds()) } else { 0 }) }) | Out-Null
    }
  }
}
foreach ($dev in $shell.NameSpace(17).Items()) {
  if (-not $dev.IsFolder -or -not ($dev.Path -like '::*')) { continue }
  foreach ($st in $dev.GetFolder.Items()) {
    if (-not $st.IsFolder) { continue }
    $nn = $st.GetFolder.Items() | Where-Object { $_.Name -eq 'nNote' -and $_.IsFolder } | Select-Object -First 1
    if (-not $nn) { continue }
    $files = New-Object System.Collections.ArrayList
    Walk $nn.GetFolder '' 0 $files
    $out += [pscustomobject]@{ device = $dev.Name; storage = $st.Name; files = @($files) }
  }
}
ConvertTo-Json -InputObject @($out) -Depth 5 -Compress
`;

/** Copies <device>/<storage>/nNote into $Dest, then waits until $Expect bytes have arrived (CopyHere is async). */
export const COPY_PS = String.raw`
param([string]$Device, [string]$Storage, [string]$Dest, [int64]$Expect)
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject Shell.Application
$dev = $shell.NameSpace(17).Items() | Where-Object { $_.Name -eq $Device -and $_.Path -like '::*' } | Select-Object -First 1
if (-not $dev) { throw "device not found" }
$st = $dev.GetFolder.Items() | Where-Object { $_.Name -eq $Storage } | Select-Object -First 1
$nn = $st.GetFolder.Items() | Where-Object { $_.Name -eq 'nNote' } | Select-Object -First 1
if (-not $nn) { throw "nNote folder not found" }
$shell.NameSpace($Dest).CopyHere($nn, 4 + 16 + 1024)   # no progress UI, yes to all, no error UI
$deadline = (Get-Date).AddMinutes(10)
$last = -1; $stable = 0
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 400
  $size = [int64](Get-ChildItem -Recurse -File $Dest -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
  if ($size -ge $Expect -and $size -eq $last) { $stable++ } else { $stable = 0 }
  if ($stable -ge 3) { Write-Output $size; exit 0 }
  $last = $size
}
throw "copy timed out at $last of $Expect bytes"
`;

async function runPowerShell(script: string, args: string[] = [], timeout = 30000): Promise<string> {
  // A script block with params via -Command; base64 (UTF-16LE) avoids any quoting issues.
  const wrapped = `& { ${script} } ${args.map((a) => `'${a.replace(/'/g, "''")}'`).join(' ')}`;
  const encoded = Buffer.from(wrapped, 'utf16le').toString('base64');
  const { stdout } = await execFileP('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    timeout,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    cwd: process.platform === 'win32' ? undefined : '/mnt/c', // WSL: Windows process needs a Windows cwd
  });
  return stdout;
}

/** Parse the scan script's JSON (exported for tests). */
export function parseScanOutput(json: string): StorageSource[] {
  const t = json.replace(/^﻿/, '').trim();
  if (!t) return [];
  const raw = JSON.parse(t) as { device: string; storage: string; files: StorageFile[] | StorageFile | null }[] | null;
  return (raw ?? [])
    .map((r) => ({
      kind: 'mtp' as const,
      device: r.device,
      storage: r.storage,
      nnotePath: null,
      files: (Array.isArray(r.files) ? r.files : r.files ? [r.files] : []).map((f) => ({ rel: f.rel, size: Number(f.size) || 0, mtime: Number(f.mtime) || 0 })),
    }))
    .filter((s) => s.files.length > 0);
}

async function scanMtp(): Promise<StorageSource[]> {
  if (!powershellAvailable()) return [];
  try {
    return parseScanOutput(await runPowerShell(SCAN_PS, [], 30000));
  } catch {
    return [];
  }
}

/** Everything plugged in right now that holds nNote backups. */
export async function scanStorage(): Promise<StorageSource[]> {
  return [...(await scanMtp()), ...scanDrives(), ...(process.platform === 'linux' ? scanGvfs() : [])];
}

/** A temp dir on a Windows-native disk (MTP copies target it; from WSL, the Windows %TEMP%). */
async function windowsTemp(): Promise<{ local: string; win: string }> {
  if (process.platform === 'win32') {
    const d = path.join(tmpdir(), `msync-usb-${Date.now()}`);
    return { local: d, win: d };
  }
  const { stdout } = await execFileP('cmd.exe', ['/c', 'echo %TEMP%'], { cwd: '/mnt/c' });
  const win = `${stdout.trim()}\\msync-usb-${Date.now()}`;
  const { stdout: local } = await execFileP('wslpath', [win]);
  return { local: local.trim(), win };
}

/**
 * Make the source's nNote folder readable on disk. Returns the folder to import from (it contains `nNote/`)
 * and a cleanup function. Drives / gvfs are read in place; MTP is copied to a temp folder first.
 */
export async function materialize(s: StorageSource): Promise<{ dir: string; cleanup: () => void }> {
  if (s.nnotePath) return { dir: path.dirname(s.nnotePath), cleanup: () => undefined };
  const tmp = await windowsTemp();
  mkdirSync(tmp.local, { recursive: true });
  const expect = s.files.reduce((a, f) => a + f.size, 0);
  try {
    await runPowerShell(COPY_PS, [s.device, s.storage, tmp.win, String(expect)], 11 * 60 * 1000);
  } catch (e) {
    rmSync(tmp.local, { recursive: true, force: true });
    throw new Error(`Couldn't copy from ${s.device}: ${(e as Error).message.split('\n')[0]}`);
  }
  return { dir: tmp.local, cleanup: () => rmSync(tmp.local, { recursive: true, force: true }) };
}
