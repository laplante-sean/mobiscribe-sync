// Text exports: Markdown, Word (.docx), and the invisible text layer for searchable PDFs.
// Markdown + text layer are pure (unit-tested); DOCX uses the bundled `docx` library (no network).
import { AlignmentType, Document, HeadingLevel, ImageRun, Packer, Paragraph, TextRun } from 'docx';
import type { OcrLine, TextSource } from '../shared/types';
import { wrapText } from './nnote/render';

export interface TextPage {
  idx: number; // 0-based page number in the notebook
  text: string; // '' = no text
  lines: OcrLine[] | null; // positioned lines (this app's OCR) or null (the tablet's text has no positions)
  image?: { png: Buffer; rel: string; width: number; height: number } | null; // page picture (optional)
}

export const SOURCE_NAME: Record<TextSource, string> = {
  device: "the MobiScribe's handwriting conversion",
  app: "this app's handwriting recognition (TrOCR)",
};

const mdEscape = (s: string): string => s.replace(/([\\`*_{}[\]<>#|])/g, '\\$1').replace(/^(\s*)([-+]|\d+\.)\s/, '$1\\$2 ');

export function buildMarkdown(title: string, pages: TextPage[], source: TextSource, exportedAt = new Date()): string {
  const out: string[] = [`# ${mdEscape(title)}`, '', `_Exported from MobiScribe Sync on ${exportedAt.toLocaleDateString()} · text: ${SOURCE_NAME[source]}_`, ''];
  for (const p of pages) {
    out.push(`## Page ${p.idx + 1}`, '');
    if (p.image) out.push(`![Page ${p.idx + 1}](${encodeURI(p.image.rel)})`, '');
    const lines = p.text.split('\n').map((l) => l.trim()).filter(Boolean);
    // Two trailing spaces = Markdown line break, so handwritten line structure is kept.
    out.push(lines.length ? lines.map(mdEscape).join('  \n') : '_(no text)_', '');
  }
  return out.join('\n');
}

export async function buildDocx(title: string, pages: TextPage[], source: TextSource, exportedAt = new Date()): Promise<Buffer> {
  const children: Paragraph[] = [
    new Paragraph({ text: title, heading: HeadingLevel.TITLE }),
    new Paragraph({
      children: [new TextRun({ text: `Exported from MobiScribe Sync on ${exportedAt.toLocaleDateString()} · text: ${SOURCE_NAME[source]}`, italics: true, color: '666666', size: 18 })],
    }),
  ];
  pages.forEach((p, i) => {
    children.push(new Paragraph({ text: `Page ${p.idx + 1}`, heading: HeadingLevel.HEADING_1, pageBreakBefore: i > 0 }));
    if (p.image) {
      // Fit the page picture to ~6 in wide / 7.5 in tall (docx transformation units are px at 96 dpi).
      const scale = Math.min((6 * 96) / p.image.width, (7.5 * 96) / p.image.height);
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new ImageRun({ type: 'png', data: p.image.png, transformation: { width: Math.round(p.image.width * scale), height: Math.round(p.image.height * scale) } })],
        }),
      );
    }
    const lines = p.text.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) children.push(new Paragraph({ children: [new TextRun({ text: '(no text)', italics: true, color: '888888' })] }));
    for (const l of lines) children.push(new Paragraph({ text: l }));
  });
  const doc = new Document({ creator: 'MobiScribe Sync', title, sections: [{ children }] });
  return Packer.toBuffer(doc);
}

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * Invisible, selectable text for searchable PDFs, as an SVG overlay (viewBox = page px).
 * Positioned lines are stretched onto their boxes (textLength); unpositioned text (the tablet's) is stacked
 * down the page. Near-zero opacity: invisible, but still real text in the PDF (fully transparent text may be dropped).
 */
export function textLayerSvg(page: { width: number; height: number }, text: string, lines: OcrLine[] | null): string | null {
  const parts: string[] = [];
  if (lines?.length) {
    for (const l of lines) {
      if (!l.text.trim()) continue;
      const x = l.x * page.width;
      const y = l.y * page.height;
      const w = Math.max(1, l.w * page.width);
      const h = Math.max(8, l.h * page.height);
      const fs = h * 0.7;
      parts.push(`<text x="${x.toFixed(1)}" y="${(y + h * 0.78).toFixed(1)}" font-size="${fs.toFixed(1)}" textLength="${w.toFixed(1)}" lengthAdjust="spacingAndGlyphs">${esc(l.text)}</text>`);
    }
  } else {
    // Wrap to the page width (≈0.55 em per char) so nothing is clipped off the page (clipped text isn't searchable).
    const fs = page.height * 0.018;
    const maxChars = Math.max(10, Math.floor((page.width * 0.9) / (fs * 0.55)));
    const rows = text.split('\n').flatMap((r) => (r.trim() ? wrapText(r.trim(), maxChars) : []));
    rows.forEach((r, i) => parts.push(`<text x="${(page.width * 0.05).toFixed(1)}" y="${(page.height * 0.05 + (i + 1) * fs * 1.4).toFixed(1)}" font-size="${fs.toFixed(1)}">${esc(r)}</text>`));
  }
  if (!parts.length) return null;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${page.width} ${page.height}" class="textlayer"><g font-family="Arial, Helvetica, sans-serif" fill="#000" fill-opacity="0.01">${parts.join('')}</g></svg>`;
}
