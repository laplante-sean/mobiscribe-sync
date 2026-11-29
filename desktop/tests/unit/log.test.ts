import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppLog, formatEntry } from '../../src/main/log';

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('AppLog', () => {
  it('batches entries to listeners and appends them to the log file', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'msync-log-'));
    const log = new AppLog();
    log.setDir(dir);
    const batches: number[][] = [];
    log.onEntries((b) => batches.push(b.map((e) => e.id)));
    log.info('sync', 'Checking the tablet…');
    log.debug('sync', 'Keyguard: not showing');
    log.error('usb', 'copy failed');
    await wait(250);
    expect(batches).toEqual([[1, 2, 3]]);
    const lines = readFileSync(path.join(dir, 'msync.log'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} ERROR \[usb\] copy failed$/);
  });
  it('keeps a bounded buffer, and clear() empties it', () => {
    const log = new AppLog();
    for (let i = 0; i < 3100; i++) log.debug('x', String(i));
    const e = log.entries();
    expect(e).toHaveLength(3000);
    expect(e[0]!.msg).toBe('100');
    log.clear();
    expect(log.entries()).toHaveLength(0);
  });
  it('rotates a large log file', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'msync-log-'));
    writeFileSync(path.join(dir, 'msync.log'), 'x'.repeat(2 * 1024 * 1024 + 1));
    const log = new AppLog();
    log.setDir(dir);
    log.info('app', 'started');
    await wait(250);
    expect(readFileSync(path.join(dir, 'msync.log'), 'utf8')).toMatch(/INFO  \[app\] started\n$/);
    expect(readFileSync(path.join(dir, 'msync.log.1'), 'utf8').length).toBeGreaterThan(2 * 1024 * 1024);
  });
  it('formats entries', () => {
    expect(formatEntry({ id: 1, t: new Date(2026, 10, 29, 9, 5, 7, 42).getTime(), level: 'warn', scope: 'ocr', msg: 'hi' })).toBe('2026-11-29 09:05:07.042 WARN  [ocr] hi');
  });
});
