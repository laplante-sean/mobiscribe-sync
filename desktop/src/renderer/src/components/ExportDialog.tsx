import { useEffect, useMemo, useState } from 'react';
import { parsePageRange } from '../../../shared/range';
import type { ExportPrefs, ExportProgress, ExportResult, NotebookSummary, TextSource } from '../../../shared/types';

type Which = 'all' | 'current' | 'custom';

/** Export a notebook (or some pages) to PDF / PNG. `currentPage` is 0-based when opened from the viewer. */
export function ExportDialog(props: { notebook: NotebookSummary; currentPage?: number; onClose: () => void }): React.JSX.Element {
  const { notebook: nb, currentPage, onClose } = props;
  const [prefs, setPrefs] = useState<ExportPrefs | null>(null);
  const [textSource, setTextSource] = useState<TextSource>('device');
  const [which, setWhich] = useState<Which>(currentPage !== undefined ? 'current' : 'all');
  const [custom, setCustom] = useState(currentPage !== undefined ? String(currentPage + 1) : `1-${nb.pageCount}`);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);

  useEffect(() => {
    void window.msync.getSettings().then((s) => {
      setPrefs(s.exportPrefs);
      setTextSource(s.textSource); // default transcription; can be changed per export
    });
    return window.msync.onExportProgress(setProgress);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, onClose]);

  const range = which === 'all' ? '' : which === 'current' ? String((currentPage ?? 0) + 1) : custom;
  const check = useMemo(() => {
    try {
      return { count: parsePageRange(range, nb.pageCount).length, error: null };
    } catch (e) {
      return { count: 0, error: (e as Error).message };
    }
  }, [range, nb.pageCount]);

  const set = <K extends keyof ExportPrefs>(k: K, v: ExportPrefs[K]): void => setPrefs((p) => (p ? { ...p, [k]: v } : p));

  const run = async (): Promise<void> => {
    if (!prefs || check.error) return;
    setBusy(true);
    setResult(null);
    setProgress(null);
    try {
      const r = await window.msync.exportPages({ ...prefs, notebookUuid: nb.uuid, range, textSource });
      setResult(r.cancelled ? null : r);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal card" role="dialog" aria-label="Export" data-testid="export-dialog">
        <div className="card-head">
          <h2>Export “{nb.title}”</h2>
          <button className="link" onClick={onClose} disabled={busy}>
            Close
          </button>
        </div>
        {!prefs ? null : (
          <>
            <div className="field">
              <span>Format</span>
              <Seg
                value={prefs.format}
                onChange={(v) => set('format', v)}
                options={[
                  ['pdf', 'PDF'],
                  ['png', 'PNG images'],
                  ['md', 'Markdown'],
                  ['docx', 'Word'],
                ]}
              />
            </div>
            <div className="field">
              <span>Pages</span>
              <label className="check">
                <input type="radio" checked={which === 'all'} onChange={() => setWhich('all')} /> All {nb.pageCount} pages
              </label>
              {currentPage !== undefined && (
                <label className="check">
                  <input type="radio" checked={which === 'current'} onChange={() => setWhich('current')} /> This page ({currentPage + 1})
                </label>
              )}
              <label className="check">
                <input type="radio" checked={which === 'custom'} onChange={() => setWhich('custom')} /> Pages
                <input
                  className="range-input"
                  value={custom}
                  onFocus={() => setWhich('custom')}
                  onChange={(e) => setCustom(e.target.value)}
                  placeholder="e.g. 1-3, 5"
                  spellCheck={false}
                />
              </label>
              {check.error && <span className="warn-text small">{check.error}</span>}
            </div>
            {prefs.format === 'pdf' && (
              <label className="check">
                <input type="checkbox" checked={prefs.searchable} onChange={(e) => set('searchable', e.target.checked)} />
                Searchable: add an invisible text layer (search and copy in any PDF viewer)
              </label>
            )}
            {(prefs.format === 'md' || prefs.format === 'docx' || (prefs.format === 'pdf' && prefs.searchable)) && (
              <div className="field">
                <span>Text from</span>
                <Seg
                  value={textSource}
                  onChange={setTextSource}
                  options={[
                    ['device', 'MobiScribe'],
                    ['app', 'This app'],
                  ]}
                />
                <span className="small">
                  {textSource === 'device'
                    ? "The tablet's own handwriting conversion. Default set in Settings."
                    : "This app's recognition. Pages not recognized yet are recognized first. Default set in Settings."}
                </span>
              </div>
            )}
            {(prefs.format === 'md' || prefs.format === 'docx') && (
              <label className="check">
                <input type="checkbox" checked={prefs.includeImages} onChange={(e) => set('includeImages', e.target.checked)} />
                Include a picture of each page{prefs.format === 'md' ? ' (saved in a folder next to the .md file)' : ''}
              </label>
            )}
            {prefs.format === 'md' || prefs.format === 'docx' ? null : prefs.format === 'pdf' ? (
              <div className="field">
                <span>Paper</span>
                <Seg
                  value={prefs.paper}
                  onChange={(v) => set('paper', v)}
                  options={[
                    ['tablet', 'Tablet size'],
                    ['letter', 'Letter'],
                    ['a4', 'A4'],
                  ]}
                />
                <span className="small">
                  {prefs.paper === 'tablet' ? 'Exactly the tablet page (4.68 × 6.24 in). Ink stays vector at any zoom.' : 'Each page fitted onto the paper with a margin, ready to print.'}
                </span>
              </div>
            ) : (
              <div className="field">
                <span>Resolution</span>
                <Seg
                  value={String(prefs.scale) as '1' | '2' | '3'}
                  onChange={(v) => set('scale', Number(v) as 1 | 2 | 3)}
                  options={[
                    ['1', '1× (tablet)'],
                    ['2', '2×'],
                    ['3', '3×'],
                  ]}
                />
                <span className="small">
                  {nb.landscape ? `${1872 * prefs.scale} × ${1404 * prefs.scale}` : `${1404 * prefs.scale} × ${1872 * prefs.scale}`} pixels per page, one file per page.
                </span>
              </div>
            )}
            {(prefs.format === 'pdf' || prefs.format === 'png' || prefs.includeImages) && (
              <label className="check">
                <input type="checkbox" checked={prefs.background} onChange={(e) => set('background', e.target.checked)} />
                Include page backgrounds (lines, grids, covers)
              </label>
            )}

            {busy && progress && (
              <div className="export-progress">
                <progress max={progress.total || 1} value={progress.done} />
                <span className="small">{progress.message}</span>
              </div>
            )}
            {result && (
              <div className={`export-result ${result.ok ? 'ok-text' : 'warn-text'}`}>
                {result.ok ? (
                  <>
                    <span>
                      Exported {result.paths.length === 1 ? fileName(result.paths[0]!) : `${result.paths.length} files`}.
                    </span>
                    <button className="link" onClick={() => void window.msync.revealFile(result.paths[0]!)}>
                      Show in folder
                    </button>
                  </>
                ) : (
                  <span>Export failed: {result.error}</span>
                )}
              </div>
            )}
            <div className="row end">
              <button className="secondary" onClick={onClose} disabled={busy}>
                {result?.ok ? 'Done' : 'Cancel'}
              </button>
              <button onClick={() => void run()} disabled={busy || !!check.error} data-testid="export-run">
                {busy ? 'Exporting…' : `Export ${check.count || ''} ${check.count === 1 ? 'page' : 'pages'}…`}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const fileName = (p: string): string => p.split(/[\\/]/).pop() ?? p;

export function Seg<T extends string>(props: { value: T; onChange: (v: T) => void; options: [T, string][] }): React.JSX.Element {
  return (
    <div className="segmented" role="radiogroup">
      {props.options.map(([v, label]) => (
        <button key={v} role="radio" aria-checked={props.value === v} className={props.value === v ? 'on' : ''} onClick={() => props.onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}
