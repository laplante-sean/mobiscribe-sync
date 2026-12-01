import { useCallback, useEffect, useState } from 'react';
import type { DeviceStatus, LibrarySnapshot, SyncProgress, UsbStorageStatus, BluetoothStatus } from '../../shared/types';

function useLive<T>(get: () => Promise<T>, subscribe: (cb: (v: T) => void) => () => void): T | null {
  const [s, setS] = useState<T | null>(null);
  useEffect(() => {
    let alive = true;
    void get().then((v) => alive && setS(v));
    const off = subscribe(setS);
    return () => {
      alive = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return s;
}

export const useDeviceStatus = (): DeviceStatus | null =>
  useLive(() => window.msync.getDeviceStatus(), (cb) => window.msync.onDeviceStatus(cb));

export const useUsbStorage = (): UsbStorageStatus | null =>
  useLive(() => window.msync.getUsbStorage(), (cb) => window.msync.onUsbStorage(cb));

export const useBluetooth = (): BluetoothStatus | null =>
  useLive(() => window.msync.getBluetooth(), (cb) => window.msync.onBluetooth(cb));

export const useSyncProgress = (): SyncProgress | null =>
  useLive(() => window.msync.getSyncProgress(), (cb) => window.msync.onSyncProgress(cb));

/** Library snapshot, refreshed whenever a sync changes it. */
export function useLibrary(): [LibrarySnapshot | null, () => void] {
  const [lib, setLib] = useState<LibrarySnapshot | null>(null);
  const reload = useCallback(() => void window.msync.getLibrary().then(setLib), []);
  useEffect(() => {
    reload();
    return window.msync.onLibraryChanged(reload);
  }, [reload]);
  return [lib, reload];
}

export const fmtBytes = (n: number): string =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

export function fmtDate(ms: number | null | undefined): string {
  if (!ms) return '—';
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? `Today ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

export function fmtAgo(ms: number | null | undefined): string {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return fmtDate(ms);
}
