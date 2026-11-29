import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fingerprint, listNoteFiles, newestBackup, parseScanOutput, scanGvfs, type StorageSource } from '../../src/main/usb-storage';

describe('parseScanOutput (PowerShell JSON)', () => {
  it('reads devices and files; tolerates BOM, single-object collapse, empty output', () => {
    const json =
      '﻿[{"device":"WAVE","storage":"Internal shared storage","files":[{"rel":"Work/M.note","size":10,"mtime":1795000000000},{"rel":"A.note","size":"5","mtime":0}]},' +
      '{"device":"Other","storage":"Card","files":{"rel":"B.note","size":3,"mtime":1}},{"device":"Empty","storage":"x","files":[]}]';
    const s = parseScanOutput(json);
    expect(s.map((x) => [x.device, x.files.length])).toEqual([
      ['WAVE', 2],
      ['Other', 1],
    ]);
    expect(s[0]!.files[1]).toEqual({ rel: 'A.note', size: 5, mtime: 0 });
    expect(s[0]!.kind).toBe('mtp');
    expect(parseScanOutput('')).toEqual([]);
    expect(parseScanOutput('[]')).toEqual([]);
  });
});

describe('fingerprint', () => {
  const src = (files: StorageSource['files']): StorageSource => ({ kind: 'mtp', device: 'WAVE', storage: 'Internal', nnotePath: null, files });
  it('is order-independent and changes when a backup changes', () => {
    const a = src([{ rel: 'A.note', size: 1, mtime: 1000 }, { rel: 'B.note', size: 2, mtime: 2000 }]);
    const b = src([{ rel: 'B.note', size: 2, mtime: 2000 }, { rel: 'A.note', size: 1, mtime: 1000 }]);
    expect(fingerprint(a)).toBe(fingerprint(b));
    expect(fingerprint(a)).not.toBe(fingerprint(src([{ rel: 'A.note', size: 1, mtime: 1000 }, { rel: 'B.note', size: 3, mtime: 2000 }])));
    expect(fingerprint(a)).not.toBe(fingerprint(src([{ rel: 'A.note', size: 1, mtime: 1000 }, { rel: 'B.note', size: 2, mtime: 9000 }])));
    expect(newestBackup(a)).toBe(2000);
  });
});

describe('filesystem sources', () => {
  let dir = '';
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));
  it('listNoteFiles walks nNote folders', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'msync-usb-'));
    mkdirSync(path.join(dir, 'Work'), { recursive: true });
    writeFileSync(path.join(dir, 'Work', 'M.note'), 'abc');
    writeFileSync(path.join(dir, 'First.NOTE'), 'x');
    writeFileSync(path.join(dir, 'readme.txt'), 'x');
    utimesSync(path.join(dir, 'Work', 'M.note'), 1795000000, 1795000000);
    const f = listNoteFiles(dir).sort((a, b) => a.rel.localeCompare(b.rel));
    expect(f.map((x) => [x.rel, x.size])).toEqual([
      ['First.NOTE', 1],
      ['Work/M.note', 3],
    ]);
    expect(f[1]!.mtime).toBe(1795000000000);
  });
  // GVFS is Linux-only, and its mount names ("mtp:host=…") can't exist on Windows (":" isn't allowed in file names).
  it.skipIf(process.platform === 'win32')('scanGvfs finds MTP mounts with nNote folders', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'msync-gvfs-'));
    const nn = path.join(dir, 'mtp:host=Netronix_WAVE_TCE00', 'Internal shared storage', 'nNote');
    mkdirSync(nn, { recursive: true });
    writeFileSync(path.join(nn, 'A.note'), 'x');
    mkdirSync(path.join(dir, 'mtp:host=Phone_X', 'Internal shared storage'), { recursive: true }); // no nNote
    mkdirSync(path.join(dir, 'smb-share:server=x'), { recursive: true });
    const s = scanGvfs(dir);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: 'gvfs', device: 'Netronix_WAVE', storage: 'Internal shared storage', nnotePath: nn });
  });
});
