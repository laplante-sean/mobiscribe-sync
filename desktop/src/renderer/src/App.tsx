import { useEffect, useRef, useState } from 'react';
import type { AppInfo, DeviceStatus, NotebookSummary, OcrStatus, SearchHit, SearchResults } from '../../shared/types';
import { fmtAgo, useDeviceStatus, useLibrary, useSyncProgress, useUsbStorage, useBluetooth } from './useMsync';
import { TopBar } from './components/TopBar';
import { SyncBar } from './components/SyncBar';
import { filterNotebooks, NotebookGrid, Sidebar, type FolderFilter } from './components/LibraryView';
import { NotebookView } from './components/NotebookView';
import { SettingsPanel } from './components/Panels';
import { BottomDrawer, type DrawerTab } from './components/BottomDrawer';
import { SearchView } from './components/SearchView';
import { ImportDialog } from './components/ImportDialog';

export function App(): React.JSX.Element {
  const device = useDeviceStatus();
  const progress = useSyncProgress();
  const usb = useUsbStorage();
  const bluetooth = useBluetooth();
  const [lib] = useLibrary();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drawer, setDrawer] = useState<DrawerTab | null>(null);
  const toggleDrawer = (t: DrawerTab): void => setDrawer((cur) => (cur === t ? null : t));
  const [importing, setImporting] = useState(false);
  const [filter, setFilter] = useState<FolderFilter>({ kind: 'all' });
  const [open, setOpen] = useState<{ uuid: string; page?: number; highlight?: string; fromSearch?: boolean } | null>(null);
  const setOpenNb = (uuid: string | null): void => setOpen(uuid ? { uuid } : null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResults | null>(null);
  const [searching, setSearching] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const searchSeq = useRef(0);

  useEffect(() => {
    if (device?.state === 'adb-missing') setSettingsOpen(true);
  }, [device?.state]);

  // Debounced search; results replace the library view while the box has text.
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults(null);
      setShowResults(false);
      return;
    }
    setShowResults(true);
    setSearching(true);
    const seq = ++searchSeq.current;
    const t = setTimeout(() => {
      void window.msync.search(q).then((r) => {
        if (seq === searchSeq.current) {
          setResults(r);
          setSearching(false);
        }
      });
    }, 180);
    return () => clearTimeout(t);
  }, [query]);
  // New text (sync / recognition) → refresh visible results.
  useEffect(() => {
    if (!showResults || !query.trim()) return;
    const refresh = (): void => void window.msync.search(query.trim()).then(setResults);
    const off1 = window.msync.onLibraryChanged(refresh);
    const off2 = window.msync.onOcrStatus((s) => !s.running && refresh());
    return () => {
      off1();
      off2();
    };
  }, [showResults, query]);

  const openHit = (h: SearchHit): void => {
    setShowResults(false);
    setOpen({ uuid: h.notebookUuid, page: h.pageIdx ?? undefined, highlight: query.trim(), fromSearch: true });
  };

  const hasNotebooks = !!lib && lib.notebooks.length > 0;
  const nb = open ? lib?.notebooks.find((n) => n.uuid === open.uuid) ?? null : null;

  return (
    <div className="app">
      <TopBar
        device={device}
        progress={progress}
        onSettings={() => setSettingsOpen((v) => !v)}
        onImport={() => setImporting(true)}
        usb={usb}
        query={query}
        onQuery={setQuery}
        onSearchFocus={() => query.trim() && setShowResults(true)}
        canSearch={hasNotebooks}
      />
      <SyncBar progress={progress} bluetooth={bluetooth} />
      <div className={`body ${hasNotebooks ? 'with-sidebar' : ''}`}>
        {hasNotebooks && lib && (
          <Sidebar
            lib={lib}
            filter={filter}
            onFilter={(f) => {
              setFilter(f);
              setOpenNb(null);
            }}
          />
        )}
        <main className="content">
          {!lib ? null : !hasNotebooks ? (
            <EmptyState device={device} />
          ) : showResults ? (
            <SearchView results={results} busy={searching} onOpen={openHit} />
          ) : nb && open ? (
            <NotebookView
              key={`${nb.uuid}/${open.page ?? ''}/${open.highlight ?? ''}`}
              notebook={nb}
              initialPage={open.page}
              highlight={open.highlight}
              onBackToResults={open.fromSearch ? () => setShowResults(true) : undefined}
              onBack={() => setOpenNb(null)}
            />
          ) : (
            <NotebookGrid lib={lib} notebooks={filterNotebooks(lib, filter)} onOpen={(n: NotebookSummary) => setOpenNb(n.uuid)} />
          )}
        </main>
      </div>
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
      {settingsOpen && <SettingsPanel device={device} onClose={() => setSettingsOpen(false)} />}
      <div className="dock">
        <BottomDrawer tab={drawer} onTab={setDrawer} onClose={() => setDrawer(null)} />
        <Footer lastRun={lib?.lastRun?.finishedAt ?? null} drawer={drawer} onToggle={toggleDrawer} />
      </div>
    </div>
  );
}

function EmptyState({ device }: { device: DeviceStatus | null }): React.JSX.Element {
  return (
    <section className="empty">
      <h1>No notebooks yet</h1>
      <p>
        Plug the MobiScribe in over USB and press <b>Sync</b>. Every nNote notebook is copied here over the cable, with no Wi-Fi
        or cloud involved. You don't need to touch the tablet. No USB? Use <b>Import</b> for an SD card or Bluetooth.
      </p>
      <DeviceHelp device={device} />
    </section>
  );
}

function DeviceHelp({ device }: { device: DeviceStatus | null }): React.JSX.Element | null {
  if (!device) return null;
  if (device.state === 'connected') {
    return (
      <dl className="facts">
        <dt>Device</dt>
        <dd>
          {device.model} <span className="muted">({device.serial})</span>
        </dd>
        <dt>Android</dt>
        <dd>{device.androidVersion ?? '?'}</dd>
        <dt>nNote</dt>
        <dd>{device.nNoteVersion ?? 'not found'}</dd>
        <dt>Battery</dt>
        <dd>
          {device.batteryPercent ?? '?'}%{device.charging ? ', charging' : ''}
        </dd>
        {device.locked && (
          <>
            <dt>Note</dt>
            <dd className="warn-text">The tablet is locked. Unlock it before syncing.</dd>
          </>
        )}
      </dl>
    );
  }
  const tips: Partial<Record<DeviceStatus['state'], string>> = {
    'no-device': 'Plug the MobiScribe in with a USB cable. USB debugging must be enabled in its developer options.',
    unauthorized: 'Unlock the tablet and accept the "Allow USB debugging?" prompt (tick "Always allow").',
    offline: 'Unplug and replug the cable. If that doesn’t help, restart the tablet.',
    multiple: 'Unplug the other Android devices, so it’s clear which one to sync.',
    'adb-missing': 'Install Google platform-tools (e.g. winget install Google.PlatformTools) or set the adb path in Settings.',
  };
  return <p className="tip">{tips[device.state]}</p>;
}

function Footer({ lastRun, drawer, onToggle }: { lastRun: number | null; drawer: DrawerTab | null; onToggle: (t: DrawerTab) => void }): React.JSX.Element {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [ocr, setOcr] = useState<OcrStatus | null>(null);
  const [, tick] = useState(0);
  // Problems logged while the log is closed show as a badge on the Log button.
  const [unseen, setUnseen] = useState(0);
  const logOpen = drawer === 'log';
  useEffect(() => {
    if (logOpen) {
      setUnseen(0);
      return;
    }
    return window.msync.onLog((b) => {
      const n = b.filter((e) => e.level === 'error' || e.level === 'warn').length;
      if (n) setUnseen((u) => u + n);
    });
  }, [logOpen]);
  useEffect(() => {
    void window.msync.getAppInfo().then(setInfo);
    void window.msync.getOcrStatus().then(setOcr);
    const offOcr = window.msync.onOcrStatus(setOcr);
    const t = setInterval(() => tick((x) => x + 1), 30000); // keep "x min ago" fresh
    return () => {
      clearInterval(t);
      offOcr();
    };
  }, []);
  return (
    <footer className="footer">
      <span>
        <button className={`foot-btn ${drawer === 'log' ? 'on' : ''}`} onClick={() => onToggle('log')} data-testid="toggle-log" aria-pressed={drawer === 'log'}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M2 3h8M2 6h8M2 9h5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
          Log{unseen > 0 && <span className="foot-badge" title={`${unseen} warning(s) or error(s)`}>{unseen > 99 ? '99+' : unseen}</span>}
        </button>
        <button className={`foot-btn ${drawer === 'history' ? 'on' : ''}`} onClick={() => onToggle('history')} data-testid="toggle-history" aria-pressed={drawer === 'history'}>
          History
        </button>
        <span className="foot-sep">Last sync: {fmtAgo(lastRun)}</span>
        {ocr?.running && (
          <span className="footer-ocr">
            {' '}
            · <span className="spinner" aria-hidden /> Recognizing handwriting {Math.min(ocr.done + 1, ocr.total)}/{ocr.total}
          </span>
        )}
      </span>
      {info && (
        <span>
          v{info.version} · Electron {info.electron} · {info.platform}
        </span>
      )}
    </footer>
  );
}
