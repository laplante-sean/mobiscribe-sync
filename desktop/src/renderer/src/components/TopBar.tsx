import { useEffect, useRef } from 'react';
import type { DeviceStatus, SyncProgress, UsbStorageStatus } from '../../../shared/types';

const STATE_LABEL: Record<DeviceStatus['state'], string> = {
  'adb-missing': 'adb not found',
  'no-device': 'No device',
  unauthorized: 'Allow USB debugging on the tablet',
  offline: 'Device offline',
  multiple: 'More than one device',
  connected: 'Connected',
};

const BUSY: SyncProgress['stage'][] = ['preparing', 'confirming', 'transferring', 'indexing'];
export const isSyncing = (p: SyncProgress | null): boolean => !!p && BUSY.includes(p.stage);

export function TopBar(props: {
  device: DeviceStatus | null;
  progress: SyncProgress | null;
  onSettings: () => void;
  onImport: () => void;
  usb: UsbStorageStatus | null;
  query: string;
  onQuery: (q: string) => void;
  onSearchFocus: () => void;
  canSearch: boolean;
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);
  // Ctrl/⌘+K or Ctrl/⌘+F focuses search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'f')) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const { device, progress } = props;
  const syncing = isSyncing(progress);
  const canSync = device?.state === 'connected' && !device.locked && !syncing;
  const why =
    device?.state !== 'connected'
      ? 'Connect the tablet over USB to sync'
      : device.locked
        ? 'Unlock the tablet to sync'
        : syncing
          ? 'Sync in progress'
          : 'Copy all notebooks from the tablet';
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden />
        MobiScribe Sync
      </div>
      {props.canSearch && (
        <div className="search-box">
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
            <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.6" />
            <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            type="search"
            value={props.query}
            placeholder="Search notes (Ctrl+K)"
            onChange={(e) => props.onQuery(e.target.value)}
            onFocus={props.onSearchFocus}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                props.onQuery('');
                e.currentTarget.blur();
              }
            }}
            spellCheck={false}
            aria-label="Search notes"
            data-testid="search-input"
          />
        </div>
      )}
      <div className="topbar-right">
        <DevicePill device={device} usb={props.usb} onImport={props.onImport} />
        <button className="sync-btn" disabled={!canSync} title={why} onClick={() => void window.msync.startSync()} data-testid="sync-btn">
          <SyncIcon spinning={syncing} />
          {syncing ? 'Syncing…' : 'Sync'}
        </button>
        <button className="secondary import-btn" title="Import from an SD card, Bluetooth, or .note files" onClick={props.onImport} disabled={syncing} data-testid="import-btn">
          <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
            <path d="M8 2v8M4.5 6.5 8 10l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M2.5 11v2.5h11V11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Import
        </button>
        <button className="icon-btn" title="Settings" aria-label="Settings" onClick={props.onSettings}>
          ⚙
        </button>
      </div>
    </header>
  );
}

function DevicePill({ device, usb, onImport }: { device: DeviceStatus | null; usb: UsbStorageStatus | null; onImport: () => void }): React.JSX.Element {
  if (!device) return <span className="pill pill-muted">Checking…</span>;
  // No adb connection, but the tablet is visible as USB storage: say so (that's a working sync method too).
  const mtp = usb?.sources.find((s) => s.kind !== 'drive');
  if (device.state !== 'connected' && mtp) {
    return (
      <button className="pill pill-ok pill-btn" onClick={onImport} title="Connected as USB storage (no developer mode). New nNote backups are imported automatically." data-testid="device-pill">
        <span className="dot" />
        {mtp.device} · USB storage
      </button>
    );
  }
  const tone = device.state === 'connected' ? (device.locked ? 'warn' : 'ok') : device.state === 'no-device' ? 'muted' : 'warn';
  const parts: string[] = [];
  if (device.state === 'connected') {
    parts.push(device.model ?? 'Device');
    if (device.batteryPercent != null) parts.push(`${device.batteryPercent}%${device.charging ? ' ⚡' : ''}`);
    if (device.locked) parts.push('locked');
  } else parts.push(STATE_LABEL[device.state]);
  return (
    <span className={`pill pill-${tone}`} title={device.error ?? device.serial ?? ''} data-testid="device-pill">
      <span className="dot" />
      {parts.join(' · ')}
    </span>
  );
}

function SyncIcon({ spinning }: { spinning: boolean }): React.JSX.Element {
  return (
    <svg className={spinning ? 'spin' : ''} width="14" height="14" viewBox="0 0 16 16" aria-hidden>
      <path d="M13.5 8a5.5 5.5 0 0 1-9.4 3.9M2.5 8a5.5 5.5 0 0 1 9.4-3.9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M12.2 1.6v2.8H9.4M3.8 14.4v-2.8h2.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
