// Handwriting → text lines, from the vector strokes (cleaner than pixels), plus rasterizing a line into
// the model input. Pure functions; unit-tested. Device px throughout (coordinates × page height).
import { PEN, type Layer, type Stroke } from '../nnote/format';
import { isEraser, penWidth } from '../nnote/render';
import { stampPolyline } from '../nnote/background';

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface InkStroke {
  pts: [number, number][]; // device px
  width: number; // rendered pen width, device px
  box: Box;
  cy: number;
  h: number;
}

export interface TextLine {
  box: Box; // device px
  strokes: InkStroke[];
}

export interface Segmentation {
  lines: TextLine[]; // reading order
  typed: { box: Box; text: string }[]; // text boxes typed on the tablet (exact text, no OCR needed)
  textHeight: number; // median stroke height (px), the scale everything else is relative to
  skipped: number; // strokes treated as drawing
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

function inkStroke(s: Stroke, S: number): InkStroke {
  const pts = s.points.map((q) => [q[0] * S, q[1] * S] as [number, number]);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  const maxP = s.points.reduce((m, q) => Math.max(m, q[2]), 0);
  return { pts, width: Math.max(1, penWidth(s.penType, s.thickness, maxP)), box: { x0, y0, x1, y1 }, cy: (y0 + y1) / 2, h: y1 - y0 };
}

const union = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });

/** Group a page's handwriting into text lines in reading order. `S` = page height in px. */
export function segmentLines(layers: Layer[], S: number, hidden: ReadonlySet<string> = new Set()): Segmentation {
  const typed: Segmentation['typed'] = [];
  const all: InkStroke[] = [];
  for (const l of layers) {
    if (!l.visible || hidden.has(l.uuid)) continue;
    for (const o of l.objects) {
      if (o.type === 'text' && o.text.trim()) typed.push({ box: { x0: o.rect.l * S, y0: o.rect.t * S, x1: o.rect.r * S, y1: o.rect.b * S }, text: o.text });
    }
    for (const s of l.strokes) {
      if (isEraser(s) || s.penType === PEN.HIGHLIGHTER || s.points.length === 0) continue;
      all.push(inkStroke(s, S));
    }
  }
  // Typical letter height from "letter-sized" strokes (ignore dots and big scribbles).
  const sized = all.filter((s) => s.h > 4 && s.h < S * 0.08).map((s) => s.h);
  const H = Math.max(12, median(sized) || 30);
  // Drawings: strokes far taller than text, or very long and tall (sketches, boxes, arrows across lines).
  const isDrawing = (s: InkStroke): boolean => s.h > H * 3.2 || (s.box.x1 - s.box.x0 > H * 14 && s.h > H * 1.6);
  const text = all.filter((s) => !isDrawing(s));
  const skipped = all.length - text.length;

  // Stage 1: chain strokes into words/phrases. Two strokes link when they overlap vertically (relative to
  // the shorter one, so ascenders/descenders/capitals still match) and are horizontally close.
  const major = text.filter((s) => s.h >= H * 0.35);
  const minor = text.filter((s) => s.h < H * 0.35); // dots, accents, short dashes: attach afterwards
  const vOverlap = (a: Box, b: Box): number =>
    Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)) / Math.max(1, Math.min(a.y1 - a.y0, b.y1 - b.y0));
  const hGap = (a: Box, b: Box): number => Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));
  const parent = major.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const order = major.map((_, i) => i).sort((a, b) => major[a]!.box.x0 - major[b]!.box.x0);
  for (let oi = 0; oi < order.length; oi++) {
    const a = major[order[oi]!]!;
    for (let oj = oi + 1; oj < order.length; oj++) {
      const b = major[order[oj]!]!;
      if (b.box.x0 - a.box.x1 > H * 1.6) break; // sorted by x0: nothing further can be close
      if (hGap(a.box, b.box) <= H * 1.6 && vOverlap(a.box, b.box) >= 0.45) parent[find(order[oi]!)] = find(order[oj]!);
    }
  }
  const groups = new Map<number, InkStroke[]>();
  major.forEach((s, i) => {
    const r = find(i);
    groups.set(r, [...(groups.get(r) ?? []), s]);
  });
  // Stage 2: join chains on the same row (core vertical band overlaps) when the horizontal gap is moderate.
  type Chain = { strokes: InkStroke[]; box: Box; core: [number, number] };
  const chain = (strokes: InkStroke[]): Chain => {
    const box = strokes.map((t) => t.box).reduce(union);
    // "Core" band = median top/bottom of the strokes: ignores single ascenders/descenders.
    return { strokes, box, core: [median(strokes.map((t) => t.box.y0)), median(strokes.map((t) => t.box.y1))] };
  };
  let chains = [...groups.values()].map(chain).sort((a, b) => a.box.x0 - b.box.x0);
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < chains.length; i++) {
      for (let j = i + 1; j < chains.length; j++) {
        const a = chains[i]!;
        const b = chains[j]!;
        const ov = Math.max(0, Math.min(a.core[1], b.core[1]) - Math.max(a.core[0], b.core[0]));
        const minCore = Math.max(1, Math.min(a.core[1] - a.core[0], b.core[1] - b.core[0]));
        if (ov / minCore >= 0.5 && hGap(a.box, b.box) <= H * 5) {
          chains[i] = chain([...a.strokes, ...b.strokes]);
          chains.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  const lines: InkStroke[][] = chains.map((c) => c.strokes);
  for (const s of minor) {
    let best: { line: InkStroke[]; d: number } | null = null;
    for (const line of lines) {
      const b = line.map((t) => t.box).reduce(union);
      if (s.box.x1 < b.x0 - H || s.box.x0 > b.x1 + H) continue;
      const d = s.cy < b.y0 ? b.y0 - s.cy : s.cy > b.y1 ? s.cy - b.y1 : 0;
      if (d < H * 0.9 && (!best || d < best.d)) best = { line, d };
    }
    if (best) best.line.push(s);
  }

  const out: TextLine[] = lines
    .map((strokes) => ({ strokes, box: strokes.map((t) => t.box).reduce(union) }))
    // A "line" that is only a couple of tiny marks isn't worth recognizing.
    .filter((l) => l.box.x1 - l.box.x0 > H * 0.8 || l.strokes.length > 2);
  // Reading order: rows top → bottom (rows = lines whose centres are within ~half a letter), then left → right.
  out.sort((a, b) => (a.box.y0 + a.box.y1) / 2 - (b.box.y0 + b.box.y1) / 2);
  const rows: TextLine[][] = [];
  for (const l of out) {
    const cy = (l.box.y0 + l.box.y1) / 2;
    const row = rows.find((r) => Math.abs((r[0]!.box.y0 + r[0]!.box.y1) / 2 - cy) < H * 0.6);
    if (row) row.push(l);
    else rows.push([l]);
  }
  const ordered = rows.flatMap((r) => r.sort((a, b) => a.box.x0 - b.box.x0));
  return { lines: ordered, typed, textHeight: H, skipped };
}

export const MODEL_SIZE = 384;

/**
 * Rasterize a line as black ink on white and resample to the model's 384×384 input, normalized to [-1, 1],
 * channels-first RGB (the TrOCR preprocessor: resize, rescale 1/255, mean 0.5, std 0.5).
 * The line is first drawn at a resolution where its height is 384 px (with ~3× supersampling for
 * anti-aliasing), then area-averaged down, which squashes it horizontally the same way the HF preprocessor does.
 */
export function rasterizeLine(line: TextLine, textHeight: number): { pixels: Float32Array; preview: Uint8Array } {
  const pad = textHeight * 0.35;
  const b = { x0: line.box.x0 - pad, y0: line.box.y0 - pad, x1: line.box.x1 + pad, y1: line.box.y1 + pad };
  const bw = b.x1 - b.x0;
  const bh = b.y1 - b.y0;
  const SS = 3; // supersampling
  const scale = (MODEL_SIZE * SS) / bh;
  const W = Math.max(1, Math.round(bw * scale));
  const Hh = MODEL_SIZE * SS;
  const ink = new Uint8Array(W * Hh);
  for (const s of line.strokes) {
    const pts = s.pts.map(([x, y]) => [(x - b.x0) * scale, (y - b.y0) * scale] as [number, number]);
    stampPolyline(ink, W, Hh, pts, Math.max(SS, (s.width * scale) / 2));
  }
  // Area-average down to 384×384 (separable box filter with fractional coverage).
  const gray = resampleArea(ink, W, Hh, MODEL_SIZE, MODEL_SIZE); // 0 = paper, 1 = ink
  const n = MODEL_SIZE * MODEL_SIZE;
  const pixels = new Float32Array(3 * n);
  const preview = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = 1 - gray[i]!; // white paper = 1, black ink = 0
    const norm = (v - 0.5) / 0.5;
    pixels[i] = norm;
    pixels[n + i] = norm;
    pixels[2 * n + i] = norm;
    preview[i] = Math.round(v * 255);
  }
  return { pixels, preview };
}

/** Area-averaging resample of a 0/1 mask to a float image in [0,1]. */
export function resampleArea(src: Uint8Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const tmp = new Float32Array(dw * sh); // horizontal pass
  const fx = sw / dw;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < dw; x++) {
      const a = x * fx;
      const bnd = a + fx;
      let acc = 0;
      for (let sx = Math.floor(a); sx < Math.ceil(bnd); sx++) {
        const w = Math.min(bnd, sx + 1) - Math.max(a, sx);
        if (w > 0 && sx < sw) acc += src[y * sw + sx]! * w;
      }
      tmp[y * dw + x] = acc / fx;
    }
  }
  const out = new Float32Array(dw * dh); // vertical pass
  const fy = sh / dh;
  for (let x = 0; x < dw; x++) {
    for (let y = 0; y < dh; y++) {
      const a = y * fy;
      const bnd = a + fy;
      let acc = 0;
      for (let sy = Math.floor(a); sy < Math.ceil(bnd); sy++) {
        const w = Math.min(bnd, sy + 1) - Math.max(a, sy);
        if (w > 0 && sy < sh) acc += tmp[sy * dw + x]! * w;
      }
      out[y * dw + x] = acc / fy;
    }
  }
  return out;
}
