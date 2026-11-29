import { useEffect, useRef, useState } from 'react';
import type { AppInfo, DeviceStatus, NotebookSummary, OcrStatus, SearchHit, SearchResults } from '../../shared/types';
import { fmtAgo, useDeviceStatus, useLibrary, useSyncProgress, useUsbStorage } from './useMsync';
import { TopBar } from './components/TopBar';
import { SyncBar } from './components/SyncBar';
import { filterNotebooks, NotebookGrid, Sidebar, type FolderFilter } from './components/LibraryView';
import { NotebookView } from './components/NotebookView';
import { HistoryPanel, SettingsPanel } from './components/Panels';
import { SearchView } from './components/SearchView';
import { ImportDialog } from './components/ImportDialog';

type Panel = 'settings' | 'history' | null;

export function App(): React.JSX.Element {
  const device = useDeviceStatus();
  const progress = useSyncProgress();
  const usb = useUsbStorage();
  const [lib] = useLibrary();
  const [panel, setPanel] = useState<Panel>(null);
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
    if (device?.state === 'adb-missing') setPanel('settings');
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
        onSettings={() => setPanel((p) => (p === 'settings' ? null : 'settings'))}
        onImport={() => setImporting(true)}
        usb={usb}
        query={query}
        onQuery={setQuery}
        onSearchFocus={() => query.trim() && setShowResults(true)}
        canSearch={hasNotebooks}
      />
      <SyncBar progress={progress} />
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
          {panel === 'settings' && <SettingsPanel device={device} onClose={() => setPanel(null)} />}
          {panel === 'history' && <HistoryPanel onClose={() => setPanel(null)} />}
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
      <Footer lastRun={lib?.lastRun?.finishedAt ?? null} onHistory={() => setPanel((p) => (p === 'history' ? null : 'history'))} />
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

function Footer({ lastRun, onHistory }: { lastRun: number | null; onHistory: () => void }): React.JSX.Element {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [ocr, setOcr] = useState<OcrStatus | null>(null);
  const [, tick] = useState(0);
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
        Last sync: {fmtAgo(lastRun)} ·{' '}
        <button className="link small" onClick={onHistory}>
          History
        </button>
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
