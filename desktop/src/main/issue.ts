// "Send to issue tracker" (GitHub / GitLab / Gitea) as a browser hand-off. This process never connects to those
// servers: it composes the issue text, puts the page picture(s) on the clipboard, and asks the OS to open the
// prefilled "New issue" page in the user's own browser. The user reviews, pastes the picture, and submits there.
import { clipboard, ClipboardItem, nativeImage, shell, type NativeImage } from 'electron';
import type { ExportService } from './export';
import type { Library } from './library/library';
import type { SettingsStore } from './settings';
import { SOURCE_NAME } from './export-text';
import { destinationForFolder, issueBody, issueLink, issueTitle, isIssueUrlFor } from '../shared/issue';
import type { ExportProgress, IssueDraft, IssueDraftRequest, IssueOpenRequest, IssueOpenResult } from '../shared/types';

/** Up to this many pages go on the clipboard as one tall picture; more and only the first page is copied. */
export const COMBINE_MAX = 6;

export class IssueService {
  private cache = new Map<string, Buffer>(); // rendered page PNGs (small LRU)

  constructor(
    private readonly library: Library,
    private readonly exporter: ExportService,
    private readonly settings: SettingsStore,
    /** Hand a URL to the user's browser (tests replace this). */
    private readonly openUrl: (url: string) => Promise<void> = (u) => shell.openExternal(u),
  ) {}

  private notebook(uuid: string): { title: string; folderPath: string } {
    const nb = this.library.snapshot().notebooks.find((n) => n.uuid === uuid);
    if (!nb) throw new Error('Notebook not found.');
    return nb;
  }

  async draft(req: IssueDraftRequest, onProgress: (p: ExportProgress) => void): Promise<IssueDraft> {
    try {
      const nb = this.notebook(req.notebookUuid);
      const { pageIds, idx } = this.exporter.plan(req);
      const texts = await this.exporter.texts(req, pageIds, onProgress);
      const all = new Map(this.library.pages(req.notebookUuid).map((p) => [p.uuid, p]));
      const pages = pageIds.map((id, k) => ({ idx: idx[k]!, text: texts.get(id)?.text ?? '', created: all.get(id)?.created ?? null }));
      const s = this.settings.get();
      const created = pages.map((p) => p.created).filter((c): c is number => !!c);
      return {
        ok: true,
        title: issueTitle(nb.title, pages),
        body: issueBody({
          notebook: nb.title,
          pages,
          sourceName: SOURCE_NAME[req.textSource],
          imageNote: true,
          written: created.length ? new Date(Math.min(...created)).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : undefined,
        }),
        pageIdx: idx,
        destinationId: destinationForFolder(nb.folderPath, s.issueFolders, s.issueDestinations)?.id ?? null,
      };
    } catch (e) {
      return { ok: false, error: (e as Error).message, title: '', body: '', pageIdx: [], destinationId: null };
    }
  }

  async open(req: IssueOpenRequest): Promise<IssueOpenResult> {
    try {
      const s = this.settings.get();
      const dest = s.issueDestinations.find((d) => d.id === req.destinationId);
      if (!dest) throw new Error('Choose where to send the issue.');
      const title = String(req.title ?? '').trim().slice(0, 250);
      if (!title) throw new Error('The issue needs a title.');
      const body = String(req.body ?? '').slice(0, 200_000);
      const nb = this.notebook(req.notebookUuid);
      if (req.rememberFolder) this.settings.set({ issueFolders: { ...s.issueFolders, [nb.folderPath]: dest.id } });

      let image: IssueOpenResult['image'] = null;
      if (req.image) {
        const { idx } = this.exporter.plan(req);
        const all = idx.length <= COMBINE_MAX;
        image = (await this.copyImage({ ...req, page: all ? 'all' : idx[0]! })) ? (all ? 'all' : 'first') : null;
      }
      const { url, bodyInUrl } = issueLink(dest, title, body);
      if (!isIssueUrlFor(dest, url)) throw new Error('Unexpected issue address.');
      // Body too long for a URL and no picture to keep on the clipboard: put the text there instead.
      if (!bodyInUrl && !image) await clipboard.writeText(body);
      await this.openUrl(url);
      return { ok: true, bodyInUrl, image };
    } catch (e) {
      return { ok: false, error: (e as Error).message, bodyInUrl: false, image: null };
    }
  }

  async copyText(text: string): Promise<void> {
    await clipboard.writeText(String(text).slice(0, 200_000));
  }

  /** Copy one page (0-based position in the notebook) or every selected page stacked into one picture. */
  async copyImage(req: IssueDraftRequest & { background: boolean; page: number | 'all' }): Promise<boolean> {
    const { pageIds, idx } = this.exporter.plan(req);
    const want = req.page === 'all' ? pageIds.slice(0, COMBINE_MAX) : pageIds.filter((_, k) => idx[k] === req.page).slice(0, 1);
    const imgs: NativeImage[] = [];
    for (const id of want) {
      const png = await this.png(req.notebookUuid, id, req.background === true);
      if (png) imgs.push(nativeImage.createFromBuffer(png));
    }
    if (!imgs.length) return false;
    const png = (imgs.length === 1 ? imgs[0]! : stack(imgs)).toPNG();
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]);
    return true;
  }

  private async png(nb: string, page: string, background: boolean): Promise<Buffer | null> {
    const key = `${nb}|${page}|${background}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const png = await this.exporter.pagePng(nb, page, background, 1);
    if (!png) return null;
    this.cache.set(key, png);
    if (this.cache.size > 24) this.cache.delete(this.cache.keys().next().value!);
    return png;
  }
}

/** Stack pages vertically on white, separated by a thin grey band. */
export function stack(imgs: NativeImage[], gap = 24): NativeImage {
  const sizes = imgs.map((i) => i.getSize());
  const W = Math.max(...sizes.map((s) => s.width));
  const H = sizes.reduce((a, s) => a + s.height, 0) + gap * (imgs.length - 1);
  const out = Buffer.alloc(W * H * 4, 0xff); // opaque white (any channel order)
  let y = 0;
  imgs.forEach((img, k) => {
    const { width, height } = sizes[k]!;
    const bmp = img.toBitmap();
    const x0 = Math.floor((W - width) / 2);
    for (let r = 0; r < height; r++) bmp.copy(out, ((y + r) * W + x0) * 4, r * width * 4, (r + 1) * width * 4);
    y += height;
    if (k < imgs.length - 1) {
      for (let r = 0; r < gap; r++) {
        for (let c = 0; c < W; c++) {
          const o = ((y + r) * W + c) * 4;
          out[o] = out[o + 1] = out[o + 2] = 0xd8; // grey (same in BGRA and RGBA)
        }
      }
      y += gap;
    }
  });
  return nativeImage.createFromBitmap(out, { width: W, height: H });
}
