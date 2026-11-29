import { describe, expect, it } from 'vitest';
import { abToTar, BackupFormatError, readTar } from '../../src/main/nnote/ab';
import { makeAb, makeTar } from './fixtures';

const files = new Map<string, Buffer>([
  ['apps/ntx.note2/f/a.json', Buffer.from('{"a":1}')],
  ['apps/ntx.note2/f/' + 'x'.repeat(120) + '.layer', Buffer.from('long name content')],
  ['apps/ntx.note2/f/empty', Buffer.alloc(0)],
  ['apps/ntx.note2/f/üñí.txt', Buffer.from('unicode')],
]);

describe('.ab + tar', () => {
  it('round-trips compressed backups with pax long names', () => {
    const entries = readTar(abToTar(makeAb(makeTar(files))).tar);
    expect(new Map(entries.map((e) => [e.path, e.data.toString()]))).toEqual(new Map([...files].map(([k, v]) => [k, v.toString()])));
    expect(entries[0]!.mtime).toBe(1795000000);
  });
  it('handles GNU long names and uncompressed streams', () => {
    const entries = readTar(abToTar(makeAb(makeTar(files, { gnuLongNames: true }), { compressed: false })).tar);
    expect(entries.map((e) => e.path)).toEqual([...files.keys()]);
  });
  it('rejects encrypted, empty and non-backup input', () => {
    expect(() => abToTar(makeAb(makeTar(files), { encryption: 'AES-256' }))).toThrow(BackupFormatError);
    expect(() => abToTar(Buffer.from('ANDROID BACKUP\n5\n1\nnone\n'))).toThrow(/empty/);
    expect(() => abToTar(Buffer.from('PK\x03\x04 zip file\n\n\n\n'))).toThrow(/Not an Android backup/);
  });
});
