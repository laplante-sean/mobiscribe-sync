// nNote (ntx.note2 v9.0.4) on-disk format parsers. TypeScript port of tools/lib/nnote.mjs.
// Spec: docs/nnote-format.md. Big-endian Java DataOutputStream encoding.
// Pure functions over Buffers, so the main process, workers and tests can all use them.

export class Reader {
  constructor(
    readonly b: Buffer,
    public o = 0,
  ) {}
  get left(): number {
    return this.b.length - this.o;
  }
  i32(): number {
    const v = this.b.readInt32BE(this.o);
    this.o += 4;
    return v;
  }
  u32(): number {
    const v = this.b.readUInt32BE(this.o);
    this.o += 4;
    return v;
  }
  f32(): number {
    const v = this.b.readFloatBE(this.o);
    this.o += 4;
    return v;
  }
  u8(): number {
    return this.b[this.o++]!;
  }
  utf(): string {
    const n = this.b.readUInt16BE(this.o);
    const s = this.b.toString('utf8', this.o + 2, this.o + 2 + n);
    this.o += 2 + n;
    return s;
  }
  i64(): number {
    const v = this.b.readBigInt64BE(this.o);
    this.o += 8;
    return Number(v);
  }
  peekI32(k = 0): number {
    return this.b.readInt32BE(this.o + 4 * k);
  }
}

export class UnsupportedFormat extends Error {}

export const PEN = { FOUNTAIN: 0, BALLPOINT: 1, BRUSH: 8, PENCIL: 20, MECH_PENCIL: 21, HIGHLIGHTER: 22 } as const;
export const SHAPE = { LINE: 5, RECT: 10, OVAL: 11, TRIANGLE: 12, TABLE: 15 } as const;

export interface Rect {
  l: number;
  r: number;
  t: number;
  b: number;
}
export type Pt = [number, number];

export interface PageMark {
  kind: number;
  text: string; // "*" for a bookmark, else notemark memo
  time: number;
}
export interface PageLink {
  kind: number;
  sub: number;
  rect: Rect;
  id: string;
  targetPage: string;
  label: string;
  size: number;
  color: number;
  flags: number;
}
export interface PageMeta {
  version: number;
  uuid: string;
  marks: PageMark[];
  backgroundId: number;
  aspect: number;
  landscape: boolean;
  tag: string;
  memo: string;
  createTime: number | null;
  links: PageLink[];
}

export interface Stroke {
  color: number; // ARGB, or palette index when alpha is 0; 0 = eraser
  thickness: number;
  penType: number;
  points: [number, number, number, number, number][]; // x, y, pressure, tiltA, tiltB (normalized by page height)
}

export type LayerObject =
  | { type: 'text'; rect: Rect; text: string; size: number; color: number; bold: boolean; italic: boolean; flags: number[] }
  | { type: 'line'; a: number; color: number; thickness: number; x1: number; y1: number; x2: number; y2: number; flags: number[] }
  | { type: 'rect'; a: number; color: number; thickness: number; rect: Rect; points: Pt[] }
  | { type: 'oval'; a: number; color: number; thickness: number; points: Pt[]; rect: Rect }
  | { type: 'triangle'; a: number; color: number; thickness: number; points: Pt[] }
  | { type: 'table'; a: number; color: number; thickness: number; rect: Rect; rows: number[]; cols: number[] };

export interface Layer {
  version: number;
  uuid: string;
  name: string;
  visible: boolean;
  objects: LayerObject[];
  strokes: Stroke[];
}

/** notebook_<uuid>/index -> ordered page uuids. */
export function parseIndex(buf: Buffer): { version: number; pages: string[] } {
  const r = new Reader(buf);
  const version = r.i32();
  const count = r.i32();
  if (count < 0 || count > 100000) throw new UnsupportedFormat(`index: implausible page count ${count}`);
  const pages: string[] = [];
  for (let i = 0; i < count; i++) pages.push(r.utf());
  return { version, pages };
}

export interface IndexMeta {
  pages: string[];
  currentPage: number;
  title: string;
  created: number | null; // ms
  modified: number | null; // ms
  uuid: string;
  landscape: boolean;
}

/**
 * The full index, including the metadata after the page list. That's how a standalone `.note` file (nNote's own
 * backup / SD-card / Bluetooth export) knows its title, dates and orientation without nNote's database:
 * int version · int n · UTF page × n · int currentPage · UTF title · long created · long modified · UTF uuid ·
 * int 1 · int 0 ×3 · byte landscape · 2 bytes ? · UTF currentPageUuid · …
 */
export function parseIndexMeta(buf: Buffer): IndexMeta {
  const { pages } = parseIndex(buf);
  const r = new Reader(buf, 8);
  for (let i = 0; i < pages.length; i++) r.utf();
  const currentPage = r.i32();
  const title = r.utf();
  const created = r.i64();
  const modified = r.i64();
  const uuid = r.utf();
  let landscape = false;
  if (r.left >= 17) {
    r.o += 16;
    landscape = r.u8() === 1;
  }
  return { pages, currentPage, title, created: created > 0 ? created : null, modified: modified > 0 ? modified : null, uuid, landscape };
}

/** PageInfo_<page>.PageInfo -> layer uuids (bottom→top) + active layer. */
export function parsePageInfo(buf: Buffer): { layers: string[]; activeLayer: string | null } {
  const r = new Reader(buf);
  const count = r.i32();
  const layers: string[] = [];
  for (let i = 0; i < count; i++) layers.push(r.utf());
  return { layers, activeLayer: r.left >= 2 ? r.utf() : null };
}

/** page_<page>.page */
export function parsePage(buf: Buffer): PageMeta {
  const r = new Reader(buf);
  const version = r.i32();
  const uuid = r.utf();
  r.i32(); // always 1
  const marks: PageMark[] = [];
  const nMarks = r.i32();
  for (let i = 0; i < nMarks; i++) {
    const kind = r.i32();
    const text = r.utf();
    const time = r.i64();
    r.i32();
    marks.push({ kind, text, time });
  }
  r.i32();
  r.i32();
  const backgroundId = r.i32();
  r.i32();
  r.u8();
  const aspect = r.f32();
  r.i32();
  const tag = r.utf();
  r.i32();
  const memo = r.utf();
  r.i32();
  const createTime = Number(r.utf()) || null;
  const links: PageLink[] = [];
  const nLinks = r.left >= 4 ? r.i32() : 0;
  for (let i = 0; i < nLinks; i++) {
    const kind = r.i32();
    const sub = r.i32();
    const rect = { l: r.f32(), r: r.f32(), t: r.f32(), b: r.f32() };
    links.push({ kind, sub, rect, id: r.utf(), targetPage: r.utf(), label: r.utf(), size: r.i32(), color: r.u32(), flags: r.i32() });
  }
  return { version, uuid, marks, backgroundId, aspect, landscape: aspect > 1, tag, memo, createTime, links };
}

/** layer_<uuid>.layer. Object lists are read generically; the stroke list is the one that ends exactly at EOF. */
export function parseLayer(buf: Buffer): Layer {
  const r = new Reader(buf);
  const version = r.i32();
  const uuid = r.utf();
  const name = r.utf();
  const visible = r.u8() !== 0;
  const objects: LayerObject[] = [];
  for (let list = 0; list < 16; list++) {
    const strokes = tryStrokesToEof(buf, r.o);
    if (strokes) return { version, uuid, name, visible, objects, strokes };
    const n = r.i32();
    if (n < 0 || n > 100000) throw new UnsupportedFormat(`layer ${uuid}: bad list count ${n} at ${r.o - 4}`);
    for (let i = 0; i < n; i++) objects.push(readObject(r, uuid));
  }
  throw new UnsupportedFormat(`layer ${uuid}: stroke list not found`);
}

function tryStrokesToEof(buf: Buffer, o: number): Stroke[] | null {
  const r = new Reader(buf, o);
  if (r.left < 4) return null;
  const n = r.i32();
  if (n < 0) return null;
  const strokes: Stroke[] = [];
  for (let i = 0; i < n; i++) {
    if (r.left < 24) return null;
    const kind = r.i32();
    const color = r.u32();
    const thickness = r.i32();
    const penType = r.i32();
    const npts = r.i32();
    const stride = r.i32();
    if (kind !== 4 || stride !== 20 || npts < 0 || npts * 20 > r.left) return null;
    const points: Stroke['points'] = new Array(npts);
    for (let j = 0; j < npts; j++) points[j] = [r.f32(), r.f32(), r.f32(), r.f32(), r.f32()];
    strokes.push({ color, thickness, penType, points });
  }
  return r.left === 0 ? strokes : null;
}

function readObject(r: Reader, layer: string): LayerObject {
  const at = r.o;
  if (r.peekI32(0) === 2 && r.peekI32(1) === 4) {
    r.i32();
    r.i32();
    const rect = { l: r.f32(), r: r.f32(), t: r.f32(), b: r.f32() };
    const text = r.utf();
    const size = r.i32();
    const color = r.u32();
    const flags = [r.u8(), r.u8(), r.u8(), r.u8()];
    return { type: 'text', rect, text, size, color, bold: !!flags[0], italic: !!flags[1], flags };
  }
  const a = r.i32();
  const color = r.u32();
  const thickness = r.i32();
  const id = r.i32();
  const pts = (n: number): Pt[] => Array.from({ length: n }, (): Pt => [r.f32(), r.f32()]);
  switch (id) {
    case SHAPE.LINE: {
      const [x1, y1, x2, y2] = [r.f32(), r.f32(), r.f32(), r.f32()];
      return { type: 'line', a, color, thickness, x1, y1, x2, y2, flags: [r.u8(), r.u8()] };
    }
    case SHAPE.RECT: {
      const rect = { l: r.f32(), r: r.f32(), t: r.f32(), b: r.f32() };
      return { type: 'rect', a, color, thickness, rect, points: pts(r.i32()) };
    }
    case SHAPE.OVAL: {
      const p = pts(4);
      const xs = p.map((q) => q[0]);
      const ys = p.map((q) => q[1]);
      return { type: 'oval', a, color, thickness, points: p, rect: { l: Math.min(...xs), r: Math.max(...xs), t: Math.min(...ys), b: Math.max(...ys) } };
    }
    case SHAPE.TRIANGLE:
      return { type: 'triangle', a, color, thickness, points: pts(3) };
    case SHAPE.TABLE: {
      const rect = { l: r.f32(), r: r.f32(), t: r.f32(), b: r.f32() };
      const nr = r.i32();
      const nc = r.i32();
      const rows = Array.from({ length: nr }, () => r.f32());
      const cols = Array.from({ length: nc }, () => r.f32());
      return { type: 'table', a, color, thickness, rect, rows, cols };
    }
    default:
      throw new UnsupportedFormat(`layer ${layer}: unknown object (a=${a} id=${id}) at ${at}`);
  }
}

/** OcrResult_<page>.json -> plain text (nNote's on-device MyScript conversion). */
export function parseOcrResult(buf: Buffer): string | null {
  try {
    const j = JSON.parse(buf.toString('utf8')) as Record<string, [string, string] | undefined>;
    for (const v of Object.values(j)) if (Array.isArray(v) && typeof v[0] === 'string') return v[0];
  } catch {
    /* ignore */
  }
  return null;
}
