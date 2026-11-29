import { describe, expect, it } from 'vitest';
import { parseIndex, parseLayer, parseOcrResult, parsePage, parsePageInfo, UnsupportedFormat } from '../../src/main/nnote/format';
import { indexFile, layerFile, pageFile, pageInfoFile, uuid, W } from './fixtures';

describe('nNote format', () => {
  it('index + PageInfo', () => {
    expect(parseIndex(indexFile([uuid(1), uuid(2)])).pages).toEqual([uuid(1), uuid(2)]);
    expect(parsePageInfo(pageInfoFile([uuid(5), uuid(6)]))).toEqual({ layers: [uuid(5), uuid(6)], activeLayer: uuid(5) });
  });

  it('page: marks, background, orientation, links', () => {
    const p = parsePage(pageFile(uuid(1), { bg: 14, landscape: true, marks: ['*', 'a memo'], links: [uuid(7)] }));
    expect(p.backgroundId).toBe(14);
    expect(p.landscape).toBe(true);
    expect(p.marks.map((m) => m.text)).toEqual(['*', 'a memo']);
    expect(p.createTime).toBe(1795000000000);
    expect(p.links[0]).toMatchObject({ targetPage: uuid(7), size: 16, rect: { l: expect.closeTo(0.1, 5) } });
  });

  it('layer: strokes run to EOF, objects decoded', () => {
    const l = parseLayer(
      layerFile(uuid(3), [{ points: [[0.1, 0.2], [0.3, 0.4, 0.9]] }, { color: 0, thickness: 16, points: [[0.2, 0.2]] }], { text: 'hi', line: true, table: true }),
    );
    expect(l.strokes).toHaveLength(2);
    expect(l.strokes[0]!.points[1]![2]).toBeCloseTo(0.9, 5);
    expect(l.strokes[1]!.color).toBe(0); // eraser
    expect(l.objects.map((o) => o.type)).toEqual(['text', 'line', 'table']);
    expect(l.objects[0]).toMatchObject({ type: 'text', text: 'hi', bold: true, italic: false });
    expect(l.objects[2]).toMatchObject({ type: 'table', rows: [expect.closeTo(0.5, 5)], cols: [expect.closeTo(0.33, 5), expect.closeTo(0.66, 5)] });
  });

  it('empty layer', () => {
    expect(parseLayer(layerFile(uuid(3), [])).strokes).toEqual([]);
  });

  it('unknown object type fails loudly (caller falls back to the preview PNG)', () => {
    const w = new W().i32(1).utf(uuid(3)).utf('Layer1').u8(1).i32(1).i32(9).u32(0xff000000).i32(2).i32(99).i32(0);
    expect(() => parseLayer(w.buf())).toThrow(UnsupportedFormat);
  });

  it('OcrResult', () => {
    expect(parseOcrResult(Buffer.from('{"en_US":["hello\\nworld","1"]}'))).toBe('hello\nworld');
    expect(parseOcrResult(Buffer.from('garbage'))).toBeNull();
  });
});
