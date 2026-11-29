// Library index (node:sqlite, built into Electron's Node: no native module to rebuild).
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

-- One row per sync attempt.
CREATE TABLE IF NOT EXISTS sync_runs (
  id INTEGER PRIMARY KEY,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,              -- running | ok | error | cancelled
  device_serial TEXT,
  device_model TEXT,
  backup_bytes INTEGER,
  files_total INTEGER,
  files_new INTEGER,                 -- blobs not seen before
  notebooks_new INTEGER,
  notebooks_updated INTEGER,
  notebooks_removed INTEGER,
  error TEXT
);

-- Immutable content store index (files live in blobs/).
CREATE TABLE IF NOT EXISTS blobs (sha256 TEXT PRIMARY KEY, size INTEGER NOT NULL, first_run INTEGER NOT NULL);

-- Full manifest of every successful sync: path (relative to apps/ntx.note2/) -> blob.
CREATE TABLE IF NOT EXISTS snapshot_files (
  run_id INTEGER NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  mtime INTEGER,
  PRIMARY KEY (run_id, path)
);

CREATE TABLE IF NOT EXISTS folders (
  path TEXT PRIMARY KEY,             -- e.g. "/", "/Work/"
  name TEXT NOT NULL,
  created INTEGER,
  modified INTEGER,
  last_seen_run INTEGER
);

CREATE TABLE IF NOT EXISTS notebooks (
  uuid TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  folder_path TEXT NOT NULL,
  landscape INTEGER NOT NULL DEFAULT 0,
  created INTEGER,
  modified INTEGER,
  in_trash INTEGER NOT NULL DEFAULT 0,   -- in nNote's recycle bin on the device
  removed_run INTEGER,                   -- run in which it disappeared from the device (kept here forever)
  first_seen_run INTEGER NOT NULL,
  last_seen_run INTEGER NOT NULL,        -- snapshot holding its latest files
  last_changed_run INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  page_count INTEGER NOT NULL,
  size INTEGER NOT NULL,
  cover_sha256 TEXT                      -- first page's fastShow preview
);

-- Current view of each notebook's pages (history lives in snapshot_files).
CREATE TABLE IF NOT EXISTS pages (
  notebook_uuid TEXT NOT NULL,
  page_uuid TEXT NOT NULL,
  idx INTEGER NOT NULL,
  background_id INTEGER,
  landscape INTEGER NOT NULL DEFAULT 0,
  created INTEGER,
  bookmarked INTEGER NOT NULL DEFAULT 0,
  memo TEXT,
  layer_count INTEGER NOT NULL DEFAULT 0,
  preview_sha256 TEXT,
  device_ocr TEXT,                       -- nNote's own MyScript text (may be junk on drawings)
  content_hash TEXT NOT NULL,            -- changes when the page's ink/settings change (drives re-render/re-OCR)
  parse_error TEXT,
  PRIMARY KEY (notebook_uuid, page_uuid)
);
CREATE INDEX IF NOT EXISTS pages_by_nb ON pages(notebook_uuid, idx);

-- This app's handwriting recognition, per page and model. content_hash = the page version it was made from.
CREATE TABLE IF NOT EXISTS page_ocr (
  notebook_uuid TEXT NOT NULL,
  page_uuid TEXT NOT NULL,
  model TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  status TEXT NOT NULL,                  -- ok | error
  text TEXT NOT NULL DEFAULT '',
  lines_json TEXT NOT NULL DEFAULT '[]',
  ms INTEGER,
  error TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (notebook_uuid, page_uuid, model)
);
`;

export function openLibraryDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  // Additive migrations (old libraries keep working).
  const cols = (db.prepare('PRAGMA table_info(sync_runs)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('source')) db.exec("ALTER TABLE sync_runs ADD COLUMN source TEXT NOT NULL DEFAULT 'usb'");
  // Files already imported from the Bluetooth inbox (name|size|mtime), so a watched folder isn't re-imported.
  db.exec('CREATE TABLE IF NOT EXISTS imports (key TEXT PRIMARY KEY, imported_at INTEGER NOT NULL)');
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
  if (!row) db.prepare("INSERT INTO meta(key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
  else if (Number(row.value) > SCHEMA_VERSION) throw new Error(`Library was created by a newer version (schema ${row.value})`);
  return db;
}

/** Run fn inside a transaction. */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
