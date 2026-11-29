import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LogEntry, SyncRun } from '../../../shared/types';
import { fmtAgo, fmtBytes } from '../useMsync';

export type DrawerTab = 'log' | 'history';

const MIN_H = 140;
const loadHeight = (): number => {
  const v = Number(localStorage.getItem('msync.drawerHeight'));
  return Number.isFinite(v) && v >= MIN_H ? v : 300;
};

/** A panel pinned above the footer that slides up: the live log and the sync history. Drag its top edge to resize. */
export function BottomDrawer(props: { tab: DrawerTab | null; onTab: (t: DrawerTab) => void; onClose: () => void }): React.JSX.Element {
  const open = props.tab !== null;
  const [shown, setShown] = useState<DrawerTab>(props.tab ?? 'log'); // keep the content while sliding closed
  const [height, setHeight] = useState(loadHeight);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (props.tab) setShown(props.tab);
  }, [props.tab]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !document.querySelector('.modal-backdrop')) props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, props]);

  const startDrag = (e: React.PointerEvent): void => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    setDragging(true);
    const max = (): number => window.innerHeight - 140;
    const move = (ev: PointerEvent): void => setHeight(Math.max(MIN_H, Math.min(max(), startH + startY - ev.clientY)));
    const up = (ev: PointerEvent): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDragging(false);
      localStorage.setItem('msync.drawerHeight', String(Math.max(MIN_H, Math.min(max(), startH + startY - ev.clientY))));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <div
      className={`drawer ${open ? 'open' : ''} ${dragging ? 'dragging' : ''}`}
      style={{ height: open ? height : 0 }}
      aria-hidden={!open}
      data-testid="drawer"
    >
      <div className="drawer-grip" onPointerDown={startDrag} title="Drag to resize" />
      <div className="drawer-head">
        <div className="drawer-tabs" role="tablist">
          {(
            [
              ['log', 'Log'],
              ['history', 'Sync history'],
            ] as const
          ).map(([t, label]) => (
            <button key={t} role="tab" aria-selected={shown === t} className={shown === t ? 'on' : ''} onClick={() => props.onTab(t)}>
              {label}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <button className="icon-btn" onClick={props.onClose} title="Close (Esc)" aria-label="Close panel">
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
            <path d="M3 5l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <div className="drawer-body">{shown === 'log' ? <LogView active={open} /> : <HistoryTable active={open} />}</div>
    </div>
  );
}

const time = (t: number): string => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

/** Live log: newest at the bottom; follows new entries unless you've scrolled up. */
function LogView({ active }: { active: boolean }): React.JSX.Element {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [details, setDetails] = useState(() => localStorage.getItem('msync.logDetails') === '1');
  const [filter, setFilter] = useState('');
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);

  useEffect(() => {
    let alive = true;
    void window.msync.getLog().then((e) => alive && setEntries(e));
    const off = window.msync.onLog((batch) =>
      setEntries((cur) => {
        const last = cur.length ? cur[cur.length - 1]!.id : 0; // getLog may already include this batch
        return [...cur, ...batch.filter((e) => e.id > last)].slice(-3000);
      }),
    );
    return () => {
      alive = false;
      off();
    };
  }, []);

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return entries.filter((e) => (details || e.level !== 'debug') && (!f || e.msg.toLowerCase().includes(f) || e.scope.includes(f))).slice(-1500);
  }, [entries, details, filter]);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [shown, active]);

  return (
    <div className="logview">
      <div className="log-tools">
        <input className="log-filter" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false} />
        <label className="check small">
          <input
            type="checkbox"
            checked={details}
            onChange={(e) => {
              setDetails(e.target.checked);
              localStorage.setItem('msync.logDetails', e.target.checked ? '1' : '0');
            }}
          />
          Details
        </label>
        <span className="spacer" />
        <button
          className="link small"
          onClick={() =>
            void window.msync.copyLog().then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? 'Copied ✓' : 'Copy'}
        </button>
        <button className="link small" onClick={() => void window.msync.revealLogFile()}>
          Log file
        </button>
        <button className="link small" onClick={() => void window.msync.clearLog().then(() => setEntries([]))}>
          Clear
        </button>
      </div>
      <div
        className="log-lines"
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        data-testid="log-lines"
      >
        {shown.length === 0 ? (
          <p className="muted small log-empty">{entries.length ? 'Nothing matches.' : 'Nothing logged yet.'}</p>
        ) : (
          shown.map((e) => (
            <div key={e.id} className={`log-line lvl-${e.level}`}>
              <span className="log-time">{time(e.t)}</span>
              <span className="log-scope">{e.scope}</span>
              <span className="log-msg">{e.msg}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

const SOURCE: Record<SyncRun['source'], string> = { usb: 'USB (adb)', sdcard: 'SD card', bluetooth: 'Bluetooth', usbstorage: 'USB storage' };

/** Sync history, refreshed after every sync or import. */
function HistoryTable({ active }: { active: boolean }): React.JSX.Element {
  const [runs, setRuns] = useState<SyncRun[] | null>(null);
  useEffect(() => {
    if (!active) return;
    const load = (): void => void window.msync.getRuns().then(setRuns);
    load();
    const off1 = window.msync.onLibraryChanged(load);
    const off2 = window.msync.onSyncProgress((p) => (p.stage === 'done' || p.stage === 'error' || p.stage === 'cancelled') && load());
    return () => {
      off1();
      off2();
    };
  }, [active]);
  if (!runs) return <p className="muted small log-empty">Loading…</p>;
  if (!runs.length) return <p className="muted small log-empty">No syncs yet.</p>;
  return (
    <table className="runs">
      <thead>
        <tr>
          <th>When</th>
          <th>From</th>
          <th>Result</th>
          <th>Changes</th>
          <th>Size</th>
        </tr>
      </thead>
      <tbody>
        {runs.map((r) => (
          <tr key={r.id}>
            <td title={new Date(r.startedAt).toLocaleString()}>{fmtAgo(r.startedAt)}</td>
            <td>{SOURCE[r.source] ?? r.source}</td>
            <td className={r.status === 'ok' ? 'ok-text' : r.status === 'running' ? '' : 'warn-text'} title={r.error ?? ''}>
              {r.status === 'ok' ? 'OK' : r.status === 'running' ? 'Running' : r.status === 'cancelled' ? 'Cancelled' : `Failed: ${r.error ?? ''}`}
            </td>
            <td>
              {r.status === 'ok'
                ? [r.notebooksNew && `${r.notebooksNew} new`, r.notebooksUpdated && `${r.notebooksUpdated} updated`, r.notebooksRemoved && `${r.notebooksRemoved} removed`]
                    .filter(Boolean)
                    .join(', ') || 'No changes'
                : '—'}
            </td>
            <td>{r.backupBytes ? fmtBytes(r.backupBytes) : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
