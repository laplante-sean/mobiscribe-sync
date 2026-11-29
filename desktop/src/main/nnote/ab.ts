// Android backup (.ab) reader: "ANDROID BACKUP\n<ver>\n<compressed>\n<encryption>\n" + (zlib) tar.
// Port of tools/lib/ab.mjs.
import { inflateSync } from 'node:zlib';

export class BackupFormatError extends Error {}

export function abToTar(buf: Buffer): { version: number; tar: Buffer } {
  let off = 0;
  const lines: string[] = [];
  for (let i = 0; i < 4; i++) {
    const nl = buf.indexOf(0x0a, off);
    if (nl < 0) throw new BackupFormatError('Not an Android backup (truncated header)');
    lines.push(buf.subarray(off, nl).toString('latin1'));
    off = nl + 1;
  }
  const [magic, version, compressed, encryption] = lines;
  if (magic !== 'ANDROID BACKUP') throw new BackupFormatError(`Not an Android backup (magic "${magic}")`);
  if (encryption !== 'none') throw new BackupFormatError(`Encrypted backups are not supported (${encryption})`);
  const body = buf.subarray(off);
  if (body.length === 0) throw new BackupFormatError('The backup is empty (was it denied or cancelled on the device?)');
  return { version: Number(version), tar: compressed === '1' ? inflateSync(body) : body };
}

export interface TarEntry {
  path: string;
  type: string; // '0' file, '5' dir, …
  size: number;
  mtime: number; // seconds
  data: Buffer;
}

/** Parse a tar buffer (ustar + pax 'x' + GNU 'L' long names). */
export function readTar(tar: Buffer): TarEntry[] {
  const out: TarEntry[] = [];
  let off = 0;
  let longName: string | null = null;
  let pax: Record<string, string> = {};
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, b: number): string => {
      const s = h.subarray(a, b);
      const z = s.indexOf(0);
      return s.subarray(0, z < 0 ? s.length : z).toString('utf8');
    };
    const oct = (a: number, b: number): number => parseInt(str(a, b).trim() || '0', 8);
    let name = str(0, 100);
    const prefix = str(345, 500);
    if (prefix) name = `${prefix}/${name}`;
    const size = oct(124, 136);
    const mtime = oct(136, 148);
    const type = String.fromCharCode(h[156] || 0x30);
    const data = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (type === 'x') {
      pax = parsePax(data);
      continue;
    }
    if (type === 'g') continue;
    out.push({
      path: pax.path ?? longName ?? name,
      type: type === '\0' ? '0' : type,
      size,
      mtime: Number(pax.mtime ?? mtime),
      data,
    });
    longName = null;
    pax = {};
  }
  return out;
}

function parsePax(buf: Buffer): Record<string, string> {
  // Records are "<len> key=value\n" where len counts BYTES.
  const res: Record<string, string> = {};
  let off = 0;
  while (off < buf.length) {
    const sp = buf.indexOf(0x20, off);
    if (sp < 0) break;
    const len = parseInt(buf.subarray(off, sp).toString('latin1'), 10);
    if (!len) break;
    const rec = buf.subarray(sp + 1, off + len - 1).toString('utf8');
    const eq = rec.indexOf('=');
    if (eq > 0) res[rec.slice(0, eq)] = rec.slice(eq + 1);
    off += len;
  }
  return res;
}
