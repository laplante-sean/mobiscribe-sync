import { useEffect, useState } from 'react';
import type { BluetoothStatus, Settings } from '../../../shared/types';
import { fmtDate, useUsbStorage } from '../useMsync';

/** Import notebooks that don't come over USB: USB storage, SD card, Bluetooth (tablet app), or any .note files. */
export function ImportDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const usb = useUsbStorage();
  const [bt, setBt] = useState<BluetoothStatus | null>(null);
  useEffect(() => {
    void window.msync.getBluetooth().then(setBt);
    return window.msync.onBluetooth(setBt);
  }, []);

  useEffect(() => {
    void window.msync.getSettings().then(setSettings);
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const run = async (kind: 'folder' | 'files'): Promise<void> => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await window.msync.importNotes(kind);
      if (!r.cancelled) setMsg(r.ok ? { ok: true, text: `Imported ${r.count} notebook${r.count === 1 ? '' : 's'}.` } : { ok: false, text: r.error ?? 'Nothing imported.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal card import-dialog" role="dialog" aria-label="Import notebooks" data-testid="import-dialog">
        <div className="card-head">
          <h2>Import notebooks</h2>
          <button className="link" onClick={onClose} disabled={busy}>
            Close
          </button>
        </div>
        <p className="small muted">
          For when USB sync isn't an option. Notebooks come from nNote's own <b>Backup</b> (one <code>.note</code> file per notebook).
          Importing again is safe: unchanged notebooks are skipped, and history is kept.
        </p>

        <section className="import-option" data-testid="usb-storage">
          <h3>From the tablet over USB (no developer mode)</h3>
          <p className="small">
            Plug the tablet in (choose <b>File transfer</b> on the tablet if it asks), then in nNote tap <b>Notes → ☰ → Backup all → OK</b>{' '}
            (with <b>Internal memory</b> selected). New backups are found and imported automatically.
          </p>
          {usb && usb.sources.length > 0 ? (
            <ul className="usb-list">
              {usb.sources.map((s) => (
                <li key={s.id}>
                  <span>
                    <b>{s.device}</b> <span className="muted">· {s.notebooks} notebooks · backup {fmtDate(s.newestBackup)}</span>
                  </span>
                  {s.imported ? (
                    <span className="ok-text small">Imported ✓</span>
                  ) : (
                    <button
                      className="small-btn"
                      disabled={busy}
                      onClick={() => {
                        setBusy(true);
                        void window.msync
                          .importUsbStorage(s.id)
                          .then((n) => setMsg({ ok: n > 0, text: n ? `Imported ${n} notebooks from ${s.device}.` : 'Nothing imported.' }))
                          .finally(() => setBusy(false));
                      }}
                    >
                      Import now
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="small muted">No tablet or card with nNote backups detected right now.</p>
          )}
          {usb?.error && <p className="small warn-text">{usb.error}</p>}
          <label className="check small">
            <input
              type="checkbox"
              checked={settings?.usbStorageAuto ?? true}
              onChange={(e) => void window.msync.setSettings({ usbStorageAuto: e.target.checked }).then(setSettings)}
            />
            Import new backups automatically when the tablet or an SD card is plugged in
          </label>
        </section>

        <section className="import-option">
          <h3>From an SD card</h3>
          <p className="small">
            In nNote, tap <b>Notes → ☰ → Backup all</b>, choose the <b>SD card</b> and tap <b>OK</b>, then put the card in this computer. Cards
            are detected automatically (above). If yours isn't, choose the card or its <code>nNote</code> folder.
          </p>
          <button disabled={busy} onClick={() => void run('folder')} data-testid="import-folder">
            Choose folder…
          </button>
        </section>

        <section className="import-option">
          <h3>From files</h3>
          <p className="small">
            <code>.note</code> files, or a <code>.msync</code> bundle made by the MobiScribe Sync tablet app.
          </p>
          <button className="secondary" disabled={busy} onClick={() => void run('files')}>
            Choose files…
          </button>
        </section>

        <section className="import-option" data-testid="bluetooth">
          <h3>From the tablet over Bluetooth</h3>
          <p className="small">
            Install the <b>MobiScribe Sync</b> tablet app. In nNote tap <b>Notes → ☰ → Backup all → OK</b>, then open the tablet app and
            tap <b>Start Bluetooth sync</b>. This app finds the tablet, takes the notebooks and imports them. No pairing, nothing to do here.
          </p>
          {bt && <p className={`small ${bt.state === 'unavailable' ? 'warn-text' : 'muted'}`}>{bt.state === 'receiving' && <span className="spinner" aria-hidden />} {bt.text}</p>}
          <label className="check small">
            <input
              type="checkbox"
              checked={settings?.bluetoothAuto ?? true}
              onChange={(e) => void window.msync.setSettings({ bluetoothAuto: e.target.checked }).then(setSettings)}
            />
            Look for the tablet over Bluetooth while this app is open
          </label>
        </section>

        {busy && <p className="small busy-line"><span className="spinner" aria-hidden /> Importing…</p>}
        {msg && <p className={`small ${msg.ok ? 'ok-text' : 'warn-text'}`}>{msg.text}</p>}
      </div>
    </div>
  );
}
