import { useEffect, useState } from 'react';
import { blobUrl, type NotebookSummary, type PageSummary } from '../../../shared/types';
import { fmtBytes, fmtDate } from '../useMsync';
import { PageViewer } from './PageViewer';
import { ExportDialog } from './ExportDialog';
import { IssueDialog } from './IssueDialog';

/** One notebook: page grid (tablet previews as thumbnails), or the page viewer. */
export function NotebookView(props: {
  notebook: NotebookSummary;
  onBack: () => void;
  initialPage?: number;
  highlight?: string; // search query to highlight on pages
  onBackToResults?: () => void;
}): React.JSX.Element {
  const nb = props.notebook;
  const [pages, setPages] = useState<PageSummary[] | null>(null);
  const [open, setOpen] = useState<number | null>(props.initialPage ?? null);
  const [exporting, setExporting] = useState(false);
  const [issuing, setIssuing] = useState(false);
  useEffect(() => {
    void window.msync.getPages(nb.uuid).then(setPages);
  }, [nb.uuid, nb.lastChangedRun]);

  const page = open !== null ? pages?.[open] : null;
  if (page && pages) {
    return (
      <PageViewer
        notebook={nb}
        notebookUuid={nb.uuid}
        pageUuid={page.uuid}
        highlight={props.highlight}
        onBackToResults={props.onBackToResults}
        onNavigate={(i) => setOpen(Math.max(0, Math.min(pages.length - 1, i)))}
        onClose={() => setOpen(null)}
      />
    );
  }
  return (
    <div className="nb-view">
      <div className="nb-head">
        <button className="link" onClick={props.onBack}>
          ← Library
        </button>
        <div className="nb-title-row">
          <h1>{nb.title}</h1>
          <button className="secondary" onClick={() => setExporting(true)} disabled={!pages?.length} data-testid="nb-export">
            Export…
          </button>
          <button className="secondary" onClick={() => setIssuing(true)} disabled={!pages?.length} data-testid="nb-issue">
            New issue…
          </button>
        </div>
        <span className="muted small">
          {nb.folderPath} · {nb.pageCount} pages · {fmtBytes(nb.size)} · created {fmtDate(nb.created)} · modified {fmtDate(nb.modified)}
          {nb.removed ? ' · removed from tablet' : nb.inTrash ? ' · in tablet trash' : ''}
        </span>
      </div>
      {!pages ? (
        <p className="muted center">Loading…</p>
      ) : (
        <div className="page-grid">
          {pages.map((p, i) => (
            <button key={p.uuid} className={`page-thumb ${p.landscape ? 'land' : ''}`} onClick={() => setOpen(i)}>
              {p.previewSha256 ? <img src={blobUrl(p.previewSha256)} alt={`Page ${i + 1}`} loading="lazy" draggable={false} /> : <span className="muted">No preview</span>}
              <span className="page-num">{i + 1}</span>
              {p.bookmarked && (
                <span className="page-flag" title="Bookmarked">
                  ★
                </span>
              )}
              {p.memo && (
                <span className="page-memo" title={p.memo}>
                  {p.memo}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {exporting && <ExportDialog notebook={nb} onClose={() => setExporting(false)} />}
      {issuing && <IssueDialog notebook={nb} onClose={() => setIssuing(false)} />}
    </div>
  );
}
