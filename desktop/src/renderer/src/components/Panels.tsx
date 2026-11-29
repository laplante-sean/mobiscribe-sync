import { useEffect, useState } from 'react';
import type { DeviceStatus, OcrStatus, Settings, SyncRun, TextSource, ThemeSetting } from '../../../shared/types';
import { fmtAgo, fmtBytes } from '../useMsync';
import { DestinationSettings } from './IssueDialog';

export function SettingsPanel({ device, onClose }: { device: DeviceStatus | null; onClose: () => void }): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void window.msync.getSettings().then((s) => {
      setSettings(s);
      setDraft(s.adbPath ?? '');
    });
  }, []);
  const setTheme = async (theme: ThemeSetting): Promise<void> => {
    setSettings(await window.msync.setSettings({ theme }));
  };
  const setText = async (patch: { textSource?: TextSource; ocrAuto?: boolean }): Promise<void> => {
    setSettings(await window.msync.setSettings(patch));
  };
  const [ocr, setOcr] = useState<OcrStatus | null>(null);
  useEffect(() => {
    void window.msync.getOcrStatus().then(setOcr);
    return window.msync.onOcrStatus(setOcr);
  }, []);
  const save = async (adbPath: string | null): Promise<void> => {
    setBusy(true);
    try {
      const s = await window.msync.setSettings({ adbPath });
      setSettings(s);
      setDraft(s.adbPath ?? '');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card settings">
      <div className="card-head">
        <h2>Settings</h2>
        <button className="link" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="field">
        <span>Theme</span>
        <div className="segmented" role="radiogroup" aria-label="Theme">
          {(
            [
              ['auto', 'Auto'],
              ['light', 'Light'],
              ['dark', 'Dark'],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              role="radio"
              aria-checked={settings?.theme === v}
              className={settings?.theme === v ? 'on' : ''}
              onClick={() => void setTheme(v)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="small">Auto follows your system's light/dark setting.</span>
      </div>
      <div className="field">
        <span>Handwriting text</span>
        <span className="small">Default transcription (viewer tab, and later search ranking and text exports):</span>
        <div className="segmented" role="radiogroup" aria-label="Default transcription">
          {(
            [
              ['device', 'MobiScribe'],
              ['app', 'This app'],
            ] as const
          ).map(([v, label]) => (
            <button key={v} role="radio" aria-checked={settings?.textSource === v} className={settings?.textSource === v ? 'on' : ''} onClick={() => void setText({ textSource: v })}>
              {label}
            </button>
          ))}
        </div>
        <label className="check">
          <input type="checkbox" checked={settings?.ocrAuto ?? true} onChange={(e) => void setText({ ocrAuto: e.target.checked })} />
          Recognize handwriting on this computer automatically (new and changed pages, after each sync)
        </label>
        <div className="row">
          <button className="secondary" disabled={!ocr?.available || ocr?.running} onClick={() => void window.msync.runOcr(null, null, false)}>
            Recognize all pages now
          </button>
          <span className="small">
            {!ocr ? '' : !ocr.available ? 'Handwriting model not installed.' : ocr.running ? `Recognizing… ${ocr.done}/${ocr.total}` : 'Runs offline on this computer.'}
          </span>
        </div>
      </div>
      {settings && <DestinationSettings settings={settings} onChange={setSettings} />}
      <label className="field">
        <span>adb executable</span>
        <input value={draft} placeholder="Auto-detect (WinGet / Android SDK / PATH)" onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
      </label>
      <div className="row">
        <button disabled={busy} onClick={() => void save(draft || null)}>
          Save
        </button>
        <button className="secondary" disabled={busy || !settings?.adbPath} onClick={() => void save(null)}>
          Use auto-detect
        </button>
      </div>
      <p className="muted small">In use: {device?.adbPath ?? 'none found'}</p>
    </section>
  );
}

export function HistoryPanel({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [runs, setRuns] = useState<SyncRun[] | null>(null);
  useEffect(() => {
    void window.msync.getRuns().then(setRuns);
  }, []);
  return (
    <section className="card history">
      <div className="card-head">
        <h2>Sync history</h2>
        <button className="link" onClick={onClose}>
          Close
        </button>
      </div>
      {!runs?.length ? (
        <p className="muted">No syncs yet.</p>
      ) : (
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
                <td>{r.source === 'sdcard' ? 'SD card' : r.source === 'bluetooth' ? 'Bluetooth' : r.source === 'usbstorage' ? 'USB storage' : 'USB (adb)'}</td>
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
      )}
    </section>
  );
}
