// Page background (template/cover) extraction: the tablet's fastShow PNG is background + ink composited.
// Remove the ink (mask = strokeView alpha ∪ our own vector geometry, dilated), then inpaint the holes.
// Pure functions over raw 4-byte-per-pixel bitmaps (channel order irrelevant; byte 3 = alpha), so they
// are unit-testable without Electron. PNG decode/encode happens in pages.ts via nativeImage.
import type { Layer } from './format';
import { isEraser, penWidth } from './render';

export interface Bitmap {
  data: Uint8Array; // width*height*4
  width: number;
  height: number;
}

export type Mask = Uint8Array; // width*height, 1 = ink

/** Mark pixels whose alpha is non-zero (strokeView images: transparent except ink). */
export function maskFromAlpha(mask: Mask, bmp: Bitmap): void {
  const { data } = bmp;
  for (let i = 0, p = 3; i < mask.length; i++, p += 4) if (data[p]! > 0) mask[i] = 1;
}

function disc(mask: Mask, w: number, h: number, cx: number, cy: number, r: number): void {
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  const r2 = r * r;
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) mask[y * w + x] = 1;
    }
  }
}

/** Stamp a thick polyline (device px). */
export function stampPolyline(mask: Mask, w: number, h: number, pts: [number, number][], radius: number): void {
  if (pts.length === 1) return disc(mask, w, h, pts[0]![0], pts[0]![1], radius);
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1]!;
    const [bx, by] = pts[i]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / Math.max(0.5, radius / 2)));
    for (let k = 0; k <= steps; k++) disc(mask, w, h, ax + ((bx - ax) * k) / steps, ay + ((by - ay) * k) / steps, radius);
  }
}

export function stampRect(mask: Mask, w: number, h: number, x0: number, y0: number, x1: number, y1: number): void {
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(h - 1, Math.ceil(y1)); y++)
    for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(w - 1, Math.ceil(x1)); x++) mask[y * w + x] = 1;
}

/** Stamp everything we draw ourselves (strokes + objects) for a page, at scale S = page height. */
export function stampLayers(mask: Mask, w: number, h: number, layers: Layer[]): void {
  const S = h;
  const P = (x: number, y: number): [number, number] => [x * S, y * S];
  for (const layer of layers) {
    for (const s of layer.strokes) {
      if (isEraser(s)) continue;
      const maxP = s.points.reduce((m, q) => Math.max(m, q[2]), 0);
      stampPolyline(mask, w, h, s.points.map((q) => P(q[0], q[1])), penWidth(s.penType, s.thickness, maxP) / 2 + 1.5);
    }
    for (const o of layer.objects) {
      const r = ('thickness' in o ? o.thickness : 2) * 0.75 + 2;
      switch (o.type) {
        case 'text':
          stampRect(mask, w, h, o.rect.l * S, o.rect.t * S, o.rect.r * S, o.rect.b * S);
          break;
        case 'line':
          stampPolyline(mask, w, h, [P(o.x1, o.y1), P(o.x2, o.y2)], r);
          break;
        case 'rect':
        case 'triangle':
          stampPolyline(mask, w, h, [...o.points, o.points[0]!].map(([x, y]) => P(x, y)), r);
          break;
        case 'oval': {
          const { l, r: rr, t, b } = o.rect;
          const pts: [number, number][] = [];
          for (let k = 0; k <= 96; k++) {
            const a = (k / 96) * Math.PI * 2;
            pts.push(P((l + rr) / 2 + ((rr - l) / 2) * Math.cos(a), (t + b) / 2 + ((b - t) / 2) * Math.sin(a)));
          }
          stampPolyline(mask, w, h, pts, r);
          break;
        }
        case 'table': {
          const { l, r: rr, t, b } = o.rect;
          stampPolyline(mask, w, h, [P(l, t), P(rr, t), P(rr, b), P(l, b), P(l, t)], r);
          for (const f of o.rows) stampPolyline(mask, w, h, [P(l, t + f * (b - t)), P(rr, t + f * (b - t))], r);
          for (const f of o.cols) stampPolyline(mask, w, h, [P(l + f * (rr - l), t), P(l + f * (rr - l), b)], r);
          break;
        }
      }
    }
  }
}

/** Grow the mask by r pixels (square structuring element: a horizontal pass, then a vertical pass). */
export function dilate(mask: Mask, w: number, h: number, r: number): Mask {
  // 1D dilation of `len` cells read/written via index functions: mark cells within r of any set cell.
  const pass = (src: Mask, dst: Mask, len: number, idx: (k: number) => number): void => {
    let last = -Infinity; // nearest set cell seen so far (scanning forward)
    for (let k = 0; k < len; k++) {
      if (src[idx(k)]) last = k;
      if (k - last <= r) dst[idx(k)] = 1;
    }
    last = Infinity; // scanning backward
    for (let k = len - 1; k >= 0; k--) {
      if (src[idx(k)]) last = k;
      if (last - k <= r) dst[idx(k)] = 1;
    }
  };
  const tmp = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) pass(mask, tmp, w, (x) => y * w + x);
  const out = new Uint8Array(mask.length);
  for (let x = 0; x < w; x++) pass(tmp, out, h, (y) => y * w + x);
  return out;
}

/**
 * Fill masked pixels from their known neighbours, peeling inward one ring at a time (each ring
 * pixel = average of its already-known 8-neighbours). Modifies bmp in place. Returns rings used.
 */
export function inpaint(bmp: Bitmap, mask: Mask): number {
  const { data, width: w, height: h } = bmp;
  const known = new Uint8Array(mask.length);
  let pending: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) pending.push(i);
    else known[i] = 1;
  }
  let rings = 0;
  while (pending.length && rings < 2000) {
    rings++;
    const next: number[] = [];
    const ready: { i: number; c: [number, number, number, number] }[] = [];
    for (const i of pending) {
      const x = i % w;
      const y = (i / w) | 0;
      let n = 0, c0 = 0, c1 = 0, c2 = 0, c3 = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if ((dx === 0 && dy === 0) || xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (!known[j]) continue;
          const p = j * 4;
          c0 += data[p]!;
          c1 += data[p + 1]!;
          c2 += data[p + 2]!;
          c3 += data[p + 3]!;
          n++;
        }
      }
      if (n) ready.push({ i, c: [c0 / n, c1 / n, c2 / n, c3 / n] });
      else next.push(i);
    }
    if (!ready.length) break; // fully masked image: nothing to propagate from
    for (const { i, c } of ready) {
      const p = i * 4;
      data[p] = c[0];
      data[p + 1] = c[1];
      data[p + 2] = c[2];
      data[p + 3] = c[3];
      known[i] = 1;
    }
    pending = next;
  }
  return rings;
}

/** Full pipeline: composite (fastShow) + ink-only layer images + parsed layers → background bitmap (copy). */
export function extractBackground(fast: Bitmap, strokeViews: Bitmap[], layers: Layer[]): Bitmap {
  const { width: w, height: h } = fast;
  let mask: Mask = new Uint8Array(w * h);
  for (const v of strokeViews) if (v.width === w && v.height === h) maskFromAlpha(mask, v);
  stampLayers(mask, w, h, layers);
  mask = dilate(mask, w, h, 2);
  const out: Bitmap = { data: new Uint8Array(fast.data), width: w, height: h };
  inpaint(out, mask);
  return out;
}
