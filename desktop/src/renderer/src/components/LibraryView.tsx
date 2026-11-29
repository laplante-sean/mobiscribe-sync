import { useMemo } from 'react';
import { blobUrl, type LibrarySnapshot, type NotebookSummary } from '../../../shared/types';
import { fmtDate } from '../useMsync';

export type FolderFilter = { kind: 'all' } | { kind: 'folder'; path: string } | { kind: 'trash' } | { kind: 'removed' };

const live = (n: NotebookSummary): boolean => !n.inTrash && !n.removed;

export function Sidebar(props: { lib: LibrarySnapshot; filter: FolderFilter; onFilter: (f: FolderFilter) => void }): React.JSX.Element {
  const { lib, filter, onFilter } = props;
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of lib.notebooks) if (live(n)) m.set(n.folderPath, (m.get(n.folderPath) ?? 0) + 1);
    return m;
  }, [lib]);
  const trash = lib.notebooks.filter((n) => n.inTrash && !n.removed).length;
  const removed = lib.notebooks.filter((n) => n.removed).length;
  // Folders that have notebooks, plus empty user folders; root first.
  const folders = lib.folders.filter((f) => f.path !== '/').sort((a, b) => a.path.localeCompare(b.path));
  const item = (key: string, label: string, n: number | undefined, f: FolderFilter, active: boolean, depth = 0): React.JSX.Element => (
    <li key={key}>
      <button className={`side-item ${active ? 'active' : ''}`} style={{ paddingLeft: 12 + depth * 14 }} onClick={() => onFilter(f)}>
        <span className="side-label">{label}</span>
        {n ? <span className="side-count">{n}</span> : null}
      </button>
    </li>
  );
  return (
    <nav className="sidebar">
      <ul>
        {item('all', 'All notebooks', lib.notebooks.filter(live).length, { kind: 'all' }, filter.kind === 'all')}
        {item('root', 'Unfiled', counts.get('/'), { kind: 'folder', path: '/' }, filter.kind === 'folder' && filter.path === '/')}
      </ul>
      {folders.length > 0 && <div className="side-head">Folders</div>}
      <ul>
        {folders.map((f) =>
          item(f.path, f.name, counts.get(f.path), { kind: 'folder', path: f.path }, filter.kind === 'folder' && filter.path === f.path, f.path.split('/').length - 3),
        )}
      </ul>
      {(trash > 0 || removed > 0) && <div className="side-head">Elsewhere</div>}
      <ul>
        {trash > 0 && item('trash', 'Tablet trash', trash, { kind: 'trash' }, filter.kind === 'trash')}
        {removed > 0 && item('removed', 'Removed from tablet', removed, { kind: 'removed' }, filter.kind === 'removed')}
      </ul>
    </nav>
  );
}

export function filterNotebooks(lib: LibrarySnapshot, f: FolderFilter): NotebookSummary[] {
  switch (f.kind) {
    case 'all':
      return lib.notebooks.filter(live);
    case 'folder':
      return lib.notebooks.filter((n) => live(n) && n.folderPath === f.path);
    case 'trash':
      return lib.notebooks.filter((n) => n.inTrash && !n.removed);
    case 'removed':
      return lib.notebooks.filter((n) => n.removed);
  }
}

export function NotebookGrid(props: { lib: LibrarySnapshot; notebooks: NotebookSummary[]; onOpen: (n: NotebookSummary) => void }): React.JSX.Element {
  const lastRun = props.lib.lastRun?.status === 'ok' ? props.lib.lastRun.id : null;
  if (props.notebooks.length === 0) return <p className="muted center">Nothing here.</p>;
  return (
    <div className="nb-grid">
      {props.notebooks.map((n) => {
        const badge = lastRun && n.lastChangedRun === lastRun ? (n.firstSeenRun === lastRun ? 'New' : 'Updated') : null;
        return (
          <button key={n.uuid} className="nb-card" onClick={() => props.onOpen(n)} title={n.title}>
            <div className={`nb-cover ${n.landscape ? 'land' : ''}`}>
              {n.coverSha256 ? <img src={blobUrl(n.coverSha256)} alt="" loading="lazy" draggable={false} /> : <span className="muted">No preview</span>}
              {badge && <span className={`badge badge-${badge.toLowerCase()}`}>{badge}</span>}
            </div>
            <div className="nb-title">{n.title}</div>
            <div className="nb-meta">
              {n.pageCount} {n.pageCount === 1 ? 'page' : 'pages'} · {fmtDate(n.modified ?? n.created)}
            </div>
          </button>
        );
      })}
    </div>
  );
}
