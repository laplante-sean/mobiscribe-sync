import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseIndexMeta } from '../../src/main/nnote/format';
import { findNoteFiles, folderPathFor, loadNoteSources, notesFromBundle } from '../../src/main/import';
import { Library } from '../../src/main/library/library';
import { readTar } from '../../src/main/nnote/ab';
import { appFiles, indexFileWithMeta, makeTar, noteDb, noteFile, uuid, type FxNotebook } from './fixtures';

const nb = (n: number, pages = 2): FxNotebook => ({
  uuid: uuid(n),
  pages: Array.from({ length: pages }, (_, i) => ({ id: uuid(n * 100 + i), layer: uuid(n * 1000 + i), strokes: [{ points: [[0.1, 0.1 + i / 100], [0.2, 0.2]] }] })),
});

describe('.note metadata', () => {
  it('parseIndexMeta reads title, dates, uuid, landscape', () => {
    const m = parseIndexMeta(indexFileWithMeta([uuid(1), uuid(2)], { title: 'Ideas ✍', uuid: uuid(9), created: 1795000000000, modified: 1795000009000, landscape: true }));
    expect(m).toMatchObject({ pages: [uuid(1), uuid(2)], currentPage: 1, title: 'Ideas ✍', uuid: uuid(9), created: 1795000000000, modified: 1795000009000, landscape: true });
  });
});

describe('finding notebooks', () => {
  it('folderPathFor uses the nNote folder structure, else the chosen root', () => {
    expect(folderPathFor('/media/sd/nNote/Work/Meetings.note', '/media/sd')).toBe('/Work/');
    expect(folderPathFor('/media/sd/nNote/First.note', '/media/sd')).toBe('/');
    expect(folderPathFor('/media/sd/backups/nNote/A/B/x.note', '/media/sd')).toBe('/A/B/');
    expect(folderPathFor('/home/me/notes/Work/x.note', '/home/me/notes')).toBe('/Work/');
    expect(folderPathFor('/home/me/notes/x.note', '/home/me/notes')).toBe('/');
  });

  let dir = '';
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));
  it('findNoteFiles walks folders, skips system/hidden dirs, accepts files directly', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'msync-find-'));
    for (const p of ['nNote/Work/a.note', 'nNote/b.NOTE', 'x.msync', 'System Volume Information/c.note', '.hidden/d.note', 'nNote/readme.txt']) {
      mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      writeFileSync(path.join(dir, p), 'x');
    }
    const found = findNoteFiles([dir]).map((f) => path.relative(dir, f.file).split(path.sep).join('/')).sort();
    expect(found).toEqual(['nNote/Work/a.note', 'nNote/b.NOTE', 'x.msync'].sort());
    expect(findNoteFiles([path.join(dir, 'x.msync')])).toHaveLength(1);
  });

  it('bundles (.msync) keep folders', () => {
    const bundle = makeTar(new Map([['nNote/Work/Meetings.note', noteFile(nb(1), 'Meetings')], ['nNote/First.note', noteFile(nb(2), 'First')]]));
    expect(notesFromBundle(bundle, 'x.msync').map((n) => n.folderPath)).toEqual(['/Work/', '/']);
  });
});

describe('Library.importNotes', () => {
  let dir: string;
  let lib: Library;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'msync-imp-'));
    lib = new Library(dir);
  });
  afterEach(() => {
    lib.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('imports titles/folders from the files, never marks other notebooks removed, re-import is a no-op', () => {
    // Existing library from a USB sync with notebook 1.
    lib.ingest(lib.beginRun({}), readTar(makeTar(appFiles([nb(1)], noteDb([{ uuid: uuid(1), title: 'Old one' }])))), 1);
    // SD card brings notebook 2 (in a folder) and 3 (landscape).
    const run = lib.importNotes(lib.beginRun({}, 'sdcard'), [
      { folderPath: '/Work/', data: noteFile(nb(2, 3), 'Meetings'), label: 'Meetings.note' },
      { folderPath: '/', data: noteFile(nb(3), 'Sketches', { landscape: true }), label: 'Sketches.note' },
    ]).run;
    expect(run).toMatchObject({ status: 'ok', source: 'sdcard', notebooksNew: 2, notebooksRemoved: 0 });
    const snap = lib.snapshot();
    expect(snap.notebooks.map((n) => [n.title, n.folderPath, n.pageCount, n.removed]).sort()).toEqual([
      ['Meetings', '/Work/', 3, false],
      ['Old one', '/', 2, false],
      ['Sketches', '/', 2, false],
    ]);
    expect(snap.notebooks.find((n) => n.title === 'Sketches')!.landscape).toBe(true);
    expect(snap.folders.map((f) => f.path)).toContain('/Work/');
    expect(lib.notebookFiles(uuid(2)).size).toBeGreaterThan(3);
    const again = lib.importNotes(lib.beginRun({}, 'bluetooth'), [{ folderPath: '/Work/', data: noteFile(nb(2, 3), 'Meetings'), label: 'x' }]).run;
    expect(again).toMatchObject({ notebooksNew: 0, notebooksUpdated: 0, notebooksRemoved: 0, filesNew: 0 });
  });

  it('rejects files that are not nNote notebooks', () => {
    expect(() => lib.importNotes(lib.beginRun({}), [{ folderPath: '/', data: makeTar(new Map([['x.txt', Buffer.from('x')]])), label: 'x' }])).toThrow(/Not an nNote notebook/);
  });

  it('loadNoteSources reads a real folder tree', () => {
    const root = path.join(dir, 'sd');
    mkdirSync(path.join(root, 'nNote', 'Work'), { recursive: true });
    writeFileSync(path.join(root, 'nNote', 'Work', 'M.note'), noteFile(nb(4), 'M'));
    expect(loadNoteSources([root]).map((s) => s.folderPath)).toEqual(['/Work/']);
  });
});
