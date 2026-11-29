import { describe, expect, it } from 'vitest';
import { parsePageRange } from '../../src/shared/range';
import { buildExportHtml, pageBox, rangeLabel, safeFileName, type ExportPageInput } from '../../src/main/export-html';

describe('parsePageRange', () => {
  it('parses lists and ranges, 1-based in, 0-based out, sorted + unique', () => {
    expect(parsePageRange('', 4)).toEqual([0, 1, 2, 3]);
    expect(parsePageRange('all', 2)).toEqual([0, 1]);
    expect(parsePageRange('3, 1-2, 2', 5)).toEqual([0, 1, 2]);
    expect(parsePageRange('4-', 6)).toEqual([3, 4, 5]);
    expect(parsePageRange('-2', 6)).toEqual([0, 1]);
  });
  it('rejects bad input with a readable message', () => {
    expect(() => parsePageRange('0', 3)).toThrow(/1 to 3/);
    expect(() => parsePageRange('9', 3)).toThrow(/1 to 3/);
    expect(() => parsePageRange('3-1', 3)).toThrow(/backwards/);
    expect(() => parsePageRange('abc', 3)).toThrow(/isn't a page/);
  });
});

describe('file names', () => {
  it('safeFileName strips characters Windows forbids', () => {
    expect(safeFileName('Q3: plan / "draft"?')).toBe('Q3_ plan _ _draft_');
    expect(safeFileName('   ')).toBe('Notebook');
  });
  it('rangeLabel compresses runs', () => {
    expect(rangeLabel([0, 1, 2, 4, 6, 7], 10)).toBe(' (p. 1-3, 5, 7-8)');
    expect(rangeLabel([0, 1], 2)).toBe('');
  });
});

describe('export HTML', () => {
  const portrait: ExportPageInput = { landscape: false, width: 1404, height: 1872, svg: '<svg id="ink1"></svg>', bgUrl: 'msync://page/a/b/bg.png?v=1', imageUrl: null };
  const landscape: ExportPageInput = { landscape: true, width: 1872, height: 1404, svg: null, bgUrl: null, imageUrl: 'msync://blob/abc' };

  it('tablet paper = exact page size at 300 dpi', () => {
    expect(pageBox(portrait, 'tablet')).toEqual({ pageW: 4.68, pageH: 6.24, x: 0, y: 0, w: 4.68, h: 6.24 });
  });
  it('letter/A4 fit with margins and follow page orientation', () => {
    const b = pageBox(portrait, 'letter');
    expect([b.pageW, b.pageH]).toEqual([8.5, 11]);
    expect(b.w / b.h).toBeCloseTo(0.75, 5);
    expect(b.x).toBeGreaterThanOrEqual(0.4 - 1e-9);
    expect(b.y).toBeCloseTo(0.4, 5); // height-limited
    const l = pageBox(landscape, 'a4');
    expect([l.pageW, l.pageH]).toEqual([11.69, 8.27]);
  });
  it('one named @page per distinct size; inline ink; fallback image; strict CSP', () => {
    const html = buildExportHtml([portrait, landscape, portrait], 'tablet', 'My <notes>');
    expect(html.match(/@page /g)).toHaveLength(2);
    expect(html.match(/<section class="pg"/g)).toHaveLength(3);
    expect(html).toContain('<svg id="ink1"></svg>');
    expect(html).toContain('src="msync://page/a/b/bg.png?v=1"');
    expect(html).toContain('src="msync://blob/abc"');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('<title>My &lt;notes&gt;</title>');
    expect(html).not.toMatch(/https?:/);
  });
});
