import { useEffect, useState } from 'react';
import type { BluetoothStatus, SyncProgress } from '../../../shared/types';
import { fmtBytes } from '../useMsync';
import { isSyncing } from './TopBar';

const STEPS: { stage: SyncProgress['stage']; label: string }[] = [
  { stage: 'preparing', label: 'Check tablet' },
  { stage: 'confirming', label: 'Approve backup' },
  { stage: 'transferring', label: 'Copy over USB' },
  { stage: 'indexing', label: 'Save & index' },
];

/**
 * Progress strip under the top bar while syncing; shows the outcome for a while afterwards. A Bluetooth transfer (which
 * can take minutes before the import itself starts) shows here too.
 */
export function SyncBar({ progress, bluetooth }: { progress: SyncProgress | null; bluetooth?: BluetoothStatus | null }): React.JSX.Element | null {
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const syncing = isSyncing(progress);
  useEffect(() => {
    if (syncing) setDismissedAt(null);
  }, [syncing]);
  if (!syncing && bluetooth?.state === 'receiving') {
    const pct = Math.round((bluetooth.fraction ?? 0) * 100);
    return (
      <div className="syncbar syncbar-busy" role="status" data-testid="bluetooth-bar">
        <span className="spinner" aria-hidden />
        <span className="syncbar-msg">{bluetooth.text}</span>
        {bluetooth.fraction !== undefined && (
          <span className="bt-progress" aria-label={`${pct}%`}>
            <span className="bt-progress-fill" style={{ width: `${pct}%` }} />
          </span>
        )}
        {bluetooth.fraction !== undefined && <span className="small muted">{pct}%</span>}
      </div>
    );
  }
  if (!progress || progress.stage === 'idle') return null;
  if (!syncing && dismissedAt) return null;

  const cur = STEPS.findIndex((s) => s.stage === progress.stage);
  const tone = progress.stage === 'error' ? 'err' : progress.stage === 'done' ? 'ok' : progress.stage === 'cancelled' ? 'muted' : 'busy';
  return (
    <div className={`syncbar syncbar-${tone}`} role="status" data-testid="syncbar">
      {syncing ? (
        <>
          <ol className="steps">
            {STEPS.map((s, i) => (
              <li key={s.stage} className={i < cur ? 'done' : i === cur ? 'cur' : ''}>
                {s.label}
              </li>
            ))}
          </ol>
          <span className="syncbar-msg">
            {progress.message}
            {progress.bytes ? ` ${fmtBytes(progress.bytes)}` : ''}
          </span>
          <button className="secondary small-btn" onClick={() => void window.msync.cancelSync()}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <span className="syncbar-msg">{progress.message}</span>
          <button className="link" onClick={() => setDismissedAt(Date.now())}>
            Dismiss
          </button>
        </>
      )}
    </div>
  );
}
