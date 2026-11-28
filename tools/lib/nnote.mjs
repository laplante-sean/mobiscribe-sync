// nNote (ntx.note2 v9.0.4) on-disk format reader. Reverse-engineered from real data;
// see docs/nnote-format.md. All multi-byte values are big-endian (Java DataOutputStream).
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';

export class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  get left() { return this.b.length - this.o; }
  i32() { const v = this.b.readInt32BE(this.o); this.o += 4; return v; }
  u32() { const v = this.b.readUInt32BE(this.o); this.o += 4; return v; }
  f32() { const v = this.b.readFloatBE(this.o); this.o += 4; return v; }
  u8() { return this.b[this.o++]; }
  utf() { const n = this.b.readUInt16BE(this.o); const s = this.b.toString('utf8', this.o + 2, this.o + 2 + n); this.o += 2 + n; return s; }
  i64() { const v = this.b.readBigInt64BE(this.o); this.o += 8; return Number(v); }
}

export class UnsupportedFormat extends Error {}

/** notebook_<uuid>/index -> ordered page uuids. */
export function parseIndex(buf) {
  const r = new Reader(buf);
  const version = r.i32();
  const count = r.i32();
  if (count < 0 || count > 100000) throw new UnsupportedFormat(`index: implausible page count ${count}`);
  const pages = [];
  for (let i = 0; i < count; i++) pages.push(r.utf());
  return { version, pages };
}

/** PageInfo_<page>.PageInfo -> layer uuids (+ trailing active layer). */
export function parsePageInfo(buf) {
  const r = new Reader(buf);
  const count = r.i32();
  const layers = [];
  for (let i = 0; i < count; i++) layers.push(r.utf());
  const activeLayer = r.left >= 2 ? r.utf() : null;
  return { layers, activeLayer };
}

/** page_<page>.page -> template/background id and aspect ratio (partial decode). */
export function parsePage(buf) {
  const r = new Reader(buf);
  const version = r.i32();
  const uuid = r.utf();
  const f = [r.i32(), r.i32(), r.i32(), r.i32(), r.i32(), r.i32()];
  r.u8();
  const aspect = r.f32(); // width/height: 0.75 portrait, 1.333 landscape
  return { version, uuid, backgroundId: f[4], aspect, landscape: aspect > 1 };
}

const PRE_LISTS = 3;  // unknown object lists before shapes (always empty so far)
const MID_LISTS = 4;  // unknown object lists between shapes and strokes (always empty so far)

/**
 * layer_<uuid>.layer -> { uuid, name, visible, shapes, strokes }.
 * Stroke: { kind, color (ARGB uint32), thickness, penType, points: [[x,y,pressure,a,b], ...] }
 * Coordinates are normalized 0..1 of page width/height.
 */
export function parseLayer(buf) {
  const r = new Reader(buf);
  const version = r.i32();
  const uuid = r.utf();
  const name = r.utf();
  const visible = r.u8() !== 0;
  for (let i = 0; i < PRE_LISTS; i++) {
    const n = r.i32();
    if (n !== 0) throw new UnsupportedFormat(`layer ${uuid}: unknown pre-list #${i} has ${n} items at ${r.o - 4}`);
  }
  const shapes = [];
  const nShapes = r.i32();
  for (let i = 0; i < nShapes; i++) {
    // Provisional (1 sample: a straight line). 34 bytes.
    const type = r.i32(), color = r.u32(), thickness = r.i32(), style = r.i32();
    const x1 = r.f32(), y1 = r.f32(), x2 = r.f32(), y2 = r.f32();
    const flags = [r.u8(), r.u8()];
    shapes.push({ type, color, thickness, style, x1, y1, x2, y2, flags });
  }
  for (let i = 0; i < MID_LISTS; i++) {
    const n = r.i32();
    if (n !== 0) throw new UnsupportedFormat(`layer ${uuid}: unknown mid-list #${i} has ${n} items at ${r.o - 4}`);
  }
  const strokes = [];
  const nStrokes = r.i32();
  for (let i = 0; i < nStrokes; i++) {
    const kind = r.i32(), color = r.u32(), thickness = r.i32(), penType = r.i32(), npts = r.i32(), stride = r.i32();
    if (kind !== 4 || stride !== 20) throw new UnsupportedFormat(`layer ${uuid}: stroke ${i} kind=${kind} stride=${stride} at ${r.o - 24}`);
    const points = new Array(npts);
    for (let j = 0; j < npts; j++) points[j] = [r.f32(), r.f32(), r.f32(), r.f32(), r.f32()];
    strokes.push({ kind, color, thickness, penType, points });
  }
  if (r.left !== 0) throw new UnsupportedFormat(`layer ${uuid}: ${r.left} trailing bytes`);
  return { version, uuid, name, visible, shapes, strokes };
}

/** Load a whole notebook directory (…/f/notebook_<uuid>). */
export function loadNotebook(dir) {
  const rd = (n) => readFileSync(path.join(dir, n));
  const has = (n) => existsSync(path.join(dir, n));
  const { pages: pageIds } = parseIndex(rd('index'));
  const pages = pageIds.map((id) => {
    const page = has(`page_${id}.page`) ? parsePage(rd(`page_${id}.page`)) : null;
    const info = has(`PageInfo_${id}.PageInfo`) ? parsePageInfo(rd(`PageInfo_${id}.PageInfo`)) : { layers: [] };
    const layers = info.layers.map((lid) => {
      try { return parseLayer(rd(`layer_${lid}.layer`)); }
      catch (e) { return { uuid: lid, error: String(e.message || e) }; }
    });
    let ocr = null;
    if (has(`OcrResult_${id}.json`)) {
      try { ocr = JSON.parse(rd(`OcrResult_${id}.json`).toString('utf8')); } catch { /* ignore */ }
    }
    return { id, page, layers, ocr, preview: has(`fastShow_${id}.png`) ? `fastShow_${id}.png` : null };
  });
  return { id: path.basename(dir).replace(/^notebook_/, ''), pages };
}

/** List notebook dirs under an extracted backup's apps/ntx.note2/f. */
export function listNotebookDirs(fDir) {
  return readdirSync(fDir).filter((n) => n.startsWith('notebook_')).map((n) => path.join(fDir, n));
}

const argbToCss = (c) => {
  const a = (c >>> 24) & 255;
  if (a === 0) return { fill: '#808080', opacity: 0.5 }; // unknown palette-index colors (see docs)
  const hex = '#' + [16, 8, 0].map((s) => ((c >>> s) & 255).toString(16).padStart(2, '0')).join('');
  return { fill: hex, opacity: a / 255 };
};

/** Render a page to SVG. width/height in device pixels (WAVE: 1404x1872 portrait). */
export function pageToSvg(pg, { width = 1404, height = 1872, widthScale = 0.6 } = {}) {
  if (pg.page?.landscape) [width, height] = [Math.max(width, height), Math.min(width, height)];
  const parts = [];
  for (const layer of pg.layers) {
    if (layer.error || layer.visible === false) continue;
    for (const s of layer.strokes) {
      const { fill, opacity } = argbToCss(s.color);
      const pts = s.points;
      if (pts.length === 1) {
        const [x, y] = pts[0];
        parts.push(`<circle cx="${(x * width).toFixed(1)}" cy="${(y * height).toFixed(1)}" r="${(s.thickness * widthScale / 2).toFixed(2)}" fill="${fill}" fill-opacity="${opacity}"/>`);
        continue;
      }
      // Segments with pressure-scaled widths; group by rounded width to keep SVG small.
      let d = '', curW = null;
      const flush = () => { if (d) parts.push(`<path d="${d}" stroke="${fill}" stroke-opacity="${opacity}" stroke-width="${curW}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`); d = ''; };
      for (let i = 1; i < pts.length; i++) {
        const [x0, y0, p0] = pts[i - 1];
        const [x1, y1] = pts[i];
        const w = Math.max(0.6, s.thickness * widthScale * (0.5 + p0)).toFixed(1);
        if (w !== curW) { flush(); curW = w; d = `M${(x0 * width).toFixed(1)} ${(y0 * height).toFixed(1)}`; }
        d += `L${(x1 * width).toFixed(1)} ${(y1 * height).toFixed(1)}`;
      }
      flush();
    }
    for (const sh of layer.shapes) {
      const { fill, opacity } = argbToCss(sh.color);
      parts.push(`<line x1="${sh.x1 * width}" y1="${sh.y1 * height}" x2="${sh.x2 * width}" y2="${sh.y2 * height}" stroke="${fill}" stroke-opacity="${opacity}" stroke-width="${sh.thickness * widthScale * 1.5}" stroke-linecap="round"/>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fff"/>${parts.join('')}</svg>`;
}
