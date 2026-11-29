// Full-text search over BOTH handwriting transcriptions (the tablet's and this app's OCR) plus notebook
// titles/folders and page memos. SQLite FTS5 in the library DB; rebuilt after sync, patched after OCR.
import type { Library } from './library/library';
import { tx } from './library/db';
import { cleanDeviceText, ftsQuery, parseQuery } from '../shared/search';
import type { SearchHit, SearchResults, SearchSource, TextSource } from '../shared/types';

const INDEX_VERSION = '1';
const MAX_ROWS = 1000;

export class SearchIndex {
  constructor(
    private readonly library: Library,
    /** model key for this app's OCR rows (e.g. "trocr-small-handwritten#2") */
    private readonly ocrModelKey: string,
  ) {
    library.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
      notebook_uuid UNINDEXED, page_uuid UNINDEXED, source UNINDEXED, body,
      tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`);
  }

  /** Build the index if it's missing or from an older version. */
  ensure(): void {
    const v = this.library.db.prepare("SELECT value FROM meta WHERE key='search_version'").get() as { value: string } | undefined;
    if (v?.value !== `${INDEX_VERSION}/${this.ocrModelKey}`) this.rebuild();
  }

  rebuild(): void {
    const db = this.library.db;
    tx(db, () => {
      db.exec('DELETE FROM search_fts');
      const ins = db.prepare('INSERT INTO search_fts(notebook_uuid, page_uuid, source, body) VALUES (?,?,?,?)');
      for (const n of db.prepare('SELECT uuid, title, folder_path FROM notebooks').all() as { uuid: string; title: string; folder_path: string }[]) {
        ins.run(n.uuid, '', 'title', `${n.title} ${n.folder_path.replace(/\//g, ' ')}`);
      }
      for (const p of db.prepare('SELECT notebook_uuid, page_uuid, device_ocr, memo FROM pages').all() as {
        notebook_uuid: string;
        page_uuid: string;
        device_ocr: string | null;
        memo: string | null;
      }[]) {
        const dev = cleanDeviceText(p.device_ocr);
        if (dev) ins.run(p.notebook_uuid, p.page_uuid, 'device', dev);
        if (p.memo?.trim()) ins.run(p.notebook_uuid, p.page_uuid, 'memo', p.memo);
      }
      for (const o of db
        .prepare("SELECT notebook_uuid, page_uuid, text FROM page_ocr WHERE model=? AND status='ok' AND text <> ''")
        .all(this.ocrModelKey) as { notebook_uuid: string; page_uuid: string; text: string }[]) {
        ins.run(o.notebook_uuid, o.page_uuid, 'app', o.text);
      }
      db.prepare("INSERT INTO meta(key, value) VALUES ('search_version', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(
        `${INDEX_VERSION}/${this.ocrModelKey}`,
      );
    });
  }

  /** Refresh one page's app-OCR text (called when recognition finishes). */
  updateAppText(notebookUuid: string, pageUuid: string): void {
    const db = this.library.db;
    const o = db
      .prepare("SELECT text FROM page_ocr WHERE notebook_uuid=? AND page_uuid=? AND model=? AND status='ok'")
      .get(notebookUuid, pageUuid, this.ocrModelKey) as { text: string } | undefined;
    tx(db, () => {
      db.prepare("DELETE FROM search_fts WHERE notebook_uuid=? AND page_uuid=? AND source='app'").run(notebookUuid, pageUuid);
      if (o?.text) db.prepare("INSERT INTO search_fts(notebook_uuid, page_uuid, source, body) VALUES (?,?,'app',?)").run(notebookUuid, pageUuid, o.text);
    });
  }

  search(q: string, preferred: TextSource): SearchResults {
    const terms = parseQuery(q);
    const match = ftsQuery(terms);
    if (!match) return { query: q, hits: [], total: 0, truncated: false };
    const rows = this.library.db
      .prepare(
        `SELECT f.notebook_uuid nb, f.page_uuid pg, f.source src,
                snippet(search_fts, 3, char(1), char(2), '…', 14) snip, bm25(search_fts) score,
                n.title, n.folder_path folder, n.in_trash trash, n.removed_run removed, p.idx
         FROM search_fts f
         JOIN notebooks n ON n.uuid = f.notebook_uuid
         LEFT JOIN pages p ON p.notebook_uuid = f.notebook_uuid AND p.page_uuid = f.page_uuid
         WHERE search_fts MATCH ?
         ORDER BY score LIMIT ?`,
      )
      .all(match, MAX_ROWS + 1) as {
      nb: string;
      pg: string;
      src: SearchSource;
      snip: string;
      score: number;
      title: string;
      folder: string;
      trash: number;
      removed: number | null;
      idx: number | null;
    }[];
    const truncated = rows.length > MAX_ROWS;
    // Group by page (title hits are notebook-level). bm25 is negative: lower = better.
    const byKey = new Map<string, SearchHit & { best: number }>();
    for (const r of rows.slice(0, MAX_ROWS)) {
      const key = `${r.nb}/${r.pg}`;
      let h = byKey.get(key);
      if (!h) {
        h = {
          notebookUuid: r.nb,
          notebookTitle: r.title,
          folderPath: r.folder,
          pageUuid: r.pg || null,
          pageIdx: r.idx,
          inTrash: !!r.trash,
          removed: r.removed != null,
          matches: [],
          best: 0,
        };
        byKey.set(key, h);
      }
      h.matches.push({ source: r.src, snippet: r.snip });
      // Title hits first; then the preferred transcription counts a bit more; matching in both sources helps too.
      const weight = r.src === 'title' ? 3 : r.src === preferred ? 1.25 : 1;
      h.best = Math.min(h.best, r.score * weight) - 0.01;
    }
    const order: SearchSource[] = ['title', 'memo', preferred, preferred === 'device' ? 'app' : 'device'];
    const hits = [...byKey.values()]
      .sort((a, b) => a.best - b.best)
      .map(({ best: _best, ...h }) => ({ ...h, matches: h.matches.sort((x, y) => order.indexOf(x.source) - order.indexOf(y.source)) }));
    return { query: q, hits, total: hits.length, truncated };
  }
}
