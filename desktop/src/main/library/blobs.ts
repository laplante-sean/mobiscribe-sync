// Content-addressed file store: <root>/blobs/ab/abcdef… (sha256). Snapshots reference blobs, so an
// unchanged file costs nothing on the next sync and old versions are never overwritten.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
export const isSha256 = (s: string): boolean => /^[0-9a-f]{64}$/.test(s);

export class BlobStore {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  pathOf(hash: string): string {
    if (!isSha256(hash)) throw new Error(`bad blob id ${hash}`);
    return path.join(this.dir, hash.slice(0, 2), hash);
  }

  has(hash: string): boolean {
    return existsSync(this.pathOf(hash));
  }

  /** Store bytes; returns [hash, wasNew]. Atomic (tmp + rename). */
  put(data: Buffer): [string, boolean] {
    const hash = sha256(data);
    const p = this.pathOf(hash);
    if (existsSync(p)) return [hash, false];
    mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp-${process.pid}`;
    writeFileSync(tmp, data);
    renameSync(tmp, p);
    return [hash, true];
  }

  get(hash: string): Buffer {
    return readFileSync(this.pathOf(hash));
  }
}
