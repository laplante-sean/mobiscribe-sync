// The local notebook library: blob store + SQLite index + ingest of a device backup.
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { BlobStore, sha256 } from './blobs';
import { openLibraryDb, tx } from './db';
import type { TarEntry } from '../nnote/ab';
import { parseIndex, parseIndexMeta, parseOcrResult, parsePage, parsePageInfo } from '../nnote/format';
import { readTar } from '../nnote/ab';
import type { FolderSummary, LibrarySnapshot, NotebookSummary, PageSummary, SyncRun, SyncSource } from '../../shared/types';

/** Paths inside the backup tar that belong to nNote's data. */
const APP_PREFIX = 'apps/ntx.note2/';

export interface IngestResult {
  run: SyncRun;
}

interface FileRec {
  path: string; // relative to APP_PREFIX
  sha: string;
  size: number;
  mtime: number;
  data: Buffer;
}

export interface BookRow {
  bookUuid: string;
  folderId: number;
  bookPath: string;
  bookTitle: string;
  isLandscape: number;
  createTime: number | null;
  modifiedTime: number | null;
  isDeleted: number;
}

export class Library {
  readonly db: DatabaseSync;
  readonly blobs: BlobStore;

  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true });
    this.blobs = new BlobStore(path.join(root, 'blobs'));
    this.db = openLibraryDb(path.join(root, 'library.db'));
    // A crash mid-sync leaves a 'running' row; mark it.
    this.db.prepare("UPDATE sync_runs SET status='error', error='interrupted', finished_at=? WHERE status='running'").run(Date.now());
  }

  close(): void {
    this.db.close();
  }

  beginRun(device: { serial?: string; model?: string }, source: SyncSource = 'usb'): number {
    const r = this.db
      .prepare("INSERT INTO sync_runs(started_at, status, device_serial, device_model, source) VALUES (?, 'running', ?, ?, ?)")
      .run(Date.now(), device.serial ?? null, device.model ?? null, source);
    return Number(r.lastInsertRowid);
  }

  failRun(runId: number, status: 'error' | 'cancelled', error: string): SyncRun {
    this.db.prepare('UPDATE sync_runs SET status=?, error=?, finished_at=? WHERE id=?').run(status, error, Date.now(), runId);
    return this.run(runId)!;
  }

  /**
   * Store all files from a backup as snapshot `runId` and refresh the notebook index.
   * `partial` = metadata supplied by the caller (imports of individual `.note` files): no nNote database
   * needed, and notebooks NOT in this batch are left alone (not marked removed).
   */
  ingest(runId: number, entries: TarEntry[], backupBytes: number, partial?: { books: Map<string, BookRow>; folders: FolderMeta[] }): IngestResult {
    const files: FileRec[] = [];
    let filesNew = 0;
    for (const e of entries) {
      if (e.type !== '0' || !e.path.startsWith(APP_PREFIX)) continue;
      const rel = e.path.slice(APP_PREFIX.length);
      if (rel === '_manifest') continue;
      const [sha, isNew] = this.blobs.put(e.data);
      if (isNew) filesNew++;
      files.push({ path: rel, sha, size: e.data.length, mtime: e.mtime, data: e.data });
    }
    if (!partial && !files.some((f) => f.path === 'db/NoteFolderPathList')) {
      throw new Error('The backup has no nNote database. Is this an nNote backup? (Did nNote get cleared or updated?)');
    }
    const { books, folders } = partial ?? readNoteDb(files);
    const byPath = new Map(files.map((f) => [f.path, f]));

    // Group notebook files.
    const nbFiles = new Map<string, FileRec[]>();
    for (const f of files) {
      const m = /^f\/notebook_([0-9a-f-]{36})\/(.+)$/.exec(f.path);
      if (!m) continue;
      const list = nbFiles.get(m[1]!) ?? [];
      list.push(f);
      nbFiles.set(m[1]!, list);
    }

    let nNew = 0;
    let nUpdated = 0;
    let nRemoved = 0;
    tx(this.db, () => {
      const insBlob = this.db.prepare('INSERT OR IGNORE INTO blobs(sha256, size, first_run) VALUES (?, ?, ?)');
      const insSnap = this.db.prepare('INSERT INTO snapshot_files(run_id, path, sha256, mtime) VALUES (?, ?, ?, ?)');
      for (const f of files) {
        insBlob.run(f.sha, f.size, runId);
        insSnap.run(runId, f.path, f.sha, f.mtime);
      }

      // Folders
      const upFolder = this.db.prepare(
        'INSERT INTO folders(path, name, created, modified, last_seen_run) VALUES (?, ?, ?, ?, ?) ' +
          'ON CONFLICT(path) DO UPDATE SET name=excluded.name, created=excluded.created, modified=excluded.modified, last_seen_run=excluded.last_seen_run',
      );
      for (const fo of folders) upFolder.run(fo.path, fo.name, fo.created, fo.modified, runId);

      // Notebooks
      const getNb = this.db.prepare('SELECT content_hash FROM notebooks WHERE uuid=?');
      const upNb = this.db.prepare(`
        INSERT INTO notebooks(uuid, title, folder_path, landscape, created, modified, in_trash, removed_run,
                              first_seen_run, last_seen_run, last_changed_run, content_hash, page_count, size, cover_sha256)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(uuid) DO UPDATE SET title=excluded.title, folder_path=excluded.folder_path, landscape=excluded.landscape,
          created=excluded.created, modified=excluded.modified, in_trash=excluded.in_trash, removed_run=NULL,
          last_seen_run=excluded.last_seen_run,
          last_changed_run=CASE WHEN notebooks.content_hash = excluded.content_hash THEN notebooks.last_changed_run ELSE excluded.last_changed_run END,
          content_hash=excluded.content_hash, page_count=excluded.page_count, size=excluded.size, cover_sha256=excluded.cover_sha256`);
      const delPages = this.db.prepare('DELETE FROM pages WHERE notebook_uuid=?');
      const insPage = this.db.prepare(`INSERT INTO pages(notebook_uuid, page_uuid, idx, background_id, landscape, created, bookmarked, memo,
          layer_count, preview_sha256, device_ocr, content_hash, parse_error) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);

      for (const [uuid, list] of nbFiles) {
        const dir = `f/notebook_${uuid}/`;
        const get = (name: string): FileRec | undefined => byPath.get(dir + name);
        const contentHash = sha256(Buffer.from(list.map((f) => `${f.path}=${f.sha}`).sort().join('\n')));
        const book = books.get(uuid);
        let pageIds: string[] = [];
        try {
          const idx = get('index');
          if (idx) pageIds = parseIndex(idx.data).pages;
        } catch {
          /* leave empty; pages fall back to none */
        }
        const pages = pageIds.map((pid, i) => buildPage(pid, i, get));
        const prev = getNb.get(uuid) as { content_hash: string } | undefined;
        if (!prev) nNew++;
        else if (prev.content_hash !== contentHash) nUpdated++;
        const landscape = book ? !!book.isLandscape : pages[0]?.landscape ?? false;
        upNb.run(
          uuid,
          book?.bookTitle || 'Untitled',
          book?.bookPath ?? '/',
          landscape ? 1 : 0,
          book?.createTime ?? null,
          book?.modifiedTime ?? null,
          book?.isDeleted ? 1 : 0,
          runId,
          runId,
          runId,
          contentHash,
          pageIds.length,
          list.reduce((a, f) => a + f.size, 0),
          pages[0]?.previewSha256 ?? null,
        );
        delPages.run(uuid);
        for (const p of pages) {
          insPage.run(
            uuid, p.uuid, p.idx, p.backgroundId, p.landscape ? 1 : 0, p.created, p.bookmarked ? 1 : 0, p.memo,
            p.layerCount, p.previewSha256, p.deviceOcr, p.contentHash, p.parseError,
          );
        }
      }

      // Full sync only: notebooks that vanished from the device are kept, and marked removed (once).
      if (!partial) {
        const seen = [...nbFiles.keys()];
        const placeholders = seen.map(() => '?').join(',') || "''";
        const r = this.db
          .prepare(`UPDATE notebooks SET removed_run=? WHERE removed_run IS NULL AND uuid NOT IN (${placeholders})`)
          .run(runId, ...seen);
        nRemoved = Number(r.changes);
      }

      this.db
        .prepare(
          "UPDATE sync_runs SET status='ok', finished_at=?, backup_bytes=?, files_total=?, files_new=?, notebooks_new=?, notebooks_updated=?, notebooks_removed=? WHERE id=?",
        )
        .run(Date.now(), backupBytes, files.length, filesNew, nNew, nUpdated, nRemoved, runId);
    });
    return { run: this.run(runId)! };
  }

  /**
   * Import standalone nNote notebook files (`<title>.note` = tar of `notebook_<uuid>/…`), e.g. from an SD card or
   * received over Bluetooth. `folderPath` is the nNote folder ("/" or "/Work/"), taken from where the file was found.
   */
  importNotes(runId: number, notes: { folderPath: string; data: Buffer; label?: string }[]): IngestResult {
    const entries: TarEntry[] = [];
    const books = new Map<string, BookRow>();
    const folders = new Map<string, FolderMeta>();
    let bytes = 0;
    const getTrash = this.db.prepare('SELECT in_trash FROM notebooks WHERE uuid=?');
    for (const n of notes) {
      bytes += n.data.length;
      const tar = readTar(n.data);
      const idx = tar.find((e) => /^notebook_[0-9a-f-]{36}\/index$/.test(e.path));
      if (!idx) throw new Error('Not an nNote notebook file (no notebook index inside).');
      const uuid = idx.path.slice('notebook_'.length, 'notebook_'.length + 36);
      const meta = parseIndexMeta(idx.data);
      for (const e of tar) {
        if (!e.path.startsWith(`notebook_${uuid}/`)) continue;
        entries.push({ ...e, path: `${APP_PREFIX}f/${e.path}` });
      }
      const prevTrash = (getTrash.get(uuid) as { in_trash: number } | undefined)?.in_trash ?? 0;
      books.set(uuid, {
        bookUuid: uuid,
        folderId: 0,
        bookPath: n.folderPath,
        bookTitle: meta.title,
        isLandscape: meta.landscape ? 1 : 0,
        createTime: meta.created,
        modifiedTime: meta.modified,
        isDeleted: prevTrash,
      });
      if (n.folderPath !== '/') {
        const name = n.folderPath.split('/').filter(Boolean).pop() ?? n.folderPath;
        folders.set(n.folderPath, { path: n.folderPath, name, created: null, modified: null });
      }
    }
    return this.ingest(runId, entries, bytes, { books, folders: [{ path: '/', name: 'Notebooks', created: null, modified: null }, ...folders.values()] });
  }

  // ---------------------------------------------------------------- queries

  run(id: number): SyncRun | null {
    const r = this.db.prepare('SELECT * FROM sync_runs WHERE id=?').get(id);
    return r ? toRun(r) : null;
  }

  runs(limit = 50): SyncRun[] {
    return this.db.prepare('SELECT * FROM sync_runs ORDER BY id DESC LIMIT ?').all(limit).map(toRun);
  }

  snapshot(): LibrarySnapshot {
    const folders = this.db.prepare('SELECT path, name FROM folders ORDER BY path').all() as unknown as FolderSummary[];
    const notebooks = this.db
      .prepare('SELECT * FROM notebooks ORDER BY folder_path, COALESCE(modified, created) DESC')
      .all()
      .map(toNotebook);
    const last = this.db.prepare("SELECT * FROM sync_runs WHERE status <> 'running' ORDER BY id DESC LIMIT 1").get();
    return { folders, notebooks, lastRun: last ? toRun(last) : null };
  }

  pages(notebookUuid: string): PageSummary[] {
    return this.db.prepare('SELECT * FROM pages WHERE notebook_uuid=? ORDER BY idx').all(notebookUuid).map(toPage);
  }

  /** Files of a notebook as of its latest snapshot: name -> blob sha. (Used by the viewer in Phase 3.) */
  notebookFiles(notebookUuid: string): Map<string, string> {
    const nb = this.db.prepare('SELECT last_seen_run FROM notebooks WHERE uuid=?').get(notebookUuid) as { last_seen_run: number } | undefined;
    const out = new Map<string, string>();
    if (!nb) return out;
    const prefix = `f/notebook_${notebookUuid}/`;
    const rows = this.db
      .prepare("SELECT path, sha256 FROM snapshot_files WHERE run_id=? AND path LIKE ? ESCAPE '\\'")
      .all(nb.last_seen_run, prefix.replace(/[%_\\]/g, '\\$&') + '%') as { path: string; sha256: string }[];
    for (const r of rows) out.set(r.path.slice(prefix.length), r.sha256);
    return out;
  }

  /** Extra page facts the viewer needs (content hash, notebook page count). */
  pageDetail(notebookUuid: string, pageUuid: string): { page: PageSummary; contentHash: string; pageCount: number; pageIds: string[] } | null {
    const r = this.db.prepare('SELECT * FROM pages WHERE notebook_uuid=? AND page_uuid=?').get(notebookUuid, pageUuid);
    if (!r) return null;
    const ids = (this.db.prepare('SELECT page_uuid FROM pages WHERE notebook_uuid=? ORDER BY idx').all(notebookUuid) as { page_uuid: string }[]).map((x) => x.page_uuid);
    return { page: toPage(r), contentHash: String(r.content_hash), pageCount: ids.length, pageIds: ids };
  }

  /** Is this blob referenced by the library? (Guards the msync: protocol.) */
  hasBlob(sha: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM blobs WHERE sha256=?').get(sha);
  }
}

// ---------------------------------------------------------------- helpers

interface BuiltPage extends PageSummary {
  contentHash: string;
}

function buildPage(pid: string, idx: number, get: (n: string) => FileRec | undefined): BuiltPage {
  const pageF = get(`page_${pid}.page`);
  const infoF = get(`PageInfo_${pid}.PageInfo`);
  let parseError: string | null = null;
  let meta: ReturnType<typeof parsePage> | null = null;
  let layers: string[] = [];
  try {
    if (pageF) meta = parsePage(pageF.data);
  } catch (e) {
    parseError = `page: ${(e as Error).message}`;
  }
  try {
    if (infoF) layers = parsePageInfo(infoF.data).layers;
  } catch (e) {
    parseError = `${parseError ? parseError + '; ' : ''}pageinfo: ${(e as Error).message}`;
  }
  const layerShas = layers.map((l) => get(`layer_${l}.layer`)?.sha ?? 'missing');
  const contentHash = sha256(Buffer.from([pageF?.sha, infoF?.sha, ...layerShas].join('|')));
  const ocrF = get(`OcrResult_${pid}.json`);
  return {
    uuid: pid,
    idx,
    backgroundId: meta?.backgroundId ?? null,
    landscape: meta?.landscape ?? false,
    created: meta?.createTime ?? null,
    bookmarked: !!meta?.marks.some((m) => m.text === '*'),
    memo: meta?.marks.find((m) => m.text !== '*')?.text ?? (meta?.memo || null),
    layerCount: layers.length,
    previewSha256: get(`fastShow_${pid}.png`)?.sha ?? null,
    deviceOcr: ocrF ? parseOcrResult(ocrF.data) : null,
    parseError,
    contentHash,
  };
}

/** Read nNote's Room DB (BookList/FolderList) from the backup files via a temp copy. */
export interface FolderMeta {
  path: string;
  name: string;
  created: number | null;
  modified: number | null;
}

function readNoteDb(files: FileRec[]): { books: Map<string, BookRow>; folders: FolderMeta[] } {
  const dir = mkdtempSync(path.join(tmpdir(), 'msync-nnote-db-'));
  try {
    for (const f of files) {
      if (f.path.startsWith('db/NoteFolderPathList')) writeFileSync(path.join(dir, path.basename(f.path)), f.data);
    }
    const db = new DatabaseSync(path.join(dir, 'NoteFolderPathList'), { readOnly: true });
    try {
      const books = new Map<string, BookRow>();
      for (const r of db.prepare('SELECT * FROM BookList').all() as unknown as BookRow[]) books.set(r.bookUuid, r);
      const folders = (db.prepare('SELECT fullPath, folderName, createTime, modifiedTime FROM FolderList').all() as {
        fullPath: string;
        folderName: string;
        createTime: number | null;
        modifiedTime: number | null;
      }[])
        .filter((f) => f.fullPath.startsWith('/')) // user folders live under "/"; RECYCLE/ and CALENDAR/ are system
        .map((f) => ({
          path: f.folderName ? `${f.fullPath}${f.folderName}/` : f.fullPath,
          name: f.folderName || 'Notebooks',
          created: f.createTime,
          modified: f.modifiedTime,
        }));
      return { books, folders };
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type Row = Record<string, SQLInputValue>;
const num = (v: SQLInputValue | undefined): number | null => (v == null ? null : Number(v));
const str = (v: SQLInputValue | undefined): string | null => (v == null ? null : String(v));

function toRun(r: Row): SyncRun {
  return {
    id: Number(r.id),
    startedAt: Number(r.started_at),
    finishedAt: num(r.finished_at),
    status: String(r.status) as SyncRun['status'],
    deviceModel: str(r.device_model),
    source: (str(r.source) ?? 'usb') as SyncSource,
    backupBytes: num(r.backup_bytes),
    filesTotal: num(r.files_total),
    filesNew: num(r.files_new),
    notebooksNew: num(r.notebooks_new),
    notebooksUpdated: num(r.notebooks_updated),
    notebooksRemoved: num(r.notebooks_removed),
    error: str(r.error),
  };
}

function toNotebook(r: Row): NotebookSummary {
  return {
    uuid: String(r.uuid),
    title: String(r.title),
    folderPath: String(r.folder_path),
    landscape: !!r.landscape,
    created: num(r.created),
    modified: num(r.modified),
    pageCount: Number(r.page_count),
    size: Number(r.size),
    inTrash: !!r.in_trash,
    removed: r.removed_run != null,
    coverSha256: str(r.cover_sha256),
    lastChangedRun: Number(r.last_changed_run),
    firstSeenRun: Number(r.first_seen_run),
  };
}

function toPage(r: Row): PageSummary {
  return {
    uuid: String(r.page_uuid),
    idx: Number(r.idx),
    backgroundId: num(r.background_id),
    landscape: !!r.landscape,
    created: num(r.created),
    bookmarked: !!r.bookmarked,
    memo: str(r.memo),
    layerCount: Number(r.layer_count),
    previewSha256: str(r.preview_sha256),
    deviceOcr: str(r.device_ocr),
    parseError: str(r.parse_error),
  };
}
