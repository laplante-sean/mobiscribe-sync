#!/usr/bin/env node
// Summarize an extracted pull and render every page to SVG.
//   node tools/dump.mjs <pullDir> [--svg]
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { listNotebookDirs, loadNotebook, pageToSvg } from './lib/nnote.mjs';

const pullDir = process.argv[2];
const renderSvg = process.argv.includes('--svg');
if (!pullDir) { console.error('usage: dump.mjs <pullDir> [--svg]'); process.exit(2); }
const app = path.join(pullDir, 'extracted', 'apps', 'ntx.note2');

const meta = new Map();
const dbPath = path.join(app, 'db', 'NoteFolderPathList');
if (existsSync(dbPath)) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  for (const r of db.prepare('SELECT * FROM BookList').all()) meta.set(r.bookUuid, r);
  db.close();
}

let problems = 0;
for (const dir of listNotebookDirs(path.join(app, 'f'))) {
  const nb = loadNotebook(dir);
  const m = meta.get(nb.id) || {};
  const sum = (f) => nb.pages.reduce((a, p) => a + p.layers.reduce((b, l) => b + (f(l) || 0), 0), 0);
  console.log(`${m.isDeleted ? '[deleted] ' : ''}${m.bookPath ?? '?'}${m.bookTitle ?? nb.id}  pages=${nb.pages.length} strokes=${sum((l) => l.strokes?.length)} objects=${sum((l) => l.objects?.length)}`);
  nb.pages.forEach((p, i) => {
    if (p.page?.error) { problems++; console.log(`   p${i + 1} page error: ${p.page.error}`); }
    for (const l of p.layers) if (l.error) { problems++; console.log(`   p${i + 1} layer error: ${l.error}`); }
    const objs = p.layers.flatMap((l) => l.objects || []);
    const info = [
      p.page?.backgroundId ? `bg=${p.page.backgroundId}` : '',
      p.layers.length > 1 ? `layers=${p.layers.length}` : '',
      objs.length ? `objects=${objs.map((o) => o.type).join(',')}` : '',
      p.page?.marks?.length ? `marks=${JSON.stringify(p.page.marks.map((k) => k.text))}` : '',
      p.page?.links?.length ? `links->${p.page.links.map((l) => l.targetPage.slice(0, 8)).join(',')}` : '',
    ].filter(Boolean).join(' ');
    if (info) console.log(`   p${i + 1} ${info}`);
    const text = p.ocr ? Object.values(p.ocr)[0]?.[0] : null;
    if (text) console.log(`   p${i + 1} ocr: ${JSON.stringify(text.slice(0, 80))}`);
    if (renderSvg) {
      const out = path.join(pullDir, 'svg', `${(m.bookTitle || nb.id).replace(/[^\w.-]+/g, '_')}`);
      mkdirSync(out, { recursive: true });
      writeFileSync(path.join(out, `page-${String(i + 1).padStart(3, '0')}.svg`), pageToSvg(p));
    }
  });
}
if (problems) { console.log(`${problems} layer(s) could not be parsed`); process.exitCode = 1; }
