/**
 * Parse a 1-based page range like "1-3, 5, 8-" into sorted unique 0-based indices.
 * Empty / "all" = every page. Throws an Error with a user-facing message when invalid.
 */
export function parsePageRange(input: string, pageCount: number): number[] {
  const s = input.trim().toLowerCase();
  if (s === '' || s === 'all') return Array.from({ length: pageCount }, (_, i) => i);
  const out = new Set<number>();
  for (const part of s.split(',').map((p) => p.trim()).filter(Boolean)) {
    const m = /^(\d+)?\s*(-)?\s*(\d+)?$/.exec(part);
    if (!m || (!m[1] && !m[3])) throw new Error(`"${part}" isn't a page or range (e.g. 1-3, 5).`);
    const a = m[1] ? Number(m[1]) : 1;
    const b = m[2] ? (m[3] ? Number(m[3]) : pageCount) : a;
    if (a < 1 || b < 1 || a > pageCount || b > pageCount) throw new Error(`Pages go from 1 to ${pageCount}.`);
    if (a > b) throw new Error(`"${part}" is backwards.`);
    for (let i = a; i <= b; i++) out.add(i - 1);
  }
  if (out.size === 0) throw new Error('No pages selected.');
  return [...out].sort((x, y) => x - y);
}
