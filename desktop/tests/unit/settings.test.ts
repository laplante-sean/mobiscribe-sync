import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_EXPORT, SettingsStore } from '../../src/main/settings';

let dir = '';
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));
const file = (): string => path.join((dir = mkdtempSync(path.join(tmpdir(), 'msync-set-'))), 'settings.json');

describe('SettingsStore', () => {
  it('defaults: auto theme (follow the OS), auto-detect adb', () => {
    expect(new SettingsStore(file()).get()).toEqual({ adbPath: null, theme: 'auto', textSource: 'device', ocrAuto: true, bluetoothAuto: true, usbStorageAuto: true, exportDir: null, exportPrefs: DEFAULT_EXPORT, issueDestinations: [], issueFolders: {} });
  });
  it('persists the theme', () => {
    const f = file();
    new SettingsStore(f).set({ theme: 'dark' });
    expect(new SettingsStore(f).get().theme).toBe('dark');
  });
  it('repairs an invalid stored theme and keeps old settings files working', () => {
    const f = file();
    writeFileSync(f, JSON.stringify({ adbPath: 'C:/adb.exe', theme: 'purple', exportPrefs: { format: 'gif', scale: 9, paper: 'a4' } }));
    expect(new SettingsStore(f).get()).toMatchObject({ adbPath: 'C:/adb.exe', theme: 'auto', exportPrefs: { ...DEFAULT_EXPORT, paper: 'a4' } });
    writeFileSync(f, JSON.stringify({ adbPath: null })); // Phase 1 file, no theme key
    expect(new SettingsStore(f).get().theme).toBe('auto');
  });
});
