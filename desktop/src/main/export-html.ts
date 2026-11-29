// Builds the self-contained HTML document that export renders (printToPDF for PDF, capturePage for PNG).
// Pure (no Electron), so it's unit-testable. Ink is inlined as SVG so the PDF stays vector.
import type { ExportPaper } from '../shared/types';

export const DEVICE_DPI = 300; // MobiScribe WAVE panel

export interface ExportPageInput {
  landscape: boolean;
  width: number; // device px
  height: number;
  svg: string | null; // transparent ink SVG with unique idPrefix, or null (use imageUrl)
  bgUrl: string | null; // background under the ink
  imageUrl: string | null; // fallback full-page image (tablet's own render) when svg is null
  textLayer?: string | null; // invisible text SVG (searchable PDF)
}

const PAPER: Record<Exclude<ExportPaper, 'tablet'>, [number, number]> = {
  letter: [8.5, 11],
  a4: [8.27, 11.69],
};
const PAPER_MARGIN = 0.4; // inches, for Letter/A4

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const inchUnit = (n: number): string => `${n.toFixed(4)}in`;

export interface PageBox {
  pageW: number; // inches
  pageH: number;
  x: number; // sheet placement inside the page, inches
  y: number;
  w: number;
  h: number;
}

/** Physical page size and where the tablet page sits on it. */
export function pageBox(p: Pick<ExportPageInput, 'width' | 'height' | 'landscape'>, paper: ExportPaper): PageBox {
  const w = p.width / DEVICE_DPI;
  const h = p.height / DEVICE_DPI;
  if (paper === 'tablet') return { pageW: w, pageH: h, x: 0, y: 0, w, h };
  const [pw0, ph0] = PAPER[paper];
  const [pageW, pageH] = p.landscape ? [ph0, pw0] : [pw0, ph0];
  const s = Math.min((pageW - 2 * PAPER_MARGIN) / w, (pageH - 2 * PAPER_MARGIN) / h);
  return { pageW, pageH, x: (pageW - w * s) / 2, y: (pageH - h * s) / 2, w: w * s, h: h * s };
}

/**
 * One HTML document, one CSS page per notebook page (named @page rules handle mixed sizes/orientations).
 * `screenScale` = lay out in CSS px for PNG capture, at `screenScale` CSS px per tablet px (no scrollbars).
 */
export function buildExportHtml(pages: ExportPageInput[], paper: ExportPaper, title: string, opts: { screenScale?: number } = {}): string {
  const k = opts.screenScale;
  const inch = k ? (n: number): string => `${(n * DEVICE_DPI * k).toFixed(3)}px` : inchUnit;
  const pageRules = new Map<string, string>(); // name -> @page rule
  const body: string[] = [];
  pages.forEach((p, i) => {
    const b = pageBox(p, paper);
    const name = `p${b.pageW.toFixed(3).replace('.', '_')}x${b.pageH.toFixed(3).replace('.', '_')}`;
    pageRules.set(name, `@page ${name} { size: ${inch(b.pageW)} ${inch(b.pageH)}; margin: 0; }`);
    const layers: string[] = [];
    if (p.svg === null) {
      if (p.imageUrl) layers.push(`<img src="${esc(p.imageUrl)}" alt="">`);
    } else {
      if (p.bgUrl) layers.push(`<img src="${esc(p.bgUrl)}" alt="">`);
      layers.push(p.svg);
    }
    if (p.textLayer) layers.push(p.textLayer);
    body.push(
      `<section class="pg" style="page:${name};width:${inch(b.pageW)};height:${inch(b.pageH)}" data-page="${i + 1}">` +
        `<div class="sheet${paper === 'tablet' ? '' : ' framed'}" style="left:${inch(b.x)};top:${inch(b.y)};width:${inch(b.w)};height:${inch(b.h)}">${layers.join('')}</div></section>`,
    );
  });
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src msync: data:; style-src 'unsafe-inline'">
<title>${esc(title)}</title><style>
${[...pageRules.values()].join('\n')}
html, body { margin: 0; padding: 0; background: #fff; }${k ? '\nhtml, body { overflow: hidden; }' : ''}
.pg { position: relative; overflow: hidden; break-after: page; break-inside: avoid; }
.pg:last-child { break-after: auto; }
.sheet { position: absolute; background: #fff; overflow: hidden; }
.sheet.framed { outline: 0.5pt solid #d0d0d0; }
.sheet > img, .sheet > svg { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }
</style></head><body>${body.join('\n')}</body></html>`;
}

export function safeFileName(s: string): string {
  return s.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Notebook';
}

/** "Title" or "Title (p. 3)" / "Title (p. 1-4, 7)" for file names. */
export function rangeLabel(idx: number[], pageCount: number): string {
  if (idx.length === pageCount) return '';
  const parts: string[] = [];
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1] === idx[j]! + 1) j++;
    parts.push(i === j ? `${idx[i]! + 1}` : `${idx[i]! + 1}-${idx[j]! + 1}`);
    i = j + 1;
  }
  return ` (p. ${parts.join(', ')})`;
}
