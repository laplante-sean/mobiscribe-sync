// Hands-free nNote backup over adb: wake → `adb backup -noapk ntx.note2` → drive the system
// confirmation dialog by keyboard focus → wait for the stream. Port of tools/pull.mjs.
// See docs/nnote-format.md ("Getting the data") for why focus+Enter instead of taps.
import { statSync } from 'node:fs';
import type { Adb } from './adb';
import { NNOTE_PKG } from './adb';
import { log } from './log';

const CONFIRM_PKG = 'com.android.backupconfirm';
const ALLOW_ID = `${CONFIRM_PKG}:id/button_allow`;
const UI_DUMP = '/data/local/tmp/msync-ui.xml'; // not /sdcard: don't litter the user's storage

export type BackupStage = 'preparing' | 'confirming' | 'transferring';
export interface BackupHooks {
  onStage(stage: BackupStage, message: string): void;
  onBytes(bytes: number): void;
  signal: AbortSignal;
}

export class BackupError extends Error {}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      rej(new BackupError('Cancelled'));
    }, { once: true });
  });

async function dumpUi(adb: Adb): Promise<string> {
  return adb.shell(`uiautomator dump ${UI_DUMP} >/dev/null 2>&1; cat ${UI_DUMP}; rm -f ${UI_DUMP}`, { timeout: 20000 });
}

/** resource-id of the focused node in a uiautomator dump. Exported for tests. */
export function focusedId(xml: string): string | null {
  for (const n of xml.match(/<node [^>]*focused="true"[^>]*>/g) ?? []) {
    const id = /resource-id="([^"]*)"/.exec(n)?.[1];
    if (id) return id;
  }
  return null;
}

/** Run a backup into `destFile` (a local path). Resolves when the stream has finished. */
export async function runBackup(adb: Adb, destFile: string, hooks: BackupHooks): Promise<void> {
  const { signal } = hooks;
  hooks.onStage('preparing', 'Waking the tablet…');
  await adb.shell('input keyevent KEYCODE_WAKEUP');
  await sleep(400, signal);
  const win = await adb.shell('dumpsys window | grep -m1 isKeyguardShowing');
  log.debug('sync', `Keyguard: ${/isKeyguardShowing=true/.test(win) ? 'showing (locked)' : 'not showing'}`);
  if (/isKeyguardShowing=true/.test(win)) throw new BackupError('The tablet is locked. Unlock it and try again.');

  const target = await adb.toAdbPath(destFile);
  log.debug('sync', `adb backup -noapk -f ${target} ${NNOTE_PKG}`);
  const proc = adb.spawn(['backup', '-noapk', '-f', target, NNOTE_PKG]);
  let exited = false;
  let output = '';
  proc.stdout?.on('data', (d: Buffer) => (output += d.toString()));
  proc.stderr?.on('data', (d: Buffer) => (output += d.toString()));
  const done = new Promise<number | null>((res) => proc.on('exit', (code) => ((exited = true), res(code))));
  const kill = (): void => {
    if (!exited) proc.kill();
  };
  signal.addEventListener('abort', kill, { once: true });

  try {
    // 1) Wait for the confirmation activity.
    hooks.onStage('confirming', 'Approving the backup on the tablet…');
    let xml = '';
    for (let i = 0; i < 40 && !exited; i++) {
      await sleep(500, signal);
      xml = await dumpUi(adb);
      if (xml.includes(CONFIRM_PKG)) break;
    }
    if (xml.includes(CONFIRM_PKG)) log.debug('sync', 'Backup confirmation screen is showing');
    if (!xml.includes(CONFIRM_PKG)) throw new BackupError(exited ? `adb backup ended early: ${output.trim()}` : 'The backup confirmation screen never appeared.');

    // 2) Move focus to "Back up my data" and press Enter. Only press Enter when it's focused,
    //    so we can never hit "Do not back up".
    let confirmed = false;
    for (let i = 0; i < 8; i++) {
      log.debug('sync', `Focused: ${focusedId(xml) ?? 'nothing'}`);
      if (focusedId(xml) === ALLOW_ID) {
        log.debug('sync', 'Pressing Enter on "Back up my data"');
        await adb.shell('input keyevent KEYCODE_ENTER');
        confirmed = true;
        break;
      }
      await adb.shell('input keyevent KEYCODE_TAB');
      await sleep(300, signal);
      xml = await dumpUi(adb);
    }
    if (!confirmed) throw new BackupError('Could not select "Back up my data" on the tablet. Tap it there to continue.');

    // 3) Stream arrives; report size as it grows.
    hooks.onStage('transferring', 'Copying notebooks over USB…');
    const started = Date.now();
    while (!exited) {
      await sleep(400, signal);
      try {
        hooks.onBytes(statSync(destFile).size);
      } catch {
        /* not created yet */
      }
      if (Date.now() - started > 15 * 60 * 1000) throw new BackupError('The backup took longer than 15 minutes.');
    }
    const code = await done;
    log.debug('sync', `adb backup exited with ${code}${output.trim() ? `: ${output.trim()}` : ''}`);
    if (code !== 0) throw new BackupError(`adb backup failed (exit ${code}): ${output.trim()}`);
    hooks.onBytes(statSync(destFile).size);
  } catch (e) {
    kill();
    if (signal.aborted) throw new BackupError('Cancelled');
    throw e;
  } finally {
    signal.removeEventListener('abort', kill);
  }
}
