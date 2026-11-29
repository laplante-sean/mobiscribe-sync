import { useCallback, useEffect, useState } from 'react';
import type { OcrLine, PageOcr, PageView, TextSource } from '../../../shared/types';
import { anyTermMatches, parseQuery } from '../../../shared/search';
import { Highlighted } from './SearchView';

const MODEL_LABEL: Record<string, string> = { 'trocr-small-handwritten': 'TrOCR small (handwritten)' };

/**
 * The page's handwriting transcriptions, side by side as tabs: the MobiScribe's own (MyScript, made on the
 * tablet) and this app's OCR. Hovering one of this app's lines highlights it on the page.
 */
export function TextPanel(props: {
  view: PageView;
  onHoverLine: (l: OcrLine | null) => void;
  highlight?: string;
  onHitLines?: (lines: OcrLine[]) => void;
}): React.JSX.Element {
  const { view, onHoverLine, highlight, onHitLines } = props;
  const [defaultTab, setDefaultTab] = useState<TextSource>('device');
  const [tab, setTab] = useState<TextSource | null>(null);
  const [ocr, setOcr] = useState<PageOcr | null>(null);
  const [auto, setAuto] = useState(true);

  useEffect(() => {
    void window.msync.getSettings().then((s) => {
      setDefaultTab(s.textSource);
      setAuto(s.ocrAuto);
    });
  }, []);

  const load = useCallback(() => {
    void window.msync.getPageOcr(view.notebookUuid, view.pageUuid).then(setOcr);
  }, [view.notebookUuid, view.pageUuid]);

  useEffect(() => {
    setOcr(null);
    load();
    return window.msync.onOcrPage((p) => {
      if (p.notebookUuid === view.notebookUuid && p.pageUuid === view.pageUuid) load();
    });
  }, [load, view.notebookUuid, view.pageUuid]);

  // Viewing a page without (current) text: recognize it next, if automatic recognition is on.
  useEffect(() => {
    if (auto && ocr && (ocr.status === 'none' || (ocr.status === 'ok' && ocr.stale))) {
      void window.msync.runOcr(view.notebookUuid, view.pageUuid, false);
    }
  }, [auto, ocr, view.notebookUuid, view.pageUuid]);

  const device = view.deviceOcr?.trim() ?? '';
  // Coming from search: open the tab where the words matched (the default one if both did), and
  // report this app's matching lines so the page can highlight them.
  useEffect(() => {
    if (!highlight) {
      onHitLines?.([]);
      return;
    }
    const terms = parseQuery(highlight);
    const hits = (ocr?.lines ?? []).filter((l) => anyTermMatches(l.text, terms));
    onHitLines?.(hits);
    if (tab === null && ocr) {
      const inDevice = anyTermMatches(device, terms);
      const inApp = hits.length > 0;
      setTab(inDevice && inApp ? defaultTab : inApp ? 'app' : inDevice ? 'device' : defaultTab);
    }
  }, [highlight, ocr, device, tab, defaultTab, onHitLines]);
  const shown: TextSource = tab ?? defaultTab;
  return (
    <section className="text-panel">
      <div className="side-head">Handwriting text</div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={shown === 'device'} className={shown === 'device' ? 'on' : ''} onClick={() => setTab('device')} title="Recognized on the tablet by nNote (MyScript)">
          MobiScribe
        </button>
        <button role="tab" aria-selected={shown === 'app'} className={shown === 'app' ? 'on' : ''} onClick={() => setTab('app')} title="Recognized on this computer by this app">
          This app
        </button>
      </div>
      {shown === 'device' &&
        (device ? (
          <pre className="ocr-text">
            <Highlighted text={device} query={highlight} />
          </pre>
        ) : (
          <p className="muted small">The tablet hasn't converted this page.</p>
        ))}
      {shown === 'app' && ocr && <AppText ocr={ocr} view={view} onHoverLine={onHoverLine} highlight={highlight} />}
    </section>
  );
}

function AppText({ ocr, view, onHoverLine, highlight }: { ocr: PageOcr; view: PageView; onHoverLine: (l: OcrLine | null) => void; highlight?: string }): React.JSX.Element {
  const rerun = (): void => void window.msync.runOcr(view.notebookUuid, view.pageUuid, true);
  if (ocr.status === 'unavailable') return <p className="muted small">{ocr.error}</p>;
  if (ocr.status === 'none')
    return (
      <p className="small">
        Not recognized yet.{' '}
        <button className="link" onClick={() => void window.msync.runOcr(view.notebookUuid, view.pageUuid, false)}>
          Recognize this page
        </button>
      </p>
    );
  const busy = ocr.status === 'queued' || ocr.status === 'running';
  return (
    <>
      {busy && (
        <p className="small busy-line">
          <span className="spinner" aria-hidden /> {ocr.status === 'running' ? 'Recognizing…' : 'Waiting in line…'}
        </p>
      )}
      {ocr.status === 'error' && <p className="warn-text small">Recognition failed: {ocr.error}</p>}
      {ocr.lines.length > 0 ? (
        <div className={`ocr-lines ${busy ? 'dim' : ''}`} onMouseLeave={() => onHoverLine(null)}>
          {ocr.lines.map((l, i) => (
            <div
              key={i}
              className={`ocr-line ${l.confidence < 0.6 ? 'unsure' : ''} ${l.typed ? 'typed' : ''}`}
              onMouseEnter={() => onHoverLine(l)}
              title={l.typed ? 'Typed text box' : `Confidence ${Math.round(l.confidence * 100)}%`}
            >
              <Highlighted text={l.text} query={highlight} />
            </div>
          ))}
        </div>
      ) : (
        !busy && ocr.status === 'ok' && <p className="muted small">No handwriting found on this page.</p>
      )}
      {ocr.status !== 'queued' && ocr.status !== 'running' && (
        <p className="muted small ocr-meta">
          {MODEL_LABEL[ocr.model ?? ''] ?? ocr.model}
          {ocr.ms != null && ` · ${(ocr.ms / 1000).toFixed(1)} s`}
          {ocr.stale && ' · page changed since'} ·{' '}
          <button className="link small" onClick={rerun}>
            Re-run
          </button>
        </p>
      )}
    </>
  );
}
