#!/usr/bin/env node
// Pull all nNote notebooks from a USB-connected MobiScribe without touching the device.
//   node tools/pull.mjs [outDir]      (default: ./out/pull-<timestamp>)
// Flow: wake screen -> `adb backup -noapk ntx.note2` -> auto-confirm the system dialog by
// keyboard focus (Tab until "Back up my data" is focused, then Enter) -> extract the tar.
import { mkdirSync, readFileSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { adb, shell, spawnAdb, devices, toAdbPath, adbPath } from './lib/adb.mjs';
import { abToTar, readTar } from './lib/ab.mjs';

const PKG = 'ntx.note2';
const CONFIRM_PKG = 'com.android.backupconfirm';
const UI_DUMP = '/data/local/tmp/msync-ui.xml';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.error('[pull]', ...a);

async function dumpUi() {
  const xml = await shell(`uiautomator dump ${UI_DUMP} >/dev/null 2>&1; cat ${UI_DUMP}; rm -f ${UI_DUMP}`, { timeout: 20000 });
  return xml;
}

function focusedId(xml) {
  const m = xml.match(/<node [^>]*focused="true"[^>]*>/g) || [];
  for (const n of m) {
    const id = n.match(/resource-id="([^"]*)"/)?.[1];
    if (id) return id;
  }
  return null;
}

async function ensureReady() {
  const devs = (await devices()).filter((d) => d.state === 'device');
  if (devs.length === 0) throw new Error('No authorized device connected');
  if (devs.length > 1) throw new Error('More than one device connected; set ANDROID_SERIAL');
  log('device', devs[0].serial, devs[0].model || '');
  await shell('input keyevent KEYCODE_WAKEUP');
  await sleep(500);
  const win = await shell('dumpsys window | grep -E "isKeyguardShowing|mCurrentFocus"');
  if (/isKeyguardShowing=true/.test(win)) throw new Error('Device is locked; unlock it and retry');
}

async function autoConfirm(isDone) {
  // Wait for the confirmation activity.
  let xml = '';
  for (let i = 0; i < 30 && !isDone(); i++) {
    xml = await dumpUi();
    if (xml.includes(CONFIRM_PKG)) break;
    await sleep(500);
  }
  if (!xml.includes(CONFIRM_PKG)) throw new Error('Backup confirmation screen never appeared');
  log('confirmation screen up; moving focus to "Back up my data"');
  // The buttons report 0x0 bounds on this firmware, so tapping is unreliable; use focus + Enter.
  for (let i = 0; i < 8; i++) {
    const id = focusedId(xml);
    if (id === `${CONFIRM_PKG}:id/button_allow`) {
      await shell('input keyevent KEYCODE_ENTER');
      log('confirmed');
      return;
    }
    await shell('input keyevent KEYCODE_TAB');
    await sleep(300);
    xml = await dumpUi();
  }
  throw new Error('Could not focus the "Back up my data" button');
}

async function backup(abFile) {
  const target = await toAdbPath(abFile);
  const proc = spawnAdb(['backup', '-noapk', '-f', target, PKG]);
  let exited = false, stderr = '';
  proc.stderr.on('data', (d) => { stderr += d; });
  proc.stdout.on('data', (d) => { stderr += d; });
  const done = new Promise((res) => proc.on('exit', (code) => { exited = true; res(code); }));
  await sleep(1500);
  try {
    await autoConfirm(() => exited);
  } catch (e) {
    proc.kill();
    throw e;
  }
  const timer = setTimeout(() => proc.kill(), 10 * 60 * 1000);
  const code = await done;
  clearTimeout(timer);
  if (code !== 0) throw new Error(`adb backup exited ${code}: ${stderr.trim()}`);
}

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.resolve(process.argv[2] || path.join('out', `pull-${stamp}`));
  mkdirSync(outDir, { recursive: true });
  log('adb:', adbPath);
  await ensureReady();
  const abFile = path.join(outDir, 'backup.ab');
  const t0 = Date.now();
  await backup(abFile);
  const ab = readFileSync(abFile);
  const { tar } = abToTar(ab);
  const entries = readTar(tar);
  let files = 0;
  for (const e of entries) {
    const dest = path.join(outDir, 'extracted', e.path);
    if (!dest.startsWith(path.join(outDir, 'extracted') + path.sep)) throw new Error(`Unsafe tar path: ${e.path}`);
    if (e.type === '5') { mkdirSync(dest, { recursive: true }); continue; }
    if (e.type !== '0') continue;
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, e.data);
    if (e.mtime) utimesSync(dest, e.mtime, e.mtime);
    files++;
  }
  log(`backup ${(ab.length / 1e6).toFixed(1)} MB, ${files} files, ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${outDir}`);
  console.log(outDir);
}

main().catch((e) => { console.error('[pull] ERROR:', e.message); process.exit(1); });
