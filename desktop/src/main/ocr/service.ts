// Background handwriting recognition: a page queue processed one page at a time in a worker thread.
// Results are stored per page + model + page content hash, so only new/changed pages get recognized.
import { log } from '../log';
import { existsSync } from 'node:fs';
import { cpus } from 'node:os';
import path from 'node:path';
import type { Worker } from 'node:worker_threads';
import createOcrWorker from './worker?nodeWorker';
import type { WorkerData, WorkerRequest, WorkerResponse } from './worker';
import { assembleText, type RecognizedLine } from './assemble';
import { rasterizeLine, segmentLines } from './segment';
import type { Library } from '../library/library';
import type { PageService } from '../pages';
import type { OcrLine, OcrStatus, PageOcr } from '../../shared/types';

export const OCR_MODEL = 'trocr-small-handwritten';
/** Bump when segmentation/assembly changes in a way that should re-run recognition. */
export const OCR_PIPELINE_VERSION = 2;
const IDLE_SHUTDOWN_MS = 90_000; // free the model memory when nothing has run for a while

type Key = `${string}/${string}`;

export class OcrService {
  private queue: Key[] = [];
  private running = false;
  private pumping: Promise<void> | null = null;
  private disposing = false;
  private batch = { done: 0, total: 0 };
  private current: OcrStatus['current'] = null;
  private worker: Worker | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private reqId = 0;
  private pending = new Map<number, (r: WorkerResponse) => void>();
  private statusListeners = new Set<(s: OcrStatus) => void>();
  private pageListeners = new Set<(p: { notebookUuid: string; pageUuid: string }) => void>();
  private readonly modelDir: string;
  readonly modelKey = `${OCR_MODEL}#${OCR_PIPELINE_VERSION}`;
  private savedListeners = new Set<(p: { notebookUuid: string; pageUuid: string }) => void>();

  constructor(
    private readonly library: Library,
    private readonly pages: PageService,
    modelsRoot: string,
  ) {
    this.modelDir = path.join(modelsRoot, OCR_MODEL);
  }

  get available(): boolean {
    return existsSync(path.join(this.modelDir, 'encoder.onnx')) && existsSync(path.join(this.modelDir, 'decoder.onnx'));
  }

  status(): OcrStatus {
    return { available: this.available, model: OCR_MODEL, running: this.running, done: this.batch.done, total: this.batch.total, current: this.current };
  }
  onStatus(l: (s: OcrStatus) => void): () => void {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  }
  /** Fires when a page's recognized text was stored (for the search index). */
  onSaved(l: (p: { notebookUuid: string; pageUuid: string }) => void): () => void {
    this.savedListeners.add(l);
    return () => this.savedListeners.delete(l);
  }
  onPage(l: (p: { notebookUuid: string; pageUuid: string }) => void): () => void {
    this.pageListeners.add(l);
    return () => this.pageListeners.delete(l);
  }
  private emitStatus(): void {
    const s = this.status();
    for (const l of this.statusListeners) l(s);
  }

  /** Stored result for a page (with queue state / staleness). */
  get(notebookUuid: string, pageUuid: string): PageOcr {
    const key: Key = `${notebookUuid}/${pageUuid}`;
    const det = this.library.pageDetail(notebookUuid, pageUuid);
    const row = this.library.db
      .prepare('SELECT * FROM page_ocr WHERE notebook_uuid=? AND page_uuid=? AND model=?')
      .get(notebookUuid, pageUuid, this.modelKey) as
      | { status: string; text: string; lines_json: string; ms: number | null; error: string | null; updated_at: number; content_hash: string }
      | undefined;
    const queued = this.queue.includes(key);
    const running = this.current?.notebookUuid === notebookUuid && this.current.pageUuid === pageUuid;
    const base: PageOcr = { status: 'none', text: '', lines: [], model: OCR_MODEL, ms: null, updatedAt: null, error: null, stale: false };
    if (!this.available) return { ...base, status: 'unavailable', error: 'The handwriting model is not installed (run npm run fetch-models).' };
    if (row) {
      base.text = row.text;
      base.lines = JSON.parse(row.lines_json) as OcrLine[];
      base.ms = row.ms;
      base.updatedAt = row.updated_at;
      base.error = row.error;
      base.status = row.status === 'ok' ? 'ok' : 'error';
      base.stale = !!det && det.contentHash !== row.content_hash;
    }
    if (running) base.status = 'running';
    else if (queued && (!row || base.stale)) base.status = 'queued';
    return base;
  }

  /** Pages whose text is missing or out of date (optionally limited to one notebook). */
  private outdated(notebookUuid: string | null): Key[] {
    const rows = this.library.db
      .prepare(
        `SELECT p.notebook_uuid nb, p.page_uuid pg FROM pages p
         JOIN notebooks n ON n.uuid = p.notebook_uuid
         LEFT JOIN page_ocr o ON o.notebook_uuid = p.notebook_uuid AND o.page_uuid = p.page_uuid AND o.model = ?
         WHERE (o.content_hash IS NULL OR o.content_hash <> p.content_hash) AND (? IS NULL OR p.notebook_uuid = ?)
         ORDER BY n.modified DESC, p.idx`,
      )
      .all(this.modelKey, notebookUuid, notebookUuid) as { nb: string; pg: string }[];
    return rows.map((r) => `${r.nb}/${r.pg}` as Key);
  }

  /** Queue work. page given → that page first (forced if `force`); else a notebook or the whole library (outdated pages only, unless forced). */
  enqueue(notebookUuid: string | null, pageUuid: string | null, force = false): void {
    if (!this.available) return;
    let keys: Key[];
    if (notebookUuid && pageUuid) {
      const k: Key = `${notebookUuid}/${pageUuid}`;
      if (force) this.library.db.prepare('DELETE FROM page_ocr WHERE notebook_uuid=? AND page_uuid=? AND model=?').run(notebookUuid, pageUuid, this.modelKey);
      keys = force || this.outdated(notebookUuid).includes(k) ? [k] : [];
      // Priority: the page being looked at goes first.
      this.queue = [...keys, ...this.queue.filter((q) => !keys.includes(q))];
    } else {
      if (force) {
        const del = this.library.db.prepare('DELETE FROM page_ocr WHERE model=? AND (? IS NULL OR notebook_uuid=?)');
        del.run(this.modelKey, notebookUuid, notebookUuid);
      }
      keys = this.outdated(notebookUuid).filter((k) => !this.queue.includes(k));
      this.queue.push(...keys);
    }
    if (!keys.length || this.disposing) return;
    if (!this.running) this.batch = { done: 0, total: 0 };
    this.batch.total += keys.length;
    for (const k of keys) {
      const [nb, pg] = k.split('/') as [string, string];
      for (const l of this.pageListeners) l({ notebookUuid: nb, pageUuid: pg });
    }
    this.emitStatus();
    this.pumping ??= this.pump().finally(() => (this.pumping = null));
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    try {
      while (this.queue.length) {
        const key = this.queue.shift()!;
        const [nb, pg] = key.split('/') as [string, string];
        this.current = { notebookUuid: nb, pageUuid: pg };
        this.emitStatus();
        for (const l of this.pageListeners) l({ notebookUuid: nb, pageUuid: pg });
        await this.processPage(nb, pg);
        this.batch.done++;
        this.current = null;
        for (const l of this.pageListeners) l({ notebookUuid: nb, pageUuid: pg });
        this.emitStatus();
      }
    } finally {
      this.running = false;
      this.current = null;
      this.emitStatus();
      this.idleTimer = setTimeout(() => void this.shutdownWorker(), IDLE_SHUTDOWN_MS);
    }
  }

  private async processPage(nb: string, pg: string): Promise<void> {
    const det = this.library.pageDetail(nb, pg);
    if (!det) return;
    const t0 = Date.now();
    const save = (status: 'ok' | 'error', text: string, lines: OcrLine[], error: string | null): void => {
      this.library.db
        .prepare(
          `INSERT INTO page_ocr(notebook_uuid, page_uuid, model, content_hash, status, text, lines_json, ms, error, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(notebook_uuid, page_uuid, model) DO UPDATE SET content_hash=excluded.content_hash, status=excluded.status,
             text=excluded.text, lines_json=excluded.lines_json, ms=excluded.ms, error=excluded.error, updated_at=excluded.updated_at`,
        )
        .run(nb, pg, this.modelKey, det.contentHash, status, text, JSON.stringify(lines), Date.now() - t0, error, Date.now());
      for (const l of this.savedListeners) l({ notebookUuid: nb, pageUuid: pg });
    };
    try {
      const page = this.pages.parsed(nb, pg);
      if (!page) return;
      const { view, layers } = page;
      const seg = segmentLines(layers, view.height);
      const images = seg.lines.map((l) => rasterizeLine(l, seg.textHeight).pixels);
      const results = images.length ? await this.recognize(images) : [];
      const recognized: RecognizedLine[] = [
        ...seg.lines.map((l, i) => ({ box: l.box, text: results[i]!.text, confidence: results[i]!.confidence })),
        ...seg.typed.map((t) => ({ box: t.box, text: t.text, confidence: 1, typed: true })),
      ];
      const { text, lines } = assembleText(recognized, seg.textHeight, view);
      save('ok', text, lines, null);
      log.debug('ocr', `Page ${det.page.idx + 1}: ${seg.lines.length} line${seg.lines.length === 1 ? '' : 's'} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    } catch (e) {
      log.warn('ocr', `Page ${det.page.idx + 1} of ${nb.slice(0, 8)}: ${(e as Error).message}`);
      save('error', '', [], (e as Error).message);
    }
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const data: WorkerData = { model: { id: OCR_MODEL, dir: this.modelDir }, threads: Math.max(1, Math.min(4, cpus().length - 2)) };
    const w = createOcrWorker({ workerData: data });
    w.on('message', (m: WorkerResponse) => {
      this.pending.get(m.id)?.(m);
      this.pending.delete(m.id);
    });
    w.on('error', (err: Error) => {
      for (const [id, cb] of this.pending) cb({ type: 'error', id, error: err.message });
      this.pending.clear();
      this.worker = null;
    });
    w.on('exit', () => (this.worker = null));
    this.worker = w;
    return w;
  }

  private recognize(images: Float32Array[]): Promise<{ text: string; confidence: number; ms: number }[]> {
    const w = this.ensureWorker();
    const id = ++this.reqId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (r) => (r.type === 'result' ? resolve(r.results) : reject(new Error(r.error))));
      const req: WorkerRequest = { type: 'recognize', id, images };
      w.postMessage(req, images.map((i) => i.buffer as ArrayBuffer));
    });
  }

  /** Ask the worker to release the model and exit; hard-terminate only if it doesn't within `ms`. */
  private async shutdownWorker(ms = 5000): Promise<void> {
    if (this.running || !this.worker) return;
    const w = this.worker;
    this.worker = null;
    const exited = new Promise<void>((r) => w.once('exit', () => r()));
    w.postMessage({ type: 'shutdown' } satisfies WorkerRequest);
    const t = setTimeout(() => void w.terminate(), ms);
    await exited;
    clearTimeout(t);
  }

  /** Stop: drop the queue, let the page in progress finish (bounded), then shut the worker down cleanly. */
  async dispose(): Promise<void> {
    this.disposing = true;
    this.queue = [];
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.pumping) await Promise.race([this.pumping, new Promise((r) => setTimeout(r, 15000))]);
    this.running = false;
    await this.shutdownWorker();
  }

  get hasWorker(): boolean {
    return this.worker !== null;
  }
}
