// Importing nNote notebook files that didn't come over USB: an SD card (nNote's "Backup" to the card), files
// received over Bluetooth (from the MobiScribe Sync companion app), or any folder of `.note` files.
//
//   <title>.note   = tar of notebook_<uuid>/… (nNote's own portable notebook format)
//   *.msync        = tar of nNote/<folder>/<title>.note (bundle made by the companion app; keeps folders)
//
// Pure helpers (file discovery, folder naming, bundle unpacking) are separate from I/O so they can be unit-tested.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { readTar } from './nnote/ab';

export interface NoteSource {
  folderPath: string; // nNote folder: "/" or "/Work/"
  data: Buffer;
  label: string; // file name, for messages
}

const SKIP_DIRS = new Set(['system volume information', '$recycle.bin', 'node_modules', 'android', 'lost.dir']);
const MAX_DEPTH = 8;
const MAX_FILES = 5000;

export const isNoteFile = (p: string): boolean => /\.note$/i.test(p);
export const isBundle = (p: string): boolean => /\.msync$/i.test(p);

/**
 * nNote folder for a notebook file: the directories between the closest enclosing "nNote" directory and the file
 * (nNote mirrors its folders there). Without an "nNote" directory, relative to the chosen root.
 */
export function folderPathFor(filePath: string, root: string): string {
  const parts = path.relative(root, path.dirname(filePath)).split(/[\\/]+/).filter((p) => p && p !== '.');
  const abs = path.resolve(path.dirname(filePath)).split(/[\\/]+/).filter(Boolean);
  const i = abs.map((s) => s.toLowerCase()).lastIndexOf('nnote');
  const rel = i >= 0 ? abs.slice(i + 1) : parts.filter((p) => p !== '..');
  return rel.length ? `/${rel.join('/')}/` : '/';
}

/** Recursively find .note / .msync files under the given files/folders. */
export function findNoteFiles(paths: string[]): { file: string; root: string }[] {
  const out: { file: string; root: string }[] = [];
  const walk = (dir: string, root: string, depth: number): void => {
    if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (n.startsWith('.') || SKIP_DIRS.has(n.toLowerCase())) continue;
      const p = path.join(dir, n);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p, root, depth + 1);
      else if (isNoteFile(n) || isBundle(n)) out.push({ file: p, root });
    }
  };
  for (const p of paths) {
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(p, p, 0);
    else if (isNoteFile(p) || isBundle(p)) out.push({ file: p, root: path.dirname(p) });
  }
  return out;
}

/** Unpack a companion-app bundle: tar of nNote/<folder>/<title>.note. */
export function notesFromBundle(buf: Buffer, label: string): NoteSource[] {
  const out: NoteSource[] = [];
  for (const e of readTar(buf)) {
    if (e.type !== '0' || !isNoteFile(e.path)) continue;
    const segs = e.path.split('/').filter(Boolean);
    const i = segs.map((s) => s.toLowerCase()).lastIndexOf('nnote');
    const rel = segs.slice(i >= 0 ? i + 1 : 0, -1);
    out.push({ folderPath: rel.length ? `/${rel.join('/')}/` : '/', data: e.data, label: `${label}:${segs[segs.length - 1]}` });
  }
  return out;
}

/** Load everything importable under `paths`. */
export function loadNoteSources(paths: string[]): NoteSource[] {
  const out: NoteSource[] = [];
  for (const { file, root } of findNoteFiles(paths)) {
    const data = readFileSync(file);
    if (isBundle(file)) out.push(...notesFromBundle(data, path.basename(file)));
    else out.push({ folderPath: folderPathFor(file, root), data, label: path.basename(file) });
  }
  return out;
}
