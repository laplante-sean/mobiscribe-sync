import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Library } from '../../src/main/library/library';
import { readTar } from '../../src/main/nnote/ab';
import { appFiles, makeTar, noteDb, uuid, type FxNotebook } from './fixtures';

const NB1 = uuid(101);
const NB2 = uuid(102);

function nb(id: string, n: number, extra = 0): FxNotebook {
  return {
    uuid: id,
    pages: Array.from({ length: n }, (_, i) => ({
      id: uuid(Number(id.slice(-3)) * 100 + i),
      layer: uuid(Number(id.slice(-3)) * 1000 + i),
      strokes: [{ points: [[0.1, 0.1 + i * 0.01 + extra * 0.001], [0.2, 0.2]] }],
      marks: i === 0 ? ['*'] : undefined,
      ocr: `page ${i + 1}`,
    })),
  };
}

function backup(notebooks: FxNotebook[], books: Parameters<typeof noteDb>[0], folders: string[] = []): ReturnType<typeof readTar> {
  return readTar(makeTar(appFiles(notebooks, noteDb(books, folders))));
}

let dir: string;
let lib: Library;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'msync-lib-'));
  lib = new Library(dir);
});
afterEach(() => {
  lib.close();
  rmSync(dir, { recursive: true, force: true });
});

const sync = (entries: ReturnType<typeof readTar>) => lib.ingest(lib.beginRun({ serial: 'X', model: 'WAVE' }), entries, 1234).run;

describe('Library ingest', () => {
  const books = [
    { uuid: NB1, title: 'Meetings', path: '/Work/' },
    { uuid: NB2, title: 'Ideas' },
  ];

  it('first sync indexes notebooks, folders, pages', () => {
    const run = sync(backup([nb(NB1, 3), nb(NB2, 1)], books, ['Work']));
    expect(run).toMatchObject({ status: 'ok', notebooksNew: 2, notebooksUpdated: 0, notebooksRemoved: 0 });
    const snap = lib.snapshot();
    expect(snap.folders.map((f) => f.path)).toEqual(['/', '/Work/']);
    const m = snap.notebooks.find((n) => n.uuid === NB1)!;
    expect(m).toMatchObject({ title: 'Meetings', folderPath: '/Work/', pageCount: 3, removed: false, inTrash: false });
    expect(m.coverSha256).toMatch(/^[0-9a-f]{64}$/);
    const pages = lib.pages(NB1);
    expect(pages.map((p) => p.idx)).toEqual([0, 1, 2]);
    expect(pages[0]).toMatchObject({ bookmarked: true, deviceOcr: 'page 1', layerCount: 1, parseError: null });
  });

  it('re-sync of identical data: no changes, no new blobs', () => {
    sync(backup([nb(NB1, 2)], books));
    const run2 = sync(backup([nb(NB1, 2)], books));
    expect(run2).toMatchObject({ notebooksNew: 0, notebooksUpdated: 0, notebooksRemoved: 0, filesNew: 0 });
  });

  it('detects updated notebooks and only stores changed files', () => {
    const r1 = sync(backup([nb(NB1, 2), nb(NB2, 1)], books));
    const r2 = sync(backup([nb(NB1, 3), nb(NB2, 1)], books)); // NB1 gained a page
    expect(r2).toMatchObject({ notebooksNew: 0, notebooksUpdated: 1 });
    expect(r2.filesNew).toBeGreaterThan(0);
    expect(r2.filesNew).toBeLessThan(r1.filesNew!);
    const n1 = lib.snapshot().notebooks.find((n) => n.uuid === NB1)!;
    expect(n1.lastChangedRun).toBe(r2.id);
    expect(lib.snapshot().notebooks.find((n) => n.uuid === NB2)!.lastChangedRun).toBe(r1.id);
  });

  it('keeps notebooks deleted on the tablet, viewable from their last snapshot', () => {
    sync(backup([nb(NB1, 2), nb(NB2, 1)], books));
    const before = lib.notebookFiles(NB2);
    const r2 = sync(backup([nb(NB1, 2)], books.slice(0, 1)));
    expect(r2.notebooksRemoved).toBe(1);
    const n2 = lib.snapshot().notebooks.find((n) => n.uuid === NB2)!;
    expect(n2.removed).toBe(true);
    expect(lib.notebookFiles(NB2)).toEqual(before);
    expect(before.size).toBeGreaterThan(3);
    // Removal is counted once, not on every later sync.
    expect(sync(backup([nb(NB1, 2)], books.slice(0, 1))).notebooksRemoved).toBe(0);
  });

  it('notebook in the tablet recycle bin is flagged, and comes back when restored', () => {
    sync(backup([nb(NB1, 1)], [{ uuid: NB1, title: 'Meetings', deleted: true }]));
    expect(lib.snapshot().notebooks[0]!.inTrash).toBe(true);
    sync(backup([nb(NB1, 1)], [{ uuid: NB1, title: 'Meetings' }]));
    expect(lib.snapshot().notebooks[0]!.inTrash).toBe(false);
  });

  it('rejects a backup without the nNote database and records nothing', () => {
    const entries = readTar(makeTar(new Map([['apps/ntx.note2/f/x', Buffer.from('x')]])));
    const id = lib.beginRun({});
    expect(() => lib.ingest(id, entries, 1)).toThrow(/no nNote database/);
    lib.failRun(id, 'error', 'x');
    expect(lib.snapshot().notebooks).toEqual([]);
    expect(lib.runs()[0]!.status).toBe('error');
  });

  it('a crash mid-sync leaves no running rows after reopen', () => {
    lib.beginRun({});
    lib.close();
    lib = new Library(dir);
    expect(lib.runs()[0]!.status).toBe('error');
  });
});
