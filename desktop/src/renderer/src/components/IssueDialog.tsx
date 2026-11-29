import { useEffect, useMemo, useRef, useState } from 'react';
import { parsePageRange } from '../../../shared/range';
import { cleanDestination, DEFAULT_BASE, HOST_NAME } from '../../../shared/issue';
import type { ExportProgress, IssueDestination, IssueHost, IssueOpenResult, NotebookSummary, Settings, TextSource } from '../../../shared/types';
import { Seg } from './ExportDialog';

type Which = 'all' | 'current' | 'custom';
const COMBINE_MAX = 6; // keep in sync with main/issue.ts

/**
 * Send pages to GitHub / GitLab / Gitea as a new issue. Browser hand-off: the app never connects to the server.
 * It fills in the "New issue" page in the user's browser and puts the page picture on the clipboard.
 */
export function IssueDialog(props: { notebook: NotebookSummary; currentPage?: number; onClose: () => void }): React.JSX.Element {
  const { notebook: nb, currentPage, onClose } = props;
  const [settings, setSettings] = useState<Settings | null>(null);
  const [which, setWhich] = useState<Which>(currentPage !== undefined ? 'current' : 'all');
  const [custom, setCustom] = useState(currentPage !== undefined ? String(currentPage + 1) : `1-${nb.pageCount}`);
  const [textSource, setTextSource] = useState<TextSource>('device');
  const [destId, setDestId] = useState<string>('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [edited, setEdited] = useState(false);
  const [image, setImage] = useState(true);
  const [background, setBackground] = useState(true);
  const [remember, setRemember] = useState(true);
  const [adding, setAdding] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<IssueOpenResult | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const folderDefault = useRef<string | null>(null);

  useEffect(() => {
    void window.msync.getSettings().then((s) => {
      setSettings(s);
      setTextSource(s.textSource);
      setBackground(s.exportPrefs.background);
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
      return { idx: parsePageRange(range, nb.pageCount), error: null };
    } catch (e) {
      return { idx: [] as number[], error: (e as Error).message };
    }
  }, [range, nb.pageCount]);
  const req = { notebookUuid: nb.uuid, range, textSource };

  const draft = async (): Promise<void> => {
    if (check.error) return;
    setDrafting(true);
    setProgress(null);
    setError(null);
    try {
      const d = await window.msync.draftIssue(req);
      if (!d.ok) return setError(d.error ?? "Couldn't read the pages.");
      setTitle(d.title);
      setBody(d.body);
      setEdited(false);
      folderDefault.current = d.destinationId;
      setRemember(!d.destinationId); // first send from this folder: offer to make it the default
      setDestId((cur) => cur || d.destinationId || settings?.issueDestinations[0]?.id || '');
    } finally {
      setDrafting(false);
    }
  };
  // Re-compose when the pages or the transcription change (unless the text was edited by hand).
  useEffect(() => {
    if (!settings || edited) return;
    const t = setTimeout(() => void draft(), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings, range, textSource]);

  const dests = settings?.issueDestinations ?? [];
  const dest = dests.find((d) => d.id === destId) ?? null;
  useEffect(() => {
    if (settings && !dests.length) setAdding(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);
  const folderName = nb.folderPath === '/' ? 'Notebooks (top level)' : nb.folderPath.replace(/^\/|\/$/g, '');
  const changesDefault = !!dest && folderDefault.current !== dest.id;

  const open = async (): Promise<void> => {
    if (!dest || check.error) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await window.msync.openIssue({ ...req, destinationId: dest.id, title, body, image, background, rememberFolder: remember && changesDefault });
      if (!r.ok) setError(r.error ?? "Couldn't open the issue page.");
      else {
        setResult(r);
        if (remember && changesDefault) folderDefault.current = dest.id;
      }
    } finally {
      setBusy(false);
    }
  };
  const copyImage = async (page: number | 'all', label: string): Promise<void> => {
    const ok = await window.msync.copyIssueImage({ ...req, background, page });
    setCopied(ok ? label : "Couldn't copy the picture.");
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal card issue-dialog" role="dialog" aria-label="Send to issue tracker" data-testid="issue-dialog">
        <div className="card-head">
          <h2>New issue from “{nb.title}”</h2>
          <button className="link" onClick={onClose} disabled={busy}>
            Close
          </button>
        </div>
        <p className="small muted">
          Opens a filled-in <b>New issue</b> page in your browser. You check it and press <b>Submit</b> there. MobiScribe Sync
          itself never connects to the server.
        </p>

        <div className="field">
          <span>Send to</span>
          {dests.length > 0 && (
            <div className="row">
              <select value={destId} onChange={(e) => setDestId(e.target.value)} data-testid="issue-dest">
                {dests.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} · {HOST_NAME[d.host]}
                  </option>
                ))}
              </select>
              {!adding && (
                <button className="link small" onClick={() => setAdding(true)}>
                  Add…
                </button>
              )}
            </div>
          )}
          {adding && (
            <DestinationForm
              onCancel={dests.length ? () => setAdding(false) : undefined}
              onSave={async (d) => {
                const s = await window.msync.setSettings({ issueDestinations: [...dests, d] });
                setSettings(s);
                setDestId(d.id);
                setAdding(false);
              }}
            />
          )}
          {dest && changesDefault && (
            <label className="check">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              Use {dest.name} for notebooks in <b>{folderName}</b> from now on
            </label>
          )}
        </div>

        <div className="field">
          <span>Pages</span>
          <label className="check">
            <input type="radio" checked={which === 'all'} onChange={() => setWhich('all')} /> Whole notebook ({nb.pageCount} pages)
          </label>
          {currentPage !== undefined && (
            <label className="check">
              <input type="radio" checked={which === 'current'} onChange={() => setWhich('current')} /> This page ({currentPage + 1})
            </label>
          )}
          <label className="check">
            <input type="radio" checked={which === 'custom'} onChange={() => setWhich('custom')} /> Pages
            <input className="range-input" value={custom} onFocus={() => setWhich('custom')} onChange={(e) => setCustom(e.target.value)} placeholder="e.g. 1-3, 5" spellCheck={false} />
          </label>
          {check.error && <span className="warn-text small">{check.error}</span>}
        </div>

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
        </div>

        <label className="field">
          <span>Title</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} data-testid="issue-title" />
        </label>
        <label className="field">
          <span>
            Description{' '}
            {edited && (
              <button className="link small" onClick={(e) => (e.preventDefault(), void draft())}>
                Reset from pages
              </button>
            )}
          </span>
          <textarea className="issue-body" value={body} onChange={(e) => (setBody(e.target.value), setEdited(true))} rows={9} spellCheck={false} data-testid="issue-body" />
        </label>
        {drafting && progress && progress.total > 0 && <span className="small busy-line">{progress.message}</span>}

        <label className="check">
          <input type="checkbox" checked={image} onChange={(e) => setImage(e.target.checked)} />
          Copy {check.idx.length > 1 && check.idx.length <= COMBINE_MAX ? 'a picture of the pages' : 'a picture of the page'} to the clipboard, to paste into the issue
        </label>
        {image && (
          <label className="check">
            <input type="checkbox" checked={background} onChange={(e) => setBackground(e.target.checked)} />
            Include page backgrounds (lines, grids)
          </label>
        )}
        {image && check.idx.length > COMBINE_MAX && (
          <span className="small">More than {COMBINE_MAX} pages: the first page is copied. Copy the others one at a time after opening.</span>
        )}

        {error && <p className="small warn-text">{error}</p>}
        {result && (
          <div className="issue-result" data-testid="issue-result">
            <p className="small ok-text">
              Opened {dest ? HOST_NAME[dest.host] : 'the issue page'} in your browser.{' '}
              {result.image
                ? `The ${result.image === 'all' && check.idx.length > 1 ? 'pages are' : 'page is'} on your clipboard: click in the description and press Ctrl+V.`
                : !result.bodyInUrl
                  ? 'The text was too long to fill in, so it is on your clipboard: click in the description and press Ctrl+V.'
                  : ''}
            </p>
            {!result.bodyInUrl && result.image && (
              <p className="small warn-text">The text was too long to fill in. Paste the picture first, then copy the text below and paste it too.</p>
            )}
            <div className="row wrap">
              {!result.bodyInUrl && (
                <button className="secondary small-btn" onClick={() => void window.msync.copyIssueText(body).then(() => setCopied('Text copied.'))}>
                  Copy text
                </button>
              )}
              {check.idx.length > 1 && check.idx.length <= COMBINE_MAX && (
                <button className="secondary small-btn" onClick={() => void copyImage('all', 'Pages copied.')}>
                  Copy picture of all pages
                </button>
              )}
              {(check.idx.length === 1 || check.idx.length > COMBINE_MAX) &&
                check.idx.slice(0, 30).map((i) => (
                  <button key={i} className="secondary small-btn" onClick={() => void copyImage(i, `Page ${i + 1} copied.`)}>
                    Copy page {i + 1}
                  </button>
                ))}
            </div>
            {copied && <p className="small muted">{copied}</p>}
          </div>
        )}

        <div className="row end">
          <button className="secondary" onClick={onClose} disabled={busy}>
            {result ? 'Done' : 'Cancel'}
          </button>
          <button onClick={() => void open()} disabled={busy || drafting || !dest || !!check.error || !title.trim()} data-testid="issue-open">
            {busy ? 'Opening…' : drafting ? 'Reading pages…' : `Open in ${dest ? HOST_NAME[dest.host] : 'browser'}`}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Add a GitHub / GitLab / Gitea repository. */
export function DestinationForm(props: { onSave: (d: IssueDestination) => void | Promise<void>; onCancel?: () => void }): React.JSX.Element {
  const [host, setHost] = useState<IssueHost>('github');
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE.github);
  const [project, setProject] = useState('');
  const [name, setName] = useState('');
  const [labels, setLabels] = useState('');
  const [error, setError] = useState<string | null>(null);
  const pickHost = (h: IssueHost): void => {
    setHost(h);
    if (!baseUrl || Object.values(DEFAULT_BASE).includes(baseUrl)) setBaseUrl(DEFAULT_BASE[h]);
  };
  const save = (): void => {
    try {
      void props.onSave(cleanDestination({ host, baseUrl, project, name, labels }));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="dest-form" data-testid="dest-form">
      <Seg
        value={host}
        onChange={pickHost}
        options={[
          ['github', 'GitHub'],
          ['gitlab', 'GitLab'],
          ['gitea', 'Gitea'],
        ]}
      />
      <label>
        <span>Server</span>
        <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={host === 'gitea' ? 'https://gitea.example.com' : DEFAULT_BASE[host]} spellCheck={false} />
      </label>
      <label>
        <span>{host === 'gitlab' ? 'Project' : 'Repository'}</span>
        <input value={project} onChange={(e) => setProject(e.target.value)} placeholder={host === 'gitlab' ? 'group/project' : 'owner/repo'} spellCheck={false} data-testid="dest-project" />
      </label>
      <label>
        <span>Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Optional, e.g. Work meetings" />
      </label>
      {host !== 'gitea' && (
        <label>
          <span>Labels</span>
          <input value={labels} onChange={(e) => setLabels(e.target.value)} placeholder="Optional, comma-separated" />
        </label>
      )}
      {error && <span className="small warn-text">{error}</span>}
      <div className="row end">
        {props.onCancel && (
          <button className="link small" onClick={props.onCancel}>
            Cancel
          </button>
        )}
        <button className="small-btn" onClick={save} data-testid="dest-save">
          Save
        </button>
      </div>
    </div>
  );
}

/** Settings: list / remove destinations, add new ones. */
export function DestinationSettings(props: { settings: Settings; onChange: (s: Settings) => void }): React.JSX.Element {
  const [adding, setAdding] = useState(false);
  const { issueDestinations: dests, issueFolders } = props.settings;
  const foldersFor = (id: string): string[] => Object.entries(issueFolders).filter(([, v]) => v === id).map(([k]) => (k === '/' ? 'top level' : k.replace(/^\/|\/$/g, '')));
  return (
    <div className="field">
      <span>Issue trackers</span>
      <span className="small">
        Where <b>New issue</b> sends notes (GitHub, GitLab, Gitea). Your browser opens the issue page; this app doesn't connect.
      </span>
      {dests.length > 0 && (
        <ul className="usb-list">
          {dests.map((d) => (
            <li key={d.id}>
              <span>
                <b>{d.name}</b>{' '}
                <span className="muted">
                  · {HOST_NAME[d.host]} · {d.baseUrl.replace(/^https?:\/\//, '')}/{d.project}
                  {foldersFor(d.id).length ? ` · default for ${foldersFor(d.id).join(', ')}` : ''}
                </span>
              </span>
              <button
                className="link small"
                onClick={() => void window.msync.setSettings({ issueDestinations: dests.filter((x) => x.id !== d.id) }).then(props.onChange)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <DestinationForm
          onCancel={() => setAdding(false)}
          onSave={async (d) => {
            props.onChange(await window.msync.setSettings({ issueDestinations: [...dests, d] }));
            setAdding(false);
          }}
        />
      ) : (
        <div className="row">
          <button className="secondary small-btn" onClick={() => setAdding(true)}>
            Add issue tracker…
          </button>
        </div>
      )}
    </div>
  );
}
