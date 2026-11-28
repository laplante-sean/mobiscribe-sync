// Android backup (.ab) reader: "ANDROID BACKUP\n<ver>\n<compressed>\n<encryption>\n" + (zlib) tar.
import { inflateSync } from 'node:zlib';

export function abToTar(buf) {
  let off = 0;
  const lines = [];
  for (let i = 0; i < 4; i++) {
    const nl = buf.indexOf(0x0a, off);
    if (nl < 0) throw new Error('Not an Android backup (truncated header)');
    lines.push(buf.subarray(off, nl).toString('latin1'));
    off = nl + 1;
  }
  const [magic, version, compressed, encryption] = lines;
  if (magic !== 'ANDROID BACKUP') throw new Error(`Bad magic: ${magic}`);
  if (encryption !== 'none') throw new Error(`Encrypted backups not supported (${encryption}); leave the password blank`);
  const body = buf.subarray(off);
  if (body.length === 0) throw new Error('Backup is empty (was it denied or cancelled on the device?)');
  return { version: Number(version), tar: compressed === '1' ? inflateSync(body) : body };
}

/** Parse a tar buffer (ustar + pax 'x' + GNU 'L' long names). Returns [{path, type, size, mtime, data}]. */
export function readTar(tar) {
  const out = [];
  let off = 0;
  let longName = null;
  let pax = {};
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => { const s = h.subarray(a, b); const z = s.indexOf(0); return s.subarray(0, z < 0 ? s.length : z).toString('utf8'); };
    const oct = (a, b) => parseInt(str(a, b).trim() || '0', 8);
    let name = str(0, 100);
    const prefix = str(345, 500);
    if (prefix) name = `${prefix}/${name}`;
    const size = oct(124, 136);
    const mtime = oct(136, 148);
    const type = String.fromCharCode(h[156] || 0x30);
    const data = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = data.toString('utf8').replace(/\0+$/, ''); continue; }
    if (type === 'x') { pax = parsePax(data); continue; }
    if (type === 'g') continue;
    const entry = { path: pax.path || longName || name, type: type === '\0' ? '0' : type, size, mtime: Number(pax.mtime || mtime), data };
    longName = null; pax = {};
    out.push(entry);
  }
  return out;
}

function parsePax(buf) {
  const res = {};
  let off = 0;
  const s = buf.toString('utf8');
  while (off < s.length) {
    const sp = s.indexOf(' ', off);
    if (sp < 0) break;
    const len = parseInt(s.slice(off, sp), 10);
    if (!len) break;
    const rec = s.slice(sp + 1, off + len - 1);
    const eq = rec.indexOf('=');
    res[rec.slice(0, eq)] = rec.slice(eq + 1);
    off += len;
  }
  return res;
}
