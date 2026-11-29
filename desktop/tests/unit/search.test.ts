import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { cleanDeviceText, fold, ftsQuery, matchRanges, parseQuery } from '../../src/shared/search';
import { Library } from '../../src/main/library/library';
import { SearchIndex } from '../../src/main/search';
import { readTar } from '../../src/main/nnote/ab';
import { buildDocx, buildMarkdown, textLayerSvg } from '../../src/main/export-text';
import { appFiles, makeTar, noteDb, uuid, type FxNotebook } from './fixtures';

describe('query parsing', () => {
  it('words, phrases, accents, punctuation', () => {
    expect(parseQuery('Réseau  auto-scroll "exact Phrase"')).toEqual([
      { words: ['reseau'], phrase: false },
      { words: ['auto'], phrase: false },
      { words: ['scroll'], phrase: false },
      { words: ['exact', 'phrase'], phrase: true },
    ]);
    expect(ftsQuery(parseQuery('meet "vpn gateway"'))).toBe('"meet"* "vpn gateway"');
    expect(ftsQuery(parseQuery('  ;; '))).toBeNull();
    expect(fold('Éçà')).toBe('eca');
  });
  it('matchRanges: word prefixes, phrases, merged, accent-insensitive', () => {
    const t = 'Meeting about the VPN Gateway; café meetup';
    const r = matchRanges(t, parseQuery('meet "vpn gateway" cafe'));
    expect(r.map(([s, e]) => t.slice(s, e))).toEqual(['Meeting', 'VPN Gateway', 'café', 'meetup']);
    expect(matchRanges('the robot', parseQuery('ot'))).toEqual([]); // prefix only, not substring
  });
  it('cleanDeviceText drops drawing junk, keeps real lines', () => {
    expect(cleanDeviceText('Hi there\n¥⊛☒¥☒⊛¥⑧\nIt works.\n05000')).toBe('Hi there\nIt works.');
  });
});

describe('SearchIndex', () => {
  let dir: string;
  let lib: Library;
  let index: SearchIndex;
  const NB = uuid(201);
  const nb: FxNotebook = {
    uuid: NB,
    pages: [
      { id: uuid(301), layer: uuid(401), strokes: [{ points: [[0.1, 0.1], [0.2, 0.1]] }], ocr: 'Gitlab container\nNetwork VPN Gateway' },
      { id: uuid(302), layer: uuid(402), strokes: [{ points: [[0.1, 0.2], [0.2, 0.2]] }], ocr: 'Coffee with Alex\n¥⊛☒' },
    ],
  };
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'msync-search-'));
    lib = new Library(dir);
    const run = lib.beginRun({});
    lib.ingest(run, readTar(makeTar(appFiles([nb], noteDb([{ uuid: NB, title: 'Work Meetings', path: '/Work/' }], ['Work'])))), 1);
    index = new SearchIndex(lib, 'model#1');
    index.ensure();
  });
  afterEach(() => {
    lib.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const addAppText = (page: string, text: string): void => {
    const h = lib.pageDetail(NB, page)!.contentHash;
    lib.db
      .prepare("INSERT INTO page_ocr(notebook_uuid,page_uuid,model,content_hash,status,text,lines_json,updated_at) VALUES (?,?,?,?, 'ok', ?, '[]', 1)")
      .run(NB, page, 'model#1', h, text);
    index.updateAppText(NB, page);
  };

  it('finds the tablet text by prefix, with snippet marks', () => {
    const r = index.search('gate', 'device');
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0]).toMatchObject({ notebookTitle: 'Work Meetings', pageIdx: 0, pageUuid: uuid(301) });
    expect(r.hits[0]!.matches[0]!.source).toBe('device');
    expect(r.hits[0]!.matches[0]!.snippet).toContain('\u0001Gateway\u0002');
  });

  it('searches BOTH transcriptions; a page matched by both lists both, preferred first', () => {
    addAppText(uuid(301), 'Gitlab container Network VPN Gateway');
    addAppText(uuid(302), 'Coffee with Travers');
    const both = index.search('gitlab', 'app');
    expect(both.hits[0]!.matches.map((m) => m.source)).toEqual(['app', 'device']);
    expect(index.search('gitlab', 'device').hits[0]!.matches.map((m) => m.source)).toEqual(['device', 'app']);
    // Only this app's text has "Travers"; only the tablet's has "Alex".
    expect(index.search('travers', 'device').hits.map((h) => h.matches.map((m) => m.source))).toEqual([['app']]);
    expect(index.search('travis', 'device').hits.map((h) => h.matches.map((m) => m.source))).toEqual([['device']]);
  });

  it('titles and folders are searchable; junk is not indexed; app text updates replace old text', () => {
    expect(index.search('work', 'device').hits[0]).toMatchObject({ pageUuid: null, matches: [{ source: 'title' }] });
    expect(index.search('⊛', 'device').hits).toEqual([]);
    addAppText(uuid(302), 'first version');
    lib.db.prepare("UPDATE page_ocr SET text='second version' WHERE page_uuid=?").run(uuid(302));
    index.updateAppText(NB, uuid(302));
    expect(index.search('first', 'app').hits).toEqual([]);
    expect(index.search('second', 'app').hits).toHaveLength(1);
  });

  it('rebuild is idempotent', () => {
    index.rebuild();
    index.rebuild();
    expect(index.search('container', 'device').hits).toHaveLength(1);
  });
});

describe('text exports', () => {
  const pages = [
    { idx: 0, text: 'Gitlab container\n# not a heading', lines: null },
    { idx: 2, text: '', lines: null },
  ];
  it('markdown keeps line breaks, escapes markdown, notes the source', () => {
    const md = buildMarkdown('Work', pages, 'app', new Date(2026, 10, 29));
    expect(md).toContain('# Work');
    expect(md).toContain("this app's handwriting recognition");
    expect(md).toContain('## Page 1\n\nGitlab container  \n\\# not a heading');
    expect(md).toContain('## Page 3\n\n_(no text)_');
  });
  it('docx is a real Word file containing the text', async () => {
    const buf = await buildDocx('Work', pages, 'device');
    const files = unzipSync(new Uint8Array(buf));
    const xml = strFromU8(files['word/document.xml']!);
    expect(xml).toContain('Gitlab container');
    expect(xml).toContain('Page 3');
    expect(xml).toContain('MobiScribe');
  });
  it('text layer: positioned lines stretched onto their boxes; unpositioned text stacked; invisible', () => {
    const svg = textLayerSvg({ width: 1404, height: 1872 }, '', [{ x: 0.1, y: 0.2, w: 0.5, h: 0.02, text: 'VPN <gw>', confidence: 0.9 }])!;
    expect(svg).toContain('textLength="702.0"');
    expect(svg).toContain('VPN &lt;gw&gt;');
    expect(svg).toContain('fill-opacity="0.01"');
    expect(textLayerSvg({ width: 1404, height: 1872 }, 'a\nb', null)!.match(/<text /g)).toHaveLength(2);
    expect(textLayerSvg({ width: 1404, height: 1872 }, '', null)).toBeNull();
    // Long unpositioned lines wrap instead of running off the page.
    const long = textLayerSvg({ width: 1404, height: 1872 }, 'word '.repeat(60), null)!;
    expect(long.match(/<text /g)!.length).toBeGreaterThan(2);
  });
});
