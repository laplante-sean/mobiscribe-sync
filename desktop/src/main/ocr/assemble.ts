// Turn per-line recognition results (+ typed text boxes) into page text. Pure; unit-tested.
import type { OcrLine } from '../../shared/types';
import type { Box } from './segment';

export interface RecognizedLine {
  box: Box; // device px
  text: string;
  confidence: number;
  typed?: boolean;
}

/**
 * TrOCR was trained on IAM, whose transcriptions are tokenized with spaces around punctuation
 * ("Idea : robot , the crash ."). Undo that so the text reads naturally.
 */
export function cleanText(s: string): string {
  return s
    .replace(/\s+([.,;:!?%)\]}])/g, '$1') // no space before closing punctuation
    .replace(/([([{])\s+/g, '$1') // no space after opening brackets
    .replace(/\s+(['’](?:s|t|ll|re|ve|d|m))\b/gi, '$1') // We 'll -> We'll
    .replace(/(\w)\s+-\s+(\w)/g, '$1-$2') // robo - guy -> robo-guy
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Junk from checkmarks, boxes, doodles: very short and unsure, or very unsure. */
export function isJunk(l: RecognizedLine): boolean {
  if (l.typed) return false;
  const alnum = l.text.replace(/[^\p{L}\p{N}]/gu, '').length;
  const letters = l.text.replace(/[^\p{L}]/gu, '').length;
  // Checkboxes/bullets come out as digit-and-symbol soup ("0 000", "- 9"); dates are confident, so they stay.
  return l.confidence < 0.2 || alnum === 0 || (l.confidence < 0.4 && alnum <= 3) || (letters === 0 && l.confidence < 0.5);
}

/**
 * Reading order: rows (lines whose vertical centres are within ~0.6 text height) top → bottom,
 * segments left → right joined by spaces; rows joined by newlines.
 */
export function assembleText(lines: RecognizedLine[], textHeight: number, page: { width: number; height: number }): { text: string; lines: OcrLine[] } {
  const kept = lines.filter((l) => !isJunk(l) && l.text.trim());
  const cy = (b: Box): number => (b.y0 + b.y1) / 2;
  const sorted = [...kept].sort((a, b) => cy(a.box) - cy(b.box));
  const rows: RecognizedLine[][] = [];
  for (const l of sorted) {
    const row = rows.find((r) => Math.abs(cy(r[0]!.box) - cy(l.box)) < textHeight * 0.6);
    if (row) row.push(l);
    else rows.push([l]);
  }
  for (const r of rows) r.sort((a, b) => a.box.x0 - b.box.x0);
  const ordered = rows.flat();
  return {
    text: rows.map((r) => r.map((l) => (l.typed ? l.text.trim() : cleanText(l.text))).join(' ')).join('\n'),
    lines: ordered.map((l) => ({
      x: l.box.x0 / page.width,
      y: l.box.y0 / page.height,
      w: (l.box.x1 - l.box.x0) / page.width,
      h: (l.box.y1 - l.box.y0) / page.height,
      text: l.typed ? l.text.trim() : cleanText(l.text),
      confidence: Math.round(l.confidence * 100) / 100,
      ...(l.typed ? { typed: true } : {}),
    })),
  };
}
