// Export pages to PDF (vector, via Chromium's printToPDF; optionally searchable), PNG (offscreen render at 1–3×),
// Markdown or Word. Text exports use the chosen transcription (the tablet's or this app's OCR).
// Renders in a hidden, sandboxed, script-free window that shares the locked-down session (no network).
import { BrowserWindow } from 'electron';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildExportHtml, rangeLabel, safeFileName, type ExportPageInput } from './export-html';
import { lockDownWebContents, type DevOrigin } from './net-lockdown';
import type { Library } from './library/library';
import type { PageService } from './pages';
import type { OcrService } from './ocr/service';
import { buildDocx, buildMarkdown, textLayerSvg, type TextPage } from './export-text';
import { cleanDeviceText } from '../shared/search';
import { parsePageRange } from '../shared/range';
import type { ExportProgress, ExportRequest, ExportResult, OcrLine } from '../shared/types';

export interface ExportTarget {
  /** PDF/Markdown/Word: the file to write. PNG: the folder to write into. */
  path: string;
}

function uniquePath(p: string): string {
  if (!existsSync(p)) return p;
  const { dir, name, ext } = path.parse(p);
  for (let n = 2; ; n++) {
    const c = path.join(dir, `${name} (${n})${ext}`);
    if (!existsSync(c)) return c;
  }
}

export class ExportService {
  constructor(
    private readonly library: Library,
    private readonly pages: PageService,
    private readonly devOrigin: DevOrigin,
    private readonly ocr: OcrService,
  ) {}

  /** Whether the request needs page text. */
  private needsText(req: ExportRequest): boolean {
    return req.format === 'md' || req.format === 'docx' || (req.format === 'pdf' && req.searchable);
  }

  /** Text for each page from the chosen source; recognizes pages first if this app's text is missing/outdated. */
  async texts(req: Pick<ExportRequest, 'notebookUuid' | 'textSource'>, pageIds: string[], onProgress: (p: ExportProgress) => void): Promise<Map<string, { text: string; lines: OcrLine[] | null }>> {
    const out = new Map<string, { text: string; lines: OcrLine[] | null }>();
    if (req.textSource === 'device') {
      const all = new Map(this.library.pages(req.notebookUuid).map((p) => [p.uuid, p]));
      for (const id of pageIds) out.set(id, { text: cleanDeviceText(all.get(id)?.deviceOcr), lines: null });
      return out;
    }
    if (!this.ocr.available) throw new Error("This app's handwriting model isn't installed, so its text isn't available. Choose the MobiScribe's text instead.");
    const need = pageIds.filter((id) => {
      const o = this.ocr.get(req.notebookUuid, id);
      return o.status !== 'ok' || o.stale;
    });
    for (const id of need) this.ocr.enqueue(req.notebookUuid, id, false);
    let waited = 0;
    while (need.some((id) => !['ok', 'error'].includes(this.ocr.get(req.notebookUuid, id).status) || this.ocr.get(req.notebookUuid, id).stale)) {
      const left = need.filter((id) => this.ocr.get(req.notebookUuid, id).status !== 'ok').length;
      onProgress({ done: need.length - left, total: need.length, message: `Recognizing handwriting (${need.length - left}/${need.length})…` });
      await new Promise((r) => setTimeout(r, 300));
      if ((waited += 300) > 15 * 60 * 1000) throw new Error('Handwriting recognition took too long.');
    }
    for (const id of pageIds) {
      const o = this.ocr.get(req.notebookUuid, id);
      out.set(id, { text: o.status === 'ok' ? o.text : '', lines: o.status === 'ok' ? o.lines : null });
    }
    return out;
  }

  /** One page as a PNG (1× = tablet resolution), e.g. for the clipboard. */
  async pagePng(notebookUuid: string, pageUuid: string, background: boolean, scale = 1): Promise<Buffer | null> {
    const inp = this.pages.exportInput(notebookUuid, pageUuid, 'p0_', background);
    return inp ? this.renderPng(inp, scale) : null;
  }

  /** Resolve the request to page indices + a default file name (used for the save dialog). */
  plan(req: Pick<ExportRequest, 'notebookUuid' | 'range'>): { pageIds: string[]; idx: number[]; baseName: string } {
    const nb = this.library.snapshot().notebooks.find((n) => n.uuid === req.notebookUuid);
    if (!nb) throw new Error('Notebook not found.');
    const all = this.library.pages(req.notebookUuid);
    const idx = parsePageRange(req.range, all.length);
    return { pageIds: idx.map((i) => all[i]!.uuid), idx, baseName: safeFileName(nb.title) + rangeLabel(idx, all.length) };
  }

  async run(req: ExportRequest, target: ExportTarget, onProgress: (p: ExportProgress) => void): Promise<ExportResult> {
    const { pageIds, idx, baseName } = this.plan(req);
    const texts = this.needsText(req) ? await this.texts(req, pageIds, onProgress) : null;
    const inputs: ExportPageInput[] = [];
    for (const [k, id] of pageIds.entries()) {
      onProgress({ done: k, total: pageIds.length, message: `Preparing page ${idx[k]! + 1}…` });
      const inp = this.pages.exportInput(req.notebookUuid, id, `p${k}_`, req.background);
      if (inp) {
        const t = texts?.get(id);
        if (req.format === 'pdf' && req.searchable && t) inp.textLayer = textLayerSvg(inp, t.text, t.lines);
        inputs.push(inp);
      }
      await new Promise((r) => setImmediate(r));
    }
    if (req.format === 'md' || req.format === 'docx') {
      const title = baseName;
      const filesDir = req.format === 'md' ? target.path.replace(/\.md$/i, '') + '_files' : null;
      const tp: TextPage[] = [];
      for (const [k, id] of pageIds.entries()) {
        const t = texts!.get(id) ?? { text: '', lines: null };
        let image: TextPage['image'] = null;
        if (req.includeImages && inputs[k]) {
          onProgress({ done: k, total: pageIds.length, message: `Rendering page ${idx[k]! + 1}…` });
          const png = await this.renderPng(inputs[k]!, 1);
          const name = `page-${String(idx[k]! + 1).padStart(3, '0')}.png`;
          image = { png, rel: filesDir ? `${path.basename(filesDir)}/${name}` : name, width: inputs[k]!.width, height: inputs[k]!.height };
        }
        tp.push({ idx: idx[k]!, text: t.text, lines: t.lines, image });
      }
      const paths = [target.path];
      if (req.format === 'md') {
        if (filesDir && tp.some((p) => p.image)) {
          mkdirSync(filesDir, { recursive: true });
          for (const p of tp) if (p.image) writeFileSync(path.join(filesDir, path.basename(p.image.rel)), p.image.png);
          paths.push(filesDir);
        }
        writeFileSync(target.path, buildMarkdown(title, tp, req.textSource));
      } else {
        onProgress({ done: 0, total: 1, message: 'Writing Word document…' });
        writeFileSync(target.path, await buildDocx(title, tp, req.textSource));
      }
      onProgress({ done: 1, total: 1, message: 'Done' });
      return { ok: true, paths };
    }
    if (req.format === 'pdf') {
      onProgress({ done: 0, total: 1, message: 'Writing PDF…' });
      const pdf = await this.renderPdf(buildExportHtml(inputs, req.paper, baseName));
      writeFileSync(target.path, pdf);
      onProgress({ done: 1, total: 1, message: 'Done' });
      return { ok: true, paths: [target.path] };
    }
    mkdirSync(target.path, { recursive: true });
    const paths: string[] = [];
    const digits = String(Math.max(...idx) + 1).length;
    for (const [k, inp] of inputs.entries()) {
      onProgress({ done: k, total: inputs.length, message: `Rendering page ${idx[k]! + 1}…` });
      const png = await this.renderPng(inp, req.scale);
      const file = uniquePath(path.join(target.path, `${safeFileName(baseName.replace(/ \(p\..*\)$/, ''))} - p${String(idx[k]! + 1).padStart(digits, '0')}.png`));
      writeFileSync(file, png);
      paths.push(file);
    }
    onProgress({ done: inputs.length, total: inputs.length, message: 'Done' });
    return { ok: true, paths };
  }

  private tmpHtml(html: string): string {
    const dir = path.join(this.library.root, 'tmp');
    mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `export-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
    writeFileSync(f, html);
    return f;
  }

  private makeWindow(opts: { offscreen?: { scale: number }; width?: number; height?: number }): BrowserWindow {
    const w = new BrowserWindow({
      show: false,
      width: opts.width ?? 800,
      height: opts.height ?? 600,
      useContentSize: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false, // the export document is static
        spellcheck: false,
        webviewTag: false,
        ...(opts.offscreen ? { offscreen: { deviceScaleFactor: opts.offscreen.scale } } : {}),
      },
    });
    lockDownWebContents(w.webContents, this.devOrigin);
    return w;
  }

  private async load(w: BrowserWindow, file: string): Promise<void> {
    // loadFile resolves after did-finish-load, i.e. after images (backgrounds via msync:) have loaded.
    await w.loadFile(file);
  }

  private async renderPdf(html: string): Promise<Buffer> {
    const file = this.tmpHtml(html);
    const w = this.makeWindow({});
    try {
      await this.load(w, file);
      return await w.webContents.printToPDF({
        preferCSSPageSize: true,
        printBackground: true,
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        generateDocumentOutline: false,
      });
    } finally {
      w.destroy();
      rmSync(file, { force: true });
    }
  }

  private async renderPng(p: ExportPageInput, scale: number): Promise<Buffer> {
    // Lay the page out at half size in CSS px (fits any screen: windows taller than the display get clamped,
    // which would crop the capture) and let the offscreen device scale factor restore full resolution × scale.
    const k = 0.5;
    const file = this.tmpHtml(buildExportHtml([p], 'tablet', 'page', { screenScale: k }));
    const cssW = Math.round(p.width * k);
    const cssH = Math.round(p.height * k);
    const w = this.makeWindow({ offscreen: { scale: scale / k }, width: cssW, height: cssH });
    try {
      await this.load(w, file);
      await new Promise((r) => setTimeout(r, 150)); // let the offscreen compositor paint
      const img = await w.webContents.capturePage({ x: 0, y: 0, width: cssW, height: cssH });
      const { width, height } = img.getSize();
      const want = { width: p.width * scale, height: p.height * scale };
      const out = width === want.width && height === want.height ? img : img.resize({ ...want, quality: 'best' });
      return out.toPNG();
    } finally {
      w.destroy();
      rmSync(file, { force: true });
    }
  }
}
