// Query parsing + text matching shared by the search index (main) and highlighting (renderer),
// so "what matched" is computed the same way everywhere. Pure; unit-tested.

/** Lowercase + strip accents (matches FTS5 unicode61 remove_diacritics). */
export const fold = (s: string): string => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

export interface QueryTerm {
  words: string[]; // folded alphanumeric words
  phrase: boolean; // "quoted" → words must be adjacent, last word not prefix-matched
}

const WORD = /[\p{L}\p{N}]+/gu;

/** Words and "quoted phrases". Punctuation splits words like the FTS tokenizer does (auto-scroll → auto, scroll). */
export function parseQuery(q: string): QueryTerm[] {
  const terms: QueryTerm[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (const m of q.matchAll(re)) {
    if (m[1] !== undefined) {
      const words = fold(m[1]).match(WORD) ?? [];
      if (words.length) terms.push({ words, phrase: true });
    } else {
      for (const w of fold(m[2]!).match(WORD) ?? []) terms.push({ words: [w], phrase: false });
    }
  }
  return terms;
}

/** FTS5 MATCH expression: every term required; single words are prefix matches. Null if nothing to search. */
export function ftsQuery(terms: QueryTerm[]): string | null {
  if (!terms.length) return null;
  return terms.map((t) => (t.phrase ? `"${t.words.join(' ')}"` : `"${t.words[0]}"*`)).join(' ');
}

/** [start, end) ranges in `text` matched by any term (for <mark>). Words match at word starts (prefix). */
export function matchRanges(text: string, terms: QueryTerm[]): [number, number][] {
  if (!terms.length) return [];
  // Tokenize the original text, keeping offsets, and fold each token.
  const toks: { s: number; e: number; f: string }[] = [];
  for (const m of text.matchAll(WORD)) toks.push({ s: m.index!, e: m.index! + m[0].length, f: fold(m[0]) });
  const out: [number, number][] = [];
  for (const t of terms) {
    for (let i = 0; i < toks.length; i++) {
      if (t.phrase) {
        if (i + t.words.length > toks.length) break;
        if (t.words.every((w, k) => toks[i + k]!.f === w)) out.push([toks[i]!.s, toks[i + t.words.length - 1]!.e]);
      } else if (toks[i]!.f.startsWith(t.words[0]!)) out.push([toks[i]!.s, toks[i]!.e]);
    }
  }
  out.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

/** Does this text contain at least one term? (Used to pick which OCR lines to highlight on the page.) */
export const anyTermMatches = (text: string, terms: QueryTerm[]): boolean => matchRanges(text, terms).length > 0;

/**
 * The tablet converts drawings into symbol soup ("¥⊛☒¥¥%"). Drop lines that are mostly not letters/digits,
 * so they don't clutter search results and snippets.
 */
export function cleanDeviceText(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .split('\n')
    .filter((line) => {
      const chars = line.replace(/\s/g, '');
      if (!chars) return false;
      const good = (chars.match(/[\p{L}\p{N}.,:;!?'"()\-/&@#%]/gu) ?? []).length;
      const letters = (chars.match(/\p{L}/gu) ?? []).length;
      return good / chars.length >= 0.7 && letters >= Math.min(2, chars.length);
    })
    .join('\n');
}
