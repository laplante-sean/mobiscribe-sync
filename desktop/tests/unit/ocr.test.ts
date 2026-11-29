import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseLayer } from '../../src/main/nnote/format';
import { MODEL_SIZE, rasterizeLine, segmentLines } from '../../src/main/ocr/segment';
import { assembleText, cleanText, isJunk } from '../../src/main/ocr/assemble';
import { TokenDecoder } from '../../src/main/ocr/tokenizer';
import { layerFile, uuid, type FxStroke } from './fixtures';

const S = 1872;
/** A fake "word": n letter-sized strokes (≈30 px tall) starting at x (px) on baseline y (px). */
function word(x: number, y: number, n: number, h = 30): FxStroke[] {
  return Array.from({ length: n }, (_, i) => ({
    points: [
      [(x + i * 22) / S, (y - h) / S],
      [(x + i * 22 + 8) / S, y / S],
    ] as [number, number][],
  }));
}

describe('segmentLines', () => {
  it('groups words into lines in reading order; joins words on a row; attaches dots', () => {
    const strokes = [
      ...word(300, 400, 5), // line 2, first word (written first on purpose)
      ...word(100, 200, 4), // line 1
      ...word(250, 205, 3), // line 1, second word (slightly lower: sloped writing)
      ...word(100, 400, 6), // line 2
      { points: [[130 / S, 160 / S]] as [number, number][] }, // i-dot above line 1
    ];
    const seg = segmentLines([parseLayer(layerFile(uuid(1), strokes))], S);
    expect(seg.lines).toHaveLength(2);
    expect(seg.lines[0]!.box.y1).toBeLessThan(seg.lines[1]!.box.y0);
    expect(seg.lines[0]!.strokes).toHaveLength(4 + 3 + 1);
    expect(seg.lines[1]!.strokes).toHaveLength(11);
    expect(seg.textHeight).toBeCloseTo(30, 0);
  });

  it('leaves drawings out, includes typed text boxes, ignores eraser/highlighter', () => {
    const strokes: FxStroke[] = [
      ...word(100, 200, 5),
      { points: [[0.1, 0.4], [0.3, 0.7], [0.5, 0.4]] }, // a big sketch
      { color: 0, points: [[0.1, 0.1], [0.2, 0.1]] }, // eraser
      { pen: 22, thickness: 20, points: [[0.05, 0.105], [0.3, 0.105]] }, // highlighter
    ];
    const seg = segmentLines([parseLayer(layerFile(uuid(1), strokes, { text: 'typed note' }))], S);
    expect(seg.lines).toHaveLength(1);
    expect(seg.skipped).toBe(1);
    expect(seg.typed.map((t) => t.text)).toEqual(['typed note']);
  });

  it('separate columns far apart on the same row stay separate segments', () => {
    const seg = segmentLines([parseLayer(layerFile(uuid(1), [...word(50, 300, 4), ...word(900, 300, 4)]))], S);
    expect(seg.lines).toHaveLength(2);
    expect(seg.lines[0]!.box.x0).toBeLessThan(seg.lines[1]!.box.x0);
  });
});

describe('rasterizeLine', () => {
  it('produces a normalized 3×384×384 tensor: white paper = 1, ink < 1', () => {
    const seg = segmentLines([parseLayer(layerFile(uuid(1), word(100, 200, 6)))], S);
    const { pixels, preview } = rasterizeLine(seg.lines[0]!, seg.textHeight);
    expect(pixels).toHaveLength(3 * MODEL_SIZE * MODEL_SIZE);
    expect(pixels.subarray(0, 2000).reduce((m, v) => Math.max(m, v), -Infinity)).toBeCloseTo(1, 5); // top-left corner is paper
    expect(pixels.reduce((m, v) => Math.min(m, v), Infinity)).toBeLessThan(0); // some ink
    expect(preview).toHaveLength(MODEL_SIZE * MODEL_SIZE);
  });
});

describe('assembleText', () => {
  const page = { width: 1404, height: 1872 };
  const L = (x: number, y: number, text: string, confidence = 0.9) => ({ box: { x0: x, y0: y, x1: x + 100, y1: y + 30 }, text, confidence });
  it('rows top→bottom, segments left→right, junk dropped, punctuation fixed', () => {
    const r = assembleText([L(500, 100, 'world .'), L(100, 102, 'Hello ,'), L(100, 300, '# I', 0.3), L(100, 200, "We 'll see ( maybe )")], 30, page);
    expect(r.text).toBe("Hello, world.\nWe'll see (maybe)");
    expect(r.lines.map((l) => l.text)).toEqual(['Hello,', 'world.', "We'll see (maybe)"]);
    expect(r.lines[0]!.x).toBeCloseTo(100 / 1404, 6);
  });
  it('junk rules', () => {
    expect(isJunk({ box: { x0: 0, y0: 0, x1: 1, y1: 1 }, text: '0 000', confidence: 0.3 })).toBe(true);
    expect(isJunk({ box: { x0: 0, y0: 0, x1: 1, y1: 1 }, text: 'that', confidence: 0.96 })).toBe(false);
    expect(isJunk({ box: { x0: 0, y0: 0, x1: 1, y1: 1 }, text: '11 27 2026', confidence: 0.74 })).toBe(false); // dates stay
    expect(isJunk({ box: { x0: 0, y0: 0, x1: 1, y1: 1 }, text: '#', confidence: 1, typed: true })).toBe(false);
    expect(cleanText('robo - guy said : hi !')).toBe('robo-guy said: hi!');
  });
});

describe('TokenDecoder', () => {
  it('Unigram/Metaspace', () => {
    const t = new TokenDecoder({
      model: { type: 'Unigram', vocab: [['<s>', 0], ['<pad>', 0], ['</s>', 0], ['▁Hello', -1], ['▁wor', -1], ['ld', -1]] },
      added_tokens: [{ id: 0, content: '<s>', special: true }, { id: 2, content: '</s>', special: true }],
    });
    expect(t.decode([0, 3, 4, 5, 2])).toBe('Hello world');
  });
  it('byte-level BPE (Ġ = space, multi-byte UTF-8)', () => {
    const t = new TokenDecoder({ model: { type: 'BPE', vocab: { Hi: 0, 'Ġthere': 1, 'Ġcaf': 2, 'Ã©': 3 } } });
    expect(t.decode([0, 1, 2, 3])).toBe('Hi there café');
  });
});

const MODEL_DIR = path.resolve(__dirname, '../../resources/models/trocr-small-handwritten');
describe.skipIf(!existsSync(path.join(MODEL_DIR, 'encoder.onnx')))('TrOCR model (installed)', () => {
  it('loads and decodes a synthetic line without crashing', { timeout: 60000 }, async () => {
    const { TrocrEngine } = await import('../../src/main/ocr/engine');
    const e = await TrocrEngine.load({ id: 'trocr-small-handwritten', dir: MODEL_DIR }, 2);
    const seg = segmentLines([parseLayer(layerFile(uuid(1), word(100, 200, 6)))], S);
    const r = await e.recognize(rasterizeLine(seg.lines[0]!, seg.textHeight).pixels);
    expect(typeof r.text).toBe('string');
    expect(r.confidence).toBeGreaterThan(0);
    await e.release();
  });
});
