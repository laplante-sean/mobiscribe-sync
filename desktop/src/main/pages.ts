// Page viewer backend: loads a page's files from the library, parses (cached), renders vector ink,
// and extracts/caches the background. Served to the UI via the msync: protocol and IPC.
import { nativeImage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Library } from './library/library';
import { parseLayer, parsePage, parsePageInfo, type Layer, type PageMeta } from './nnote/format';
import { pageSize, renderPageSvg } from './nnote/render';
import { extractBackground, type Bitmap } from './nnote/background';
import type { PageView } from '../shared/types';
import type { ExportPageInput } from './export-html';
import { blobUrl, pageBgUrl } from '../shared/types';

/** Bump when rendering/background logic changes, so cached outputs are regenerated. */
const RENDER_VERSION = 2;

class Lru<V> {
  private m = new Map<string, V>();
  constructor(private readonly max: number) {}
  get(k: string): V | undefined {
    const v = this.m.get(k);
    if (v !== undefined) {
      this.m.delete(k);
      this.m.set(k, v);
    }
    return v;
  }
  set(k: string, v: V): void {
    this.m.delete(k);
    this.m.set(k, v);
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value!);
  }
}

interface LoadedPage {
  view: PageView;
  layers: Layer[]; // successfully parsed layers, bottom → top
  files: Map<string, string>; // notebook file name -> blob sha
}

const decode = (png: Buffer): Bitmap => {
  const img = nativeImage.createFromBuffer(png);
  const { width, height } = img.getSize();
  return { data: new Uint8Array(img.toBitmap()), width, height };
};

export class PageService {
  private layerCache = new Lru<Layer | Error>(96); // by layer blob sha
  private svgCache = new Lru<string>(24);
  private readonly bgDir: string;

  constructor(private readonly library: Library) {
    this.bgDir = path.join(library.root, 'cache', `bg-v${RENDER_VERSION}`);
  }

  private layer(sha: string): Layer | Error {
    let l = this.layerCache.get(sha);
    if (!l) {
      try {
        l = parseLayer(this.library.blobs.get(sha));
      } catch (e) {
        l = e instanceof Error ? e : new Error(String(e));
      }
      this.layerCache.set(sha, l);
    }
    return l;
  }

  load(notebookUuid: string, pageUuid: string): LoadedPage | null {
    const det = this.library.pageDetail(notebookUuid, pageUuid);
    if (!det) return null;
    const files = this.library.notebookFiles(notebookUuid);
    const blob = (name: string): Buffer | null => {
      const sha = files.get(name);
      return sha ? this.library.blobs.get(sha) : null;
    };
    let fallback: string | null = det.page.parseError;
    let meta: PageMeta | null = null;
    let layerIds: string[] = [];
    try {
      const pf = blob(`page_${pageUuid}.page`);
      if (pf) meta = parsePage(pf);
      const inf = blob(`PageInfo_${pageUuid}.PageInfo`);
      if (inf) layerIds = parsePageInfo(inf).layers;
    } catch (e) {
      fallback ??= `Page settings could not be read: ${(e as Error).message}`;
    }
    const layers: Layer[] = [];
    const layerInfo: PageView['layers'] = [];
    for (const id of layerIds) {
      const sha = files.get(`layer_${id}.layer`);
      const l = sha ? this.layer(sha) : new Error('layer file missing');
      if (l instanceof Error) {
        layerInfo.push({ uuid: id, name: '?', visible: true, error: l.message });
        fallback ??= `A layer uses something this app can't draw yet (${l.message}).`;
      } else {
        layers.push(l);
        layerInfo.push({ uuid: id, name: l.name, visible: l.visible, error: null });
      }
    }
    const landscape = meta?.landscape ?? det.page.landscape;
    const { width, height } = pageSize(landscape);
    const links: PageView['links'] = (meta?.links ?? []).map((ln) => {
      const idx = det.pageIds.indexOf(ln.targetPage);
      return {
        x: (ln.rect.l * height) / width,
        y: ln.rect.t,
        w: ((ln.rect.r - ln.rect.l) * height) / width,
        h: ln.rect.b - ln.rect.t,
        targetPage: ln.targetPage,
        targetIdx: idx >= 0 ? idx : null,
      };
    });
    const preview = det.page.previewSha256;
    const view: PageView = {
      notebookUuid,
      pageUuid,
      idx: det.page.idx,
      pageCount: det.pageCount,
      width,
      height,
      landscape,
      version: `${det.contentHash.slice(0, 16)}${RENDER_VERSION}`,
      layers: layerInfo,
      links,
      fallback,
      // Template id 0 = blank paper: no need to extract anything.
      hasBackground: !!preview && (meta?.backgroundId ?? det.page.backgroundId ?? 0) !== 0,
      previewSha256: preview,
      bookmarked: det.page.bookmarked,
      memo: det.page.memo,
      deviceOcr: det.page.deviceOcr,
    };
    return { view, layers, files };
  }

  /** Parsed layers + view (for OCR). Null when the page can't be drawn from vectors (fallback). */
  parsed(notebookUuid: string, pageUuid: string): { view: PageView; layers: Layer[] } | null {
    const p = this.load(notebookUuid, pageUuid);
    return p && !p.view.fallback ? { view: p.view, layers: p.layers } : null;
  }

  view(notebookUuid: string, pageUuid: string): PageView | null {
    return this.load(notebookUuid, pageUuid)?.view ?? null;
  }

  /** Everything export needs for one page. Ink ids are prefixed so pages can share one document. */
  exportInput(notebookUuid: string, pageUuid: string, idPrefix: string, background: boolean): ExportPageInput | null {
    const p = this.load(notebookUuid, pageUuid);
    if (!p) return null;
    const v = p.view;
    const base = { landscape: v.landscape, width: v.width, height: v.height };
    if (v.fallback) return { ...base, svg: null, bgUrl: null, imageUrl: v.previewSha256 ? blobUrl(v.previewSha256) : null };
    return {
      ...base,
      svg: renderPageSvg(p.layers, { landscape: v.landscape, transparent: true, idPrefix }),
      bgUrl: background && v.hasBackground ? pageBgUrl(v) : null,
      imageUrl: null,
    };
  }

  /** Transparent ink SVG. */
  inkSvg(notebookUuid: string, pageUuid: string, hidden: string[]): string | null {
    const p = this.load(notebookUuid, pageUuid);
    if (!p) return null;
    const key = `${notebookUuid}/${pageUuid}/${p.view.version}/${[...hidden].sort().join(',')}`;
    let svg = this.svgCache.get(key);
    if (!svg) {
      svg = renderPageSvg(p.layers, { landscape: p.view.landscape, hidden: new Set(hidden), transparent: true });
      this.svgCache.set(key, svg);
    }
    return svg;
  }

  /** Background PNG (cached on disk by page version), or null for blank paper. */
  backgroundPng(notebookUuid: string, pageUuid: string): Buffer | null {
    const p = this.load(notebookUuid, pageUuid);
    if (!p || !p.view.hasBackground || !p.view.previewSha256) return null;
    const file = path.join(this.bgDir, `${notebookUuid}-${pageUuid}-${p.view.version}.png`);
    if (existsSync(file)) return readFileSync(file);
    const fast = decode(this.library.blobs.get(p.view.previewSha256));
    const views: Bitmap[] = [];
    for (const l of p.view.layers) {
      const sha = p.files.get(`strokeView_${l.uuid}.png`);
      if (sha) views.push(decode(this.library.blobs.get(sha)));
    }
    const bg = extractBackground(fast, views, p.layers);
    const png = nativeImage.createFromBitmap(Buffer.from(bg.data.buffer, bg.data.byteOffset, bg.data.byteLength), { width: bg.width, height: bg.height }).toPNG();
    mkdirSync(this.bgDir, { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, png);
    renameSync(tmp, file);
    return png;
  }
}
