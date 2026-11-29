// Page → SVG renderer. TypeScript port of pageToSvg in tools/lib/nnote.mjs (calibrated against the
// device; see docs/nnote-format.md). Coordinates in the files are normalized by page HEIGHT on both axes.
import { PEN, type Layer, type LayerObject, type Stroke } from './format';

export const PAGE_SHORT = 1404; // WAVE display, device px
export const PAGE_LONG = 1872;

export const pageSize = (landscape: boolean): { width: number; height: number } =>
  landscape ? { width: PAGE_LONG, height: PAGE_SHORT } : { width: PAGE_SHORT, height: PAGE_LONG };

/** Alpha-0 "colors" are palette indices; the device dithers 50% black + 33%/17% primaries. */
export const PALETTE: Record<number, string> = {
  0x65: '#55002b', 0x67: '#2b0055', 0x69: '#002b55',
  0x6b: '#00552b', 0x6d: '#2b5500', 0x6f: '#552b00',
  0x63: '#202020', 0x95: '#a0a0a0',
};

/** Text size unit -> device px, and text-box inner padding (fraction of page height). Calibrated on the text page. */
export const TEXT_PX_PER_SIZE = 3.5;
export const TEXT_PAD = 0.011;

export const isEraser = (s: Stroke): boolean => s.color === 0;

export function colorCss(c: number): { fill: string; opacity: number } {
  const a = (c >>> 24) & 255;
  if (a === 0) return { fill: PALETTE[c] ?? '#808080', opacity: 1 };
  const hex = '#' + [16, 8, 0].map((s) => ((c >>> s) & 255).toString(16).padStart(2, '0')).join('');
  return { fill: hex, opacity: a / 255 };
}

/** Rendered stroke width (device px) for a pen at pressure p (0..1). */
export function penWidth(penType: number, t: number, p: number): number {
  switch (penType) {
    case PEN.FOUNTAIN:
      return t * (0.1 + 0.8 * p);
    case PEN.BRUSH:
      return t * (0.05 + 0.25 * p);
    case PEN.PENCIL:
      return t * 1.4;
    case PEN.MECH_PENCIL:
      return t * 1.0;
    case PEN.HIGHLIGHTER:
      return t;
    default:
      return t * (0.7 + 0.6 * p); // ballpoint & unknown
  }
}

const f1 = (n: number): string => n.toFixed(1);
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function strokeSvg(s: Stroke, S: number, idp = ''): string {
  const pts = s.points;
  if (pts.length === 0) return '';
  const eraser = isEraser(s);
  const { fill, opacity } = eraser ? { fill: '#000', opacity: 1 } : colorCss(s.color);
  const hl = s.penType === PEN.HIGHLIGHTER;
  const op = hl ? 0.45 : s.penType === PEN.PENCIL ? 0.75 * opacity : opacity;
  const extra = hl ? ' style="mix-blend-mode:multiply"' : s.penType === PEN.PENCIL ? ` filter="url(#${idp}pencil)"` : '';
  if (pts.length === 1) {
    const [x, y, p] = pts[0]!;
    return `<circle cx="${f1(x * S)}" cy="${f1(y * S)}" r="${(Math.max(0.6, penWidth(s.penType, s.thickness, p)) / 2).toFixed(2)}" fill="${fill}" fill-opacity="${op}"/>`;
  }
  if (hl || eraser || s.penType === PEN.PENCIL || s.penType === PEN.MECH_PENCIL) {
    // Constant width: one path (also avoids overlapping-alpha seams for translucent pens).
    const w = eraser ? s.thickness : penWidth(s.penType, s.thickness, 0.5);
    const d = 'M' + pts.map(([x, y]) => `${f1(x * S)} ${f1(y * S)}`).join('L');
    return `<path d="${d}" stroke="${fill}" stroke-opacity="${op}" stroke-width="${f1(w)}" fill="none" stroke-linecap="${hl ? 'butt' : 'round'}" stroke-linejoin="round"${extra}/>`;
  }
  // Pressure-variable: consecutive segments grouped by rounded width.
  let out = '';
  let d = '';
  let curW: string | null = null;
  const flush = (): void => {
    if (d) out += `<path d="${d}" stroke="${fill}" stroke-opacity="${op}" stroke-width="${curW}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
    d = '';
  };
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0, p0] = pts[i - 1]!;
    const [x1, y1] = pts[i]!;
    const w = f1(Math.max(0.6, penWidth(s.penType, s.thickness, p0)));
    if (w !== curW) {
      flush();
      curW = w;
      d = `M${f1(x0 * S)} ${f1(y0 * S)}`;
    }
    d += `L${f1(x1 * S)} ${f1(y1 * S)}`;
  }
  flush();
  return out;
}

/** Wrap text to a box width (approximation: ~0.55em per character). */
export function wrapText(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const w of para.split(/\s+/)) {
      if (line && (line + ' ' + w).length > maxChars) {
        lines.push(line);
        line = w;
      } else line = line ? `${line} ${w}` : w;
    }
    lines.push(line);
  }
  return lines;
}

function objectSvg(o: LayerObject, S: number): string {
  const { fill } = colorCss(o.color ?? 0xff000000);
  const sw = f1(Math.max(1, ('thickness' in o ? o.thickness : 2) * 1.5));
  const P = ([x, y]: [number, number]): string => `${f1(x * S)},${f1(y * S)}`;
  switch (o.type) {
    case 'line':
      return `<line x1="${f1(o.x1 * S)}" y1="${f1(o.y1 * S)}" x2="${f1(o.x2 * S)}" y2="${f1(o.y2 * S)}" stroke="${fill}" stroke-width="${sw}" stroke-linecap="round"/>`;
    case 'rect':
      return `<polygon points="${o.points.map(P).join(' ')}" fill="none" stroke="${fill}" stroke-width="${sw}"/>`;
    case 'triangle':
      return `<polygon points="${o.points.map(P).join(' ')}" fill="none" stroke="${fill}" stroke-width="${sw}" stroke-linejoin="round"/>`;
    case 'oval': {
      const { l, r, t, b } = o.rect;
      return `<ellipse cx="${f1(((l + r) / 2) * S)}" cy="${f1(((t + b) / 2) * S)}" rx="${f1(((r - l) / 2) * S)}" ry="${f1(((b - t) / 2) * S)}" fill="none" stroke="${fill}" stroke-width="${sw}"/>`;
    }
    case 'table': {
      const { l, r, t, b } = o.rect;
      const [x0, x1, y0, y1] = [l * S, r * S, t * S, b * S];
      let s = `<rect x="${f1(x0)}" y="${f1(y0)}" width="${f1(x1 - x0)}" height="${f1(y1 - y0)}" fill="none" stroke="${fill}" stroke-width="${sw}"/>`;
      for (const f of o.rows) s += `<line x1="${f1(x0)}" y1="${f1(y0 + f * (y1 - y0))}" x2="${f1(x1)}" y2="${f1(y0 + f * (y1 - y0))}" stroke="${fill}" stroke-width="${sw}"/>`;
      for (const f of o.cols) s += `<line x1="${f1(x0 + f * (x1 - x0))}" y1="${f1(y0)}" x2="${f1(x0 + f * (x1 - x0))}" y2="${f1(y1)}" stroke="${fill}" stroke-width="${sw}"/>`;
      return s;
    }
    case 'text': {
      const l = o.rect.l + TEXT_PAD * 0.45;
      const t = o.rect.t + TEXT_PAD * 0.6; // tuned for Windows fonts (Segoe UI); Linux dev fonts sit ~10 px higher
      const px = o.size * TEXT_PX_PER_SIZE;
      const lines = wrapText(o.text, Math.max(1, Math.floor(((o.rect.r - l) * S) / (px * 0.55))));
      const tsp = lines.map((ln, i) => `<tspan x="${f1(l * S)}" dy="${i ? f1(px * 1.25) : f1(px)}">${esc(ln)}</tspan>`).join('');
      return `<text x="${f1(l * S)}" y="${f1(t * S)}" font-family="Roboto, 'Segoe UI', sans-serif" font-size="${f1(px)}" fill="${fill}"${o.bold ? ' font-weight="bold"' : ''}${o.italic ? ' font-style="italic"' : ''}>${tsp}</text>`;
    }
  }
}

const pencilFilter = (idp: string): string =>
  `<filter id="${idp}pencil" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="1" result="n"/>` +
  '<feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.6 1.25" result="m"/><feComposite in="SourceGraphic" in2="m" operator="in"/></filter>';

export interface RenderOptions {
  landscape: boolean;
  /** Layer uuids to leave out. */
  hidden?: ReadonlySet<string>;
  /** Transparent page (ink only; the background image is drawn separately underneath). Default: white page. */
  transparent?: boolean;
  /** Prefix for internal ids (masks, filters): required when several pages are inlined in one document. */
  idPrefix?: string;
}

/** Render the page's layers (bottom → top). Eraser strokes mask everything earlier in their layer. */
export function renderPageSvg(layers: Layer[], opts: RenderOptions): string {
  const { width: W, height: H } = pageSize(opts.landscape);
  const S = H; // normalization scale for both axes
  const idp = opts.idPrefix ?? '';
  const defs = [pencilFilter(idp)];
  let maskId = 0;
  const body: string[] = [];
  for (const layer of layers) {
    if (!layer.visible || opts.hidden?.has(layer.uuid)) continue;
    let acc = layer.objects.map((o) => objectSvg(o, S)).join('');
    for (const s of layer.strokes) {
      if (isEraser(s)) {
        const id = `${idp}e${maskId++}`;
        defs.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#fff"/>${strokeSvg(s, S, idp)}</mask>`);
        acc = `<g mask="url(#${id})">${acc}</g>`;
      } else acc += strokeSvg(s, S, idp);
    }
    body.push(`<g data-layer="${esc(layer.name)}">${acc}</g>`);
  }
  const bg = opts.transparent ? '' : `<rect width="100%" height="100%" fill="#fff"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><defs>${defs.join('')}</defs>${bg}${body.join('')}</svg>`;
}
