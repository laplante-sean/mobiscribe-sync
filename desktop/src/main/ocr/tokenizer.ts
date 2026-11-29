// Minimal decode-only tokenizer driven by a Hugging Face tokenizer.json. Supports the two TrOCR flavours:
// SentencePiece Unigram + Metaspace ("▁" = space; trocr-small) and byte-level BPE (GPT-2 style; trocr-base).

interface TokenizerJson {
  model: { type: 'Unigram' | 'BPE'; vocab: [string, number][] | Record<string, number> };
  added_tokens?: { id: number; content: string; special: boolean }[];
  decoder?: { type?: string };
}

/** GPT-2 bytes_to_unicode, inverted: printable char → byte. */
function byteDecoder(): Map<string, number> {
  const bs: number[] = [];
  for (let i = 33; i <= 126; i++) bs.push(i);
  for (let i = 161; i <= 172; i++) bs.push(i);
  for (let i = 174; i <= 255; i++) bs.push(i);
  const cs = [...bs];
  let n = 0;
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) {
      bs.push(b);
      cs.push(256 + n++);
    }
  }
  return new Map(bs.map((b, i) => [String.fromCharCode(cs[i]!), b]));
}

export class TokenDecoder {
  private readonly pieces: string[] = [];
  private readonly special = new Set<number>();
  private readonly kind: 'unigram' | 'bytelevel';
  private readonly bytes = byteDecoder();

  constructor(json: TokenizerJson) {
    if (json.model.type === 'Unigram') {
      (json.model.vocab as [string, number][]).forEach(([p], i) => (this.pieces[i] = p));
      this.kind = 'unigram';
    } else {
      for (const [tok, id] of Object.entries(json.model.vocab as Record<string, number>)) this.pieces[id] = tok;
      this.kind = 'bytelevel';
    }
    for (const t of json.added_tokens ?? []) {
      this.pieces[t.id] = t.content;
      if (t.special) this.special.add(t.id);
    }
  }

  get vocabSize(): number {
    return this.pieces.length;
  }

  decode(ids: number[]): string {
    const toks = ids.filter((i) => !this.special.has(i) && this.pieces[i] !== undefined).map((i) => this.pieces[i]!);
    if (this.kind === 'unigram') return toks.join('').replace(/▁/g, ' ').trim();
    const raw = toks.join('');
    const buf = Uint8Array.from([...raw].map((c) => this.bytes.get(c) ?? 63 /* ? */));
    return new TextDecoder().decode(buf).trim();
  }
}
