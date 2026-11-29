// Synthetic nNote data for tests. NEVER use real user notebooks in tests.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deflateSync } from 'node:zlib';

/** Java DataOutputStream-style big-endian writer. */
export class W {
  private parts: Buffer[] = [];
  i32(v: number): this {
    const b = Buffer.alloc(4);
    b.writeInt32BE(v);
    this.parts.push(b);
    return this;
  }
  u32(v: number): this {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(v >>> 0);
    this.parts.push(b);
    return this;
  }
  f32(v: number): this {
    const b = Buffer.alloc(4);
    b.writeFloatBE(v);
    this.parts.push(b);
    return this;
  }
  u8(v: number): this {
    this.parts.push(Buffer.from([v]));
    return this;
  }
  i64(v: number): this {
    const b = Buffer.alloc(8);
    b.writeBigInt64BE(BigInt(v));
    this.parts.push(b);
    return this;
  }
  utf(s: string): this {
    const d = Buffer.from(s, 'utf8');
    const l = Buffer.alloc(2);
    l.writeUInt16BE(d.length);
    this.parts.push(l, d);
    return this;
  }
  buf(): Buffer {
    return Buffer.concat(this.parts);
  }
}

export const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function indexFile(pages: string[]): Buffer {
  const w = new W().i32(8).i32(pages.length);
  for (const p of pages) w.utf(p);
  return w.buf();
}

export function pageFile(id: string, opts: { bg?: number; landscape?: boolean; marks?: string[]; links?: string[] } = {}): Buffer {
  const w = new W().i32(0x12).utf(id).i32(1).i32(opts.marks?.length ?? 0);
  for (const m of opts.marks ?? []) w.i32(1).utf(m).i64(1795000000000).i32(0);
  w.i32(0).i32(0).i32(opts.bg ?? 0).i32(0).u8(0).f32(opts.landscape ? 4 / 3 : 0.75);
  w.i32(0).utf('na').i32(0).utf('').i32(0).utf('1795000000000');
  w.i32(opts.links?.length ?? 0);
  for (const t of opts.links ?? []) {
    w.i32(1).i32(0x17).f32(0.1).f32(0.2).f32(0.8).f32(0.85).utf(uuid(999)).utf(t).utf('').i32(16).u32(0xff000000).i32(0);
  }
  return w.buf();
}

export function pageInfoFile(layers: string[]): Buffer {
  const w = new W().i32(layers.length);
  for (const l of layers) w.utf(l);
  return w.utf(layers[0] ?? '').buf();
}

export interface FxStroke {
  color?: number;
  thickness?: number;
  pen?: number;
  points: [number, number, number?][];
}

/** A layer with optional text box + line + table (in the observed list order) and strokes. */
export function layerFile(id: string, strokes: FxStroke[], objects: { text?: string; line?: boolean; table?: boolean } = {}): Buffer {
  const w = new W().i32(1).utf(id).utf('Layer1').u8(1);
  w.i32(0); // pre list 0
  if (objects.text) {
    w.i32(1).i32(2).i32(4).f32(0.1).f32(0.3).f32(0.1).f32(0.15).utf(objects.text).i32(10).u32(0xff000000).u8(1).u8(0).u8(0).u8(0);
  } else w.i32(0);
  w.i32(0); // pre list 2
  if (objects.line) w.i32(1).i32(2).u32(0xff000000).i32(2).i32(5).f32(0.1).f32(0.5).f32(0.6).f32(0.5).u8(0).u8(0);
  else w.i32(0);
  w.i32(0).i32(0).i32(0); // rect, oval, triangle
  if (objects.table) w.i32(1).i32(1).u32(0xff000000).i32(2).i32(15).f32(0.1).f32(0.6).f32(0.6).f32(0.8).i32(1).i32(2).f32(0.5).f32(0.33).f32(0.66);
  else w.i32(0);
  w.i32(strokes.length);
  for (const s of strokes) {
    w.i32(4).u32(s.color ?? 0xff000000).i32(s.thickness ?? 4).i32(s.pen ?? 1).i32(s.points.length).i32(20);
    for (const [x, y, p] of s.points) w.f32(x).f32(y).f32(p ?? 0.5).f32(0.4).f32(1.5);
  }
  return w.buf();
}

/** Build nNote's Room DB file bytes. */
export function noteDb(books: { uuid: string; title: string; path?: string; deleted?: boolean; landscape?: boolean }[], folders: string[] = []): Buffer {
  const dir = mkdtempSync(path.join(tmpdir(), 'msync-fx-'));
  try {
    const f = path.join(dir, 'db');
    const db = new DatabaseSync(f);
    db.exec(`CREATE TABLE BookList (bookUuid TEXT NOT NULL PRIMARY KEY, folderId INTEGER NOT NULL, bookPath TEXT NOT NULL, bookTitle TEXT NOT NULL,
             isLandscape INTEGER NOT NULL, createTime INTEGER, modifiedTime INTEGER, isDeleted INTEGER NOT NULL);
             CREATE TABLE FolderList (id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, fullPath TEXT NOT NULL, folderName TEXT NOT NULL, createTime INTEGER, modifiedTime INTEGER);`);
    const insF = db.prepare('INSERT INTO FolderList(fullPath, folderName, createTime, modifiedTime) VALUES (?, ?, 1, 1)');
    insF.run('/', '');
    insF.run('RECYCLE/', '');
    for (const name of folders) insF.run('/', name);
    const insB = db.prepare('INSERT INTO BookList VALUES (?, 1, ?, ?, ?, 1795000000000, 1795000001000, ?)');
    for (const b of books) insB.run(b.uuid, b.path ?? '/', b.title, b.landscape ? 1 : 0, b.deleted ? 1 : 0);
    db.close();
    return readFileSync(f);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface FxNotebook {
  uuid: string;
  pages: { id: string; layer: string; strokes: FxStroke[]; marks?: string[]; preview?: Buffer; ocr?: string }[];
}

/** Map of tar paths -> bytes for a whole fake nNote backup. */
export function appFiles(notebooks: FxNotebook[], db: Buffer): Map<string, Buffer> {
  const m = new Map<string, Buffer>();
  const A = 'apps/ntx.note2/';
  m.set(A + '_manifest', Buffer.from('manifest'));
  m.set(A + 'db/NoteFolderPathList', db);
  m.set(A + 'f/StarTag.json', Buffer.from('{"StarTagDataMap":{}}'));
  for (const nb of notebooks) {
    const d = `${A}f/notebook_${nb.uuid}/`;
    m.set(d + 'index', indexFile(nb.pages.map((p) => p.id)));
    for (const p of nb.pages) {
      m.set(d + `page_${p.id}.page`, pageFile(p.id, { marks: p.marks }));
      m.set(d + `PageInfo_${p.id}.PageInfo`, pageInfoFile([p.layer]));
      m.set(d + `layer_${p.layer}.layer`, layerFile(p.layer, p.strokes));
      m.set(d + `fastShow_${p.id}.png`, p.preview ?? PNG_1PX);
      if (p.ocr) m.set(d + `OcrResult_${p.id}.json`, Buffer.from(JSON.stringify({ en_US: [p.ocr, '1795000000000'] })));
    }
  }
  return m;
}

export const PNG_1PX = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c90000000049454e44ae426082',
  'hex',
);

// ---------------------------------------------------------------- tar / .ab

function tarHeader(name: string, size: number, type: string, mtime = 1795000000): Buffer {
  const h = Buffer.alloc(512);
  h.write(name.slice(0, 100), 0, 'utf8');
  h.write('0000600\0', 100);
  h.write('0001750\0', 108);
  h.write('0001750\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write(mtime.toString(8).padStart(11, '0') + '\0', 136);
  h.write('        ', 148);
  h.write(type, 156);
  h.write('ustar\0' + '00', 257);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}

const pad = (n: number): Buffer => Buffer.alloc((512 - (n % 512)) % 512);

/** Build a tar. Names over 100 chars use a pax header (like Android's backup). */
export function makeTar(files: Map<string, Buffer>, { gnuLongNames = false } = {}): Buffer {
  const out: Buffer[] = [];
  for (const [name, data] of files) {
    if (Buffer.byteLength(name) > 100) {
      if (gnuLongNames) {
        const ln = Buffer.from(name + '\0');
        out.push(tarHeader('././@LongLink', ln.length, 'L'), ln, pad(ln.length));
      } else {
        const rec = (s: string): string => {
          let len = s.length + 3;
          for (;;) {
            const l = `${len} ${s}\n`;
            if (Buffer.byteLength(l) === len) return l;
            len = Buffer.byteLength(l);
          }
        };
        const body = Buffer.from(rec(`path=${name}`));
        out.push(tarHeader('PaxHeader', body.length, 'x'), body, pad(body.length));
      }
    }
    out.push(tarHeader(name, data.length, '0'), data, pad(data.length));
  }
  out.push(Buffer.alloc(1024));
  return Buffer.concat(out);
}

export function makeAb(tar: Buffer, { compressed = true, encryption = 'none' } = {}): Buffer {
  return Buffer.concat([Buffer.from(`ANDROID BACKUP\n5\n${compressed ? 1 : 0}\n${encryption}\n`), compressed ? deflateSync(tar) : tar]);
}

/** Full nNote index incl. the metadata tail (title, dates, uuid, landscape), as found in `.note` files. */
export function indexFileWithMeta(pages: string[], meta: { title: string; uuid: string; created?: number; modified?: number; landscape?: boolean }): Buffer {
  const w = new W().i32(8).i32(pages.length);
  for (const p of pages) w.utf(p);
  w.i32(pages.length - 1).utf(meta.title).i64(meta.created ?? 1795000000000).i64(meta.modified ?? 1795000001000).utf(meta.uuid);
  w.i32(1).i32(0).i32(0).i32(0).u8(meta.landscape ? 1 : 0).u8(0).u8(0).utf(pages[0] ?? '');
  return w.buf();
}

/** A standalone nNote `.note` file (tar of notebook_<uuid>/…) for a fixture notebook. */
export function noteFile(nb: FxNotebook, title: string, opts: { landscape?: boolean } = {}): Buffer {
  const files = appFiles([nb], Buffer.alloc(0));
  const m = new Map<string, Buffer>();
  for (const [p, d] of files) {
    const rel = p.replace('apps/ntx.note2/f/', '');
    if (rel.startsWith('notebook_')) m.set(rel, d);
  }
  m.set(`notebook_${nb.uuid}/index`, indexFileWithMeta(nb.pages.map((p) => p.id), { title, uuid: nb.uuid, landscape: opts.landscape }));
  return makeTar(m);
}
