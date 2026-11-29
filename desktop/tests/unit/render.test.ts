import { describe, expect, it } from 'vitest';
import { parseLayer, PEN } from '../../src/main/nnote/format';
import { colorCss, penWidth, renderPageSvg, wrapText } from '../../src/main/nnote/render';
import { dilate, extractBackground, inpaint, stampPolyline, type Bitmap } from '../../src/main/nnote/background';
import { layerFile, uuid } from './fixtures';

const layer = (...args: Parameters<typeof layerFile>) => parseLayer(layerFile(...args));

describe('renderPageSvg', () => {
  it('scales BOTH axes by page height (portrait 1404×1872)', () => {
    const svg = renderPageSvg([layer(uuid(1), [{ points: [[0.5, 0.5], [0.75, 1]] }])], { landscape: false });
    expect(svg).toContain('viewBox="0 0 1404 1872"');
    expect(svg).toMatch(/M936\.0 936\.0L1404\.0 1872\.0/); // 0.5*1872, 0.75*1872
  });

  it('landscape page is 1872×1404 and scales by 1404', () => {
    const svg = renderPageSvg([layer(uuid(1), [{ points: [[1, 0.5], [1.3, 0.5]] }])], { landscape: true });
    expect(svg).toContain('viewBox="0 0 1872 1404"');
    expect(svg).toContain('M1404.0 702.0');
  });

  it('palette-index colors, eraser masks, hidden layers, transparency', () => {
    const l1 = layer(uuid(1), [
      { color: 0x67, points: [[0.1, 0.1], [0.2, 0.1]] }, // purple palette entry
      { color: 0, thickness: 16, points: [[0.15, 0.05], [0.15, 0.2]] }, // eraser
      { color: 0xffff0000, points: [[0.1, 0.3], [0.2, 0.3]] }, // drawn after the eraser: not masked
    ]);
    const svg = renderPageSvg([l1], { landscape: false, transparent: true });
    expect(svg).toContain('stroke="#2b0055"');
    expect(svg).toMatch(/<mask id="e0"[^>]*>.*stroke="#000"/);
    // The red stroke is outside the masked group.
    expect(svg.indexOf('stroke="#ff0000"')).toBeGreaterThan(svg.indexOf('</g>'));
    expect(svg).not.toContain('fill="#fff"/><g'); // no white page rect when transparent
    const l2 = layer(uuid(2), [{ points: [[0.4, 0.4], [0.5, 0.5]] }]);
    const hidden = renderPageSvg([l1, l2], { landscape: false, hidden: new Set([uuid(2)]) });
    expect(hidden.match(/data-layer=/g)).toHaveLength(1);
  });

  it('draws text, line and table objects', () => {
    const svg = renderPageSvg([layer(uuid(1), [], { text: 'Hello <world>', line: true, table: true })], { landscape: false });
    expect(svg).toContain('Hello &lt;world&gt;');
    expect(svg).toContain('font-weight="bold"');
    expect(svg).toMatch(/<line /);
    expect(svg.match(/<line /g)!.length).toBeGreaterThanOrEqual(4); // line + 1 row + 2 col dividers
  });

  it('pen widths and colors', () => {
    expect(penWidth(PEN.BALLPOINT, 10, 0.5)).toBeCloseTo(10);
    expect(penWidth(PEN.HIGHLIGHTER, 20, 0)).toBe(20);
    expect(colorCss(0x80ff0000)).toEqual({ fill: '#ff0000', opacity: 128 / 255 });
    expect(wrapText('one two three four', 9)).toEqual(['one two', 'three', 'four']);
  });
});

describe('background extraction', () => {
  const W = 40;
  const H = 30;
  const solid = (rgb: [number, number, number]): Bitmap => {
    const d = new Uint8Array(W * H * 4);
    for (let i = 0; i < W * H; i++) d.set([...rgb, 255], i * 4);
    return { data: d, width: W, height: H };
  };

  it('inpaint fills holes from the surroundings', () => {
    const bmp = solid([200, 100, 50]);
    const mask = new Uint8Array(W * H);
    for (let y = 10; y < 20; y++) for (let x = 10; x < 30; x++) {
      mask[y * W + x] = 1;
      bmp.data.set([0, 0, 0, 255], (y * W + x) * 4); // "ink"
    }
    inpaint(bmp, mask);
    expect([...bmp.data.subarray((15 * W + 20) * 4, (15 * W + 20) * 4 + 4)]).toEqual([200, 100, 50, 255]);
  });

  it('dilate grows by r', () => {
    const m = new Uint8Array(W * H);
    m[15 * W + 20] = 1;
    const d = dilate(m, W, H, 2);
    expect(d[15 * W + 22]).toBe(1);
    expect(d[13 * W + 18]).toBe(1);
    expect(d[15 * W + 23]).toBe(0);
  });

  it('removes ink found in strokeView alpha and in our own geometry', () => {
    // Background: horizontal grey "ruled line" at y=5 on white. Ink: black stroke across x at y=20.
    const fast = solid([255, 255, 255]);
    for (let x = 0; x < W; x++) fast.data.set([128, 128, 128, 255], (5 * W + x) * 4);
    for (let x = 5; x < 35; x++) fast.data.set([0, 0, 0, 255], (20 * W + x) * 4);
    const strokeView: Bitmap = { data: new Uint8Array(W * H * 4), width: W, height: H };
    for (let x = 5; x < 35; x++) strokeView.data[(20 * W + x) * 4 + 3] = 255;
    const bg = extractBackground(fast, [strokeView], []);
    expect(bg.data[(20 * W + 20) * 4]).toBe(255); // ink gone
    expect(bg.data[(5 * W + 20) * 4]).toBe(128); // template line kept
    expect(fast.data[(20 * W + 20) * 4]).toBe(0); // input untouched
  });

  it('stampPolyline covers the segment with the given radius', () => {
    const m = new Uint8Array(W * H);
    stampPolyline(m, W, H, [[5, 5], [30, 5]], 1.5);
    expect(m[5 * W + 17]).toBe(1);
    expect(m[6 * W + 17]).toBe(1);
    expect(m[8 * W + 17]).toBe(0);
  });
});
