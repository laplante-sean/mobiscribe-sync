import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { blobUrl, pageBgUrl, pageInkUrl, type NotebookSummary, type OcrLine, type PageView } from '../../../shared/types';
import { TextPanel } from './TextPanel';
import { ExportDialog } from './ExportDialog';
import { IssueDialog } from './IssueDialog';

type Fit = 'width' | 'page' | null; // null = manual zoom
type Mode = 'vector' | 'tablet';

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const PAD = 32; // px of breathing room around the sheet

const clamp = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/**
 * One page, drawn from the pen data: background image (template/cover with ink removed) + vector ink on top.
 * The <img> elements are resized (not CSS-transformed) on zoom, so Chromium re-rasterizes the SVG and ink stays crisp.
 */
export function PageViewer(props: {
  notebook: NotebookSummary;
  notebookUuid: string;
  pageUuid: string;
  highlight?: string;
  onBackToResults?: () => void;
  onNavigate: (idx: number) => void;
  onClose: () => void;
}): React.JSX.Element {
  const { notebookUuid, pageUuid, onNavigate, onClose } = props;
  const [view, setView] = useState<PageView | null>(null);
  const [fit, setFit] = useState<Fit>('width');
  const [zoom, setZoom] = useState(0.5);
  const [mode, setMode] = useState<Mode>('vector');
  const [hidden, setHidden] = useState<string[]>([]);
  const [showInfo, setShowInfo] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [hoverLine, setHoverLine] = useState<OcrLine | null>(null);
  const [hitLines, setHitLines] = useState<OcrLine[]>([]); // recognized lines matching the search
  const [loadedInk, setLoadedInk] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pendingAnchor = useRef<{ fx: number; fy: number; cx: number; cy: number } | null>(null);

  useEffect(() => {
    let alive = true;
    void window.msync.getPageView(notebookUuid, pageUuid).then((v) => {
      if (!alive) return;
      setView(v);
      setHidden([]);
      setHoverLine(null);
      setHitLines([]);
      // Warm the cache for the next page.
      if (v && v.idx + 1 < v.pageCount) void preloadNext(notebookUuid, v.idx + 1);
    });
    return () => {
      alive = false;
    };
  }, [notebookUuid, pageUuid]);

  // Fit modes recompute on resize.
  const applyFit = useCallback(() => {
    const el = scroller.current;
    if (!el || !view || !fit) return;
    const zw = (el.clientWidth - PAD * 2) / view.width;
    const zh = (el.clientHeight - PAD * 2) / view.height;
    setZoom(clamp(fit === 'width' ? zw : Math.min(zw, zh)));
  }, [fit, view]);
  useLayoutEffect(applyFit, [applyFit]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(applyFit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [applyFit]);

  // Zoom keeping the point under the cursor (or the viewport centre) in place.
  const zoomTo = useCallback(
    (next: number, clientX?: number, clientY?: number) => {
      const el = scroller.current;
      if (!el || !view) return;
      const r = el.getBoundingClientRect();
      const cx = clientX !== undefined ? clientX - r.left : el.clientWidth / 2;
      const cy = clientY !== undefined ? clientY - r.top : el.clientHeight / 2;
      const sheetW = view.width * zoom;
      const sheetH = view.height * zoom;
      const offX = Math.max(PAD, (el.clientWidth - sheetW) / 2);
      const offY = PAD;
      pendingAnchor.current = { fx: (el.scrollLeft + cx - offX) / sheetW, fy: (el.scrollTop + cy - offY) / sheetH, cx, cy };
      setFit(null);
      setZoom(clamp(next));
    },
    [view, zoom],
  );
  useLayoutEffect(() => {
    const el = scroller.current;
    const a = pendingAnchor.current;
    if (!el || !a || !view) return;
    pendingAnchor.current = null;
    const sheetW = view.width * zoom;
    const offX = Math.max(PAD, (el.clientWidth - sheetW) / 2);
    el.scrollLeft = a.fx * sheetW + offX - a.cx;
    el.scrollTop = a.fy * view.height * zoom + PAD - a.cy;
  }, [zoom, view]);

  // Ctrl/⌘ + wheel zooms; plain wheel scrolls.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomTo(zoom * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoom, zoomTo]);

  // Keyboard: ←/→ pages, +/- zoom, 0 fit width, 9 fit page, 1 actual size (device pixels), Esc back.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!view || exporting || issuing || (e.target instanceof Element && e.target.closest('input, textarea, select'))) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') view.idx + 1 < view.pageCount && onNavigate(view.idx + 1);
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') view.idx > 0 && onNavigate(view.idx - 1);
      else if (e.key === '+' || e.key === '=') zoomTo(zoom * 1.25);
      else if (e.key === '-') zoomTo(zoom / 1.25);
      else if (e.key === '0') setFit('width');
      else if (e.key === '9') setFit('page');
      else if (e.key === '1') zoomTo(1);
      else if (e.key === 'Escape') onClose();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, zoom, zoomTo, onNavigate, onClose, exporting, issuing]);

  // Drag to pan.
  const drag = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);
  const onMouseDown = (e: React.MouseEvent): void => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.link-hot')) return;
    const el = scroller.current!;
    drag.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop };
    el.classList.add('dragging');
  };
  useEffect(() => {
    const move = (e: MouseEvent): void => {
      const d = drag.current;
      const el = scroller.current;
      if (!d || !el) return;
      el.scrollLeft = d.sl - (e.clientX - d.x);
      el.scrollTop = d.st - (e.clientY - d.y);
    };
    const up = (): void => {
      drag.current = null;
      scroller.current?.classList.remove('dragging');
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, []);

  const showTablet = mode === 'tablet' || !!view?.fallback;
  const inkUrl = view ? pageInkUrl(view, hidden) : null;
  const sheetW = view ? Math.round(view.width * zoom) : 0;
  const sheetH = view ? Math.round(view.height * zoom) : 0;

  return (
    <div className="viewer">
      <div className="viewer-bar">
        <button className="link" onClick={onClose} title="Back to pages (Esc)">
          ← Pages
        </button>
        {props.onBackToResults && (
          <button className="link" onClick={props.onBackToResults} title="Back to search results">
            ← Results
          </button>
        )}
        <div className="vb-group">
          <button className="icon-btn" disabled={!view || view.idx === 0} onClick={() => view && onNavigate(view.idx - 1)} title="Previous page (←)">
            ‹
          </button>
          <span className="vb-page">{view ? `Page ${view.idx + 1} / ${view.pageCount}` : '…'}</span>
          <button
            className="icon-btn"
            disabled={!view || view.idx + 1 >= view.pageCount}
            onClick={() => view && onNavigate(view.idx + 1)}
            title="Next page (→)"
          >
            ›
          </button>
        </div>
        <div className="vb-group">
          <button className="icon-btn" onClick={() => zoomTo(zoom / 1.25)} title="Zoom out (−)">
            −
          </button>
          <span className="vb-zoom" title="Zoom (Ctrl + scroll). 1 = actual size">
            {Math.round(zoom * 100)}%
          </span>
          <button className="icon-btn" onClick={() => zoomTo(zoom * 1.25)} title="Zoom in (+)">
            +
          </button>
          <div className="segmented small-seg">
            <button className={fit === 'width' ? 'on' : ''} onClick={() => setFit('width')} title="Fit width (0)">
              Fit width
            </button>
            <button className={fit === 'page' ? 'on' : ''} onClick={() => setFit('page')} title="Fit page (9)">
              Fit page
            </button>
          </div>
        </div>
        <div className="vb-group">
          <div className="segmented small-seg" title="Vector: drawn from the pen data. Tablet image: the picture saved by the tablet.">
            <button className={mode === 'vector' ? 'on' : ''} onClick={() => setMode('vector')} disabled={!!view?.fallback}>
              Vector
            </button>
            <button className={showTablet ? 'on' : ''} onClick={() => setMode('tablet')}>
              Tablet image
            </button>
          </div>
          <button className="secondary small-btn" onClick={() => setExporting(true)} disabled={!view} data-testid="page-export">
            Export…
          </button>
          <button className="secondary small-btn" onClick={() => setIssuing(true)} disabled={!view} data-testid="page-issue" title="Send to GitHub, GitLab or Gitea">
            New issue…
          </button>
          <button className={`icon-btn ${showInfo ? 'active' : ''}`} onClick={() => setShowInfo((v) => !v)} title="Page info">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <path d="M8 7.2v4.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              <circle cx="8" cy="4.9" r="0.95" fill="currentColor" />
            </svg>
          </button>
        </div>
      </div>
      {view?.fallback && <div className="viewer-note">Showing the tablet's own image: {view.fallback}</div>}
      <div className="viewer-main">
        <div className="viewer-scroll" ref={scroller} onMouseDown={onMouseDown}>
          {view && (
            <div className="sheet" style={{ width: sheetW, height: sheetH }} data-testid="sheet">
              {showTablet ? (
                view.previewSha256 && <img className="layer-img" src={blobUrl(view.previewSha256)} alt="" draggable={false} />
              ) : (
                <>
                  {view.hasBackground && <img className="layer-img" src={pageBgUrl(view)} alt="" draggable={false} />}
                  <img
                    className={`layer-img ink ${loadedInk === inkUrl ? '' : 'loading'}`}
                    src={inkUrl!}
                    alt={`Page ${view.idx + 1}`}
                    draggable={false}
                    onLoad={() => setLoadedInk(inkUrl)}
                  />
                </>
              )}
              {!showTablet &&
                hitLines.map((l, i) => (
                  <div
                    key={`hit${i}`}
                    className="search-hl"
                    style={{ left: `${l.x * 100}%`, top: `${l.y * 100}%`, width: `${l.w * 100}%`, height: `${l.h * 100}%` }}
                  />
                ))}
              {hoverLine && (
                <div
                  className="ocr-hl"
                  style={{ left: `${hoverLine.x * 100}%`, top: `${hoverLine.y * 100}%`, width: `${hoverLine.w * 100}%`, height: `${hoverLine.h * 100}%` }}
                />
              )}
              {view.links.map((l, i) => (
                <button
                  key={i}
                  className="link-hot"
                  style={{ left: `${l.x * 100}%`, top: `${l.y * 100}%`, width: `${l.w * 100}%`, height: `${l.h * 100}%` }}
                  disabled={l.targetIdx === null}
                  title={l.targetIdx === null ? 'Link to a page that no longer exists' : `Go to page ${l.targetIdx + 1}`}
                  onClick={() => l.targetIdx !== null && onNavigate(l.targetIdx)}
                />
              ))}
            </div>
          )}
        </div>
        {showInfo && view && (
          <aside className="viewer-info">
            <section>
              <div className="side-head">Page</div>
              <p className="small">
                {view.landscape ? 'Landscape' : 'Portrait'} · {view.width}×{view.height}
                {view.bookmarked && <span className="star"> · ★ Bookmarked</span>}
              </p>
              {view.memo && <p className="memo">{view.memo}</p>}
            </section>
            {view.layers.length > 1 && (
              <section>
                <div className="side-head">Layers</div>
                {view.layers.map((l) => (
                  <label key={l.uuid} className="check" title={l.error ?? ''}>
                    <input
                      type="checkbox"
                      disabled={!!l.error || showTablet}
                      checked={!hidden.includes(l.uuid)}
                      onChange={(e) => setHidden((h) => (e.target.checked ? h.filter((x) => x !== l.uuid) : [...h, l.uuid]))}
                    />
                    {l.name}
                    {l.error ? ' (unreadable)' : ''}
                  </label>
                ))}
              </section>
            )}
            <TextPanel key={view.pageUuid} view={view} onHoverLine={setHoverLine} highlight={props.highlight} onHitLines={setHitLines} />
          </aside>
        )}
      </div>
      {exporting && view && <ExportDialog notebook={props.notebook} currentPage={view.idx} onClose={() => setExporting(false)} />}
      {issuing && view && <IssueDialog notebook={props.notebook} currentPage={view.idx} onClose={() => setIssuing(false)} />}
    </div>
  );
}

async function preloadNext(nb: string, idx: number): Promise<void> {
  const pages = await window.msync.getPages(nb);
  const p = pages[idx];
  if (!p) return;
  const v = await window.msync.getPageView(nb, p.uuid);
  if (!v || v.fallback) return;
  new Image().src = pageInkUrl(v);
  if (v.hasBackground) new Image().src = pageBgUrl(v);
}
