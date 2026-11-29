// nNote (ntx.note2 v9.0.4) on-disk format reader + SVG renderer. Reverse-engineered from real
// data; see docs/nnote-format.md. All multi-byte values are big-endian (Java DataOutputStream).
// Dependency-free reference implementation; the desktop app ports this to TypeScript.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';

export class Reader {
  constructor(buf, o = 0) { this.b = buf; this.o = o; }
  get left() { return this.b.length - this.o; }
  i32() { const v = this.b.readInt32BE(this.o); this.o += 4; return v; }
  u32() { const v = this.b.readUInt32BE(this.o); this.o += 4; return v; }
  f32() { const v = this.b.readFloatBE(this.o); this.o += 4; return v; }
  u8() { return this.b[this.o++]; }
  utf() { const n = this.b.readUInt16BE(this.o); const s = this.b.toString('utf8', this.o + 2, this.o + 2 + n); this.o += 2 + n; return s; }
  i64() { const v = this.b.readBigInt64BE(this.o); this.o += 8; return Number(v); }
  peekI32(k = 0) { return this.b.readInt32BE(this.o + 4 * k); }
}

export class UnsupportedFormat extends Error {}

// ---------------------------------------------------------------- constants

/** Stroke `penType` values (calibrated 2026-11-28). */
export const PEN = { FOUNTAIN: 0, BALLPOINT: 1, BRUSH: 8, PENCIL: 20, MECH_PENCIL: 21, HIGHLIGHTER: 22 };

/** Shape record ids (4th int of a shape record). */
export const SHAPE = { LINE: 5, RECT: 10, OVAL: 11, TRIANGLE: 12, TABLE: 15 };

/**
 * Colors whose alpha byte is 0 are palette indices, not ARGB. The device renders them as a
 * dither of 50% black + 33% primary A + 17% primary B; these are the averaged results.
 * 0x63 = pencil default, 0x95 = highlighter default (not yet seen in other colors).
 */
export const PALETTE = {
  0x65: '#55002b', 0x67: '#2b0055', 0x69: '#002b55',
  0x6b: '#00552b', 0x6d: '#2b5500', 0x6f: '#552b00',
  0x63: '#202020', 0x95: '#a0a0a0',
};

/** color === 0 (fully transparent) marks an eraser stroke (the "eraser" tool, not stroke-eraser). */
export const isEraser = (s) => s.color === 0;

// ---------------------------------------------------------------- notebook files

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

/** PageInfo_<page>.PageInfo -> layer uuids (bottom→top) + active layer. */
export function parsePageInfo(buf) {
  const r = new Reader(buf);
  const count = r.i32();
  const layers = [];
  for (let i = 0; i < count; i++) layers.push(r.utf());
  const activeLayer = r.left >= 2 ? r.utf() : null;
  return { layers, activeLayer };
}

/** page_<page>.page -> marks, background template, orientation, memo, links. */
export function parsePage(buf) {
  const r = new Reader(buf);
  const version = r.i32();
  const uuid = r.utf();
  r.i32(); // always 1
  const marks = [];
  const nMarks = r.i32();
  for (let i = 0; i < nMarks; i++) {
    // kind 1 for both bookmark ("*") and notemark (memo text). StarTag/MemoTag JSON say which.
    marks.push({ kind: r.i32(), text: r.utf(), time: r.i64(), reserved: r.i32() });
  }
  r.i32(); r.i32();
  const backgroundId = r.i32();
  r.i32(); r.u8();
  const aspect = r.f32(); // width/height: 0.75 portrait, 1.333 landscape
  r.i32();
  const tag = r.utf(); // "na" or "" (unknown meaning)
  r.i32();
  const memo = r.utf();
  r.i32();
  const createTime = Number(r.utf()) || null;
  const links = [];
  const nLinks = r.left >= 4 ? r.i32() : 0;
  for (let i = 0; i < nLinks; i++) {
    const kind = r.i32(), sub = r.i32();
    const [l, rt, t, b] = [r.f32(), r.f32(), r.f32(), r.f32()];
    links.push({ kind, sub, rect: { l, r: rt, t, b }, id: r.utf(), targetPage: r.utf(), label: r.utf(), size: r.i32(), color: r.u32(), flags: r.i32() });
  }
  return { version, uuid, marks, backgroundId, aspect, landscape: aspect > 1, tag, memo, createTime, links };
}

// ---------------------------------------------------------------- layers

/**
 * layer_<uuid>.layer -> { uuid, name, visible, objects, strokes }.
 *
 * After the header comes a fixed series of object lists (count + records), then the stroke list,
 * which always runs exactly to EOF. List order isn't fully known (see docs), so lists are read
 * generically: each record is self-describing, and the stroke list is recognized because it
 * parses exactly to EOF.
 */
export function parseLayer(buf) {
  const r = new Reader(buf);
  const version = r.i32();
  const uuid = r.utf();
  const name = r.utf();
  const visible = r.u8() !== 0;
  const objects = [];
  for (let list = 0; list < 16; list++) {
    const strokes = tryStrokesToEof(buf, r.o);
    if (strokes) return { version, uuid, name, visible, objects, strokes };
    const n = r.i32();
    if (n < 0 || n > 100000) throw new UnsupportedFormat(`layer ${uuid}: bad list count ${n} at ${r.o - 4}`);
    for (let i = 0; i < n; i++) objects.push(readObject(r, uuid));
  }
  throw new UnsupportedFormat(`layer ${uuid}: stroke list not found`);
}

function tryStrokesToEof(buf, o) {
  const r = new Reader(buf, o);
  if (r.left < 4) return null;
  const n = r.i32();
  if (n < 0) return null;
  const strokes = [];
  for (let i = 0; i < n; i++) {
    if (r.left < 24) return null;
    const kind = r.i32(), color = r.u32(), thickness = r.i32(), penType = r.i32(), npts = r.i32(), stride = r.i32();
    if (kind !== 4 || stride !== 20 || npts < 0 || npts * 20 > r.left) return null;
    const points = new Array(npts);
    for (let j = 0; j < npts; j++) points[j] = [r.f32(), r.f32(), r.f32(), r.f32(), r.f32()];
    strokes.push({ color, thickness, penType, points });
  }
  return r.left === 0 ? strokes : null;
}

function readObject(r, layer) {
  const at = r.o;
  // Text box: int 2, int 4, rect(l,r,t,b), UTF text, int size, u32 color, bold, italic, ?, ?
  if (r.peekI32(0) === 2 && r.peekI32(1) === 4) {
    r.i32(); r.i32();
    const rect = { l: r.f32(), r: r.f32(), t: r.f32(), b: r.f32() };
    const text = r.utf();
    const size = r.i32(), color = r.u32();
    const flags = [r.u8(), r.u8(), r.u8(), r.u8()];
    return { type: 'text', rect, text, size, color, bold: !!flags[0], italic: !!flags[1], flags };
  }
  const a = r.i32(), color = r.u32(), thickness = r.i32(), id = r.i32();
  switch (id) {
    case SHAPE.LINE: {
      const [x1, y1, x2, y2] = [r.f32(), r.f32(), r.f32(), r.f32()];
      const flags = [r.u8(), r.u8()]; // probably arrow heads (start/end)
      return { type: 'line', a, color, thickness, x1, y1, x2, y2, flags };
    }
    case SHAPE.RECT: {
      const rect = { l: r.f32(), r: r.f32(), t: r.f32(), b: r.f32() };
      const n = r.i32();
      const points = Array.from({ length: n }, () => [r.f32(), r.f32()]);
      return { type: 'rect', a, color, thickness, rect, points };
    }
    case SHAPE.OVAL: {
      // Four extreme points: bottom, top, right, left.
      const p = Array.from({ length: 4 }, () => [r.f32(), r.f32()]);
      const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
      return { type: 'oval', a, color, thickness, points: p, rect: { l: Math.min(...xs), r: Math.max(...xs), t: Math.min(...ys), b: Math.max(...ys) } };
    }
    case SHAPE.TRIANGLE: {
      const points = Array.from({ length: 3 }, () => [r.f32(), r.f32()]);
      return { type: 'triangle', a, color, thickness, points };
    }
    case SHAPE.TABLE: {
      const rect = { l: r.f32(), r: r.f32(), t: r.f32(), b: r.f32() };
      const nr = r.i32(), nc = r.i32(); // divider counts (rows-1, cols-1)
      const rows = Array.from({ length: nr }, () => r.f32()); // fractional row dividers
      const cols = Array.from({ length: nc }, () => r.f32()); // fractional column dividers
      return { type: 'table', a, color, thickness, rect, rows, cols };
    }
    default:
      throw new UnsupportedFormat(`layer ${layer}: unknown object (a=${a} id=${id}) at ${at}`);
  }
}

// ---------------------------------------------------------------- notebook

/** Load a whole notebook directory (…/f/notebook_<uuid>). */
export function loadNotebook(dir) {
  const rd = (n) => readFileSync(path.join(dir, n));
  const has = (n) => existsSync(path.join(dir, n));
  const { pages: pageIds } = parseIndex(rd('index'));
  const pages = pageIds.map((id) => {
    let page = null;
    try { page = has(`page_${id}.page`) ? parsePage(rd(`page_${id}.page`)) : null; }
    catch (e) { page = { error: String(e.message || e) }; }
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

// ---------------------------------------------------------------- rendering

export function colorCss(c) {
  const a = (c >>> 24) & 255;
  if (a === 0) return { fill: PALETTE[c] || '#808080', opacity: 1 };
  const hex = '#' + [16, 8, 0].map((s) => ((c >>> s) & 255).toString(16).padStart(2, '0')).join('');
  return { fill: hex, opacity: a / 255 };
}

/** Rendered stroke width (device px) for a pen at pressure p (0..1). Calibrated on page 2/4. */
export function penWidth(penType, t, p) {
  switch (penType) {
    case PEN.FOUNTAIN: return t * (0.1 + 0.8 * p);
    case PEN.BRUSH: return t * (0.05 + 0.25 * p);
    case PEN.PENCIL: return t * 1.4;
    case PEN.MECH_PENCIL: return t * 1.0;
    case PEN.HIGHLIGHTER: return t;
    default: return t * (0.7 + 0.6 * p); // ballpoint & unknown
  }
}

const f1 = (n) => n.toFixed(1);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function strokeSvg(s, W, H) {
  const pts = s.points;
  const eraser = isEraser(s);
  const { fill, opacity } = eraser ? { fill: '#000', opacity: 1 } : colorCss(s.color);
  const hl = s.penType === PEN.HIGHLIGHTER;
  const op = hl ? 0.45 : s.penType === PEN.PENCIL ? 0.75 * opacity : opacity;
  const extra = hl ? ' style="mix-blend-mode:multiply"' : s.penType === PEN.PENCIL ? ' filter="url(#pencil)"' : '';
  if (pts.length === 1) {
    const [x, y, p] = pts[0];
    return `<circle cx="${f1(x * W)}" cy="${f1(y * H)}" r="${(Math.max(0.6, penWidth(s.penType, s.thickness, p)) / 2).toFixed(2)}" fill="${fill}" fill-opacity="${op}"/>`;
  }
  const cap = hl ? 'butt' : 'round';
  if (hl || eraser || s.penType === PEN.PENCIL || s.penType === PEN.MECH_PENCIL) {
    // constant width: one path (also avoids overlapping-alpha seams for translucent pens)
    const w = eraser ? s.thickness : penWidth(s.penType, s.thickness, 0.5);
    const d = 'M' + pts.map(([x, y]) => `${f1(x * W)} ${f1(y * H)}`).join('L');
    return `<path d="${d}" stroke="${fill}" stroke-opacity="${op}" stroke-width="${f1(w)}" fill="none" stroke-linecap="${cap}" stroke-linejoin="round"${extra}/>`;
  }
  // pressure-variable: segments grouped by rounded width
  let out = '', d = '', curW = null;
  const flush = () => { if (d) out += `<path d="${d}" stroke="${fill}" stroke-opacity="${op}" stroke-width="${curW}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`; d = ''; };
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0, p0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const w = f1(Math.max(0.6, penWidth(s.penType, s.thickness, p0)));
    if (w !== curW) { flush(); curW = w; d = `M${f1(x0 * W)} ${f1(y0 * H)}`; }
    d += `L${f1(x1 * W)} ${f1(y1 * H)}`;
  }
  flush();
  return out;
}

function objectSvg(o, W, H) {
  const { fill } = colorCss(o.color ?? 0xff000000);
  const sw = f1(Math.max(1, (o.thickness || 2) * 1.5));
  const P = ([x, y]) => `${f1(x * W)},${f1(y * H)}`;
  switch (o.type) {
    case 'line': return `<line x1="${f1(o.x1 * W)}" y1="${f1(o.y1 * H)}" x2="${f1(o.x2 * W)}" y2="${f1(o.y2 * H)}" stroke="${fill}" stroke-width="${sw}" stroke-linecap="round"/>`;
    case 'rect': return `<polygon points="${o.points.map(P).join(' ')}" fill="none" stroke="${fill}" stroke-width="${sw}"/>`;
    case 'triangle': return `<polygon points="${o.points.map(P).join(' ')}" fill="none" stroke="${fill}" stroke-width="${sw}" stroke-linejoin="round"/>`;
    case 'oval': {
      const { l, r, t, b } = o.rect;
      return `<ellipse cx="${f1((l + r) / 2 * W)}" cy="${f1((t + b) / 2 * H)}" rx="${f1((r - l) / 2 * W)}" ry="${f1((b - t) / 2 * H)}" fill="none" stroke="${fill}" stroke-width="${sw}"/>`;
    }
    case 'table': {
      const { l, r, t, b } = o.rect;
      const [x0, x1, y0, y1] = [l * W, r * W, t * H, b * H];
      let s = `<rect x="${f1(x0)}" y="${f1(y0)}" width="${f1(x1 - x0)}" height="${f1(y1 - y0)}" fill="none" stroke="${fill}" stroke-width="${sw}"/>`;
      for (const f of o.rows) { const y = y0 + f * (y1 - y0); s += `<line x1="${f1(x0)}" y1="${f1(y)}" x2="${f1(x1)}" y2="${f1(y)}" stroke="${fill}" stroke-width="${sw}"/>`; }
      for (const f of o.cols) { const x = x0 + f * (x1 - x0); s += `<line x1="${f1(x)}" y1="${f1(y0)}" x2="${f1(x)}" y2="${f1(y1)}" stroke="${fill}" stroke-width="${sw}"/>`; }
      return s;
    }
    case 'text': {
      const { r } = o.rect;
      const l = o.rect.l + TEXT_PAD * 0.45, t = o.rect.t + TEXT_PAD * 1.15;
      const px = o.size * TEXT_PX_PER_SIZE;
      // naive word wrap to box width (~0.55em per char)
      const maxChars = Math.max(1, Math.floor(((r - l) * W) / (px * 0.55)));
      const lines = [];
      for (const para of o.text.split('\n')) {
        let line = '';
        for (const w of para.split(/\s+/)) {
          if (line && (line + ' ' + w).length > maxChars) { lines.push(line); line = w; } else line = line ? `${line} ${w}` : w;
        }
        lines.push(line);
      }
      const tsp = lines.map((ln, i) => `<tspan x="${f1(l * W)}" dy="${i ? f1(px * 1.25) : f1(px)}">${esc(ln)}</tspan>`).join('');
      return `<text x="${f1(l * W)}" y="${f1(t * H)}" font-family="sans-serif" font-size="${f1(px)}" fill="${fill}"${o.bold ? ' font-weight="bold"' : ''}${o.italic ? ' font-style="italic"' : ''}>${tsp}</text>`;
    }
    default: return '';
  }
}

/** Text size unit -> device px. Rough; calibrate against fastShow (Phase 3). */
export const TEXT_PX_PER_SIZE = 3.5;
/** Inner padding of a text box, as a fraction of page height (calibrated on page 6). */
export const TEXT_PAD = 0.011;

/**
 * Render a page to SVG (device px: 1404x1872 portrait / 1872x1404 landscape).
 * Eraser strokes (color 0) mask out everything drawn before them in the same layer.
 * `background` (optional) = href of an image drawn under the ink.
 */
export function pageToSvg(pg, { width = 1404, height = 1872, background = null } = {}) {
  if (pg.page?.landscape) [width, height] = [Math.max(width, height), Math.min(width, height)];
  const W = width, H = height;
  const defs = [`<filter id="pencil" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="1" result="n"/><feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.6 1.25" result="m"/><feComposite in="SourceGraphic" in2="m" operator="in"/></filter>`];
  let maskId = 0;
  const body = [];
  for (const layer of pg.layers) {
    if (layer.error || layer.visible === false) continue;
    // Coordinates are normalized by page HEIGHT on both axes (x too), so pass H as the x scale.
    let acc = layer.objects.map((o) => objectSvg(o, H, H)).join('');
    for (const s of layer.strokes) {
      if (isEraser(s)) {
        const id = `e${maskId++}`;
        defs.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#fff"/>${strokeSvg(s, H, H)}</mask>`);
        acc = `<g mask="url(#${id})">${acc}</g>`;
      } else acc += strokeSvg(s, H, H);
    }
    body.push(`<g data-layer="${esc(layer.name || '')}">${acc}</g>`);
  }
  for (const ln of pg.page?.links || []) {
    const { l, r, t, b } = ln.rect;
    body.push(`<rect x="${f1(l * H)}" y="${f1(t * H)}" width="${f1((r - l) * H)}" height="${f1((b - t) * H)}" fill="none" stroke="#3b6fd8" stroke-dasharray="6 4" data-link="${esc(ln.targetPage)}"/>`);
  }
  const bg = background
    ? `<image href="${esc(background)}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="none"/>`
    : `<rect width="100%" height="100%" fill="#fff"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><defs>${defs.join('')}</defs>${bg}${body.join('')}</svg>`;
}
