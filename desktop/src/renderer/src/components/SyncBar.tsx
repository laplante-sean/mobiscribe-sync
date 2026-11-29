import { useEffect, useState } from 'react';
import type { SyncProgress } from '../../../shared/types';
import { fmtBytes } from '../useMsync';
import { isSyncing } from './TopBar';

const STEPS: { stage: SyncProgress['stage']; label: string }[] = [
  { stage: 'preparing', label: 'Check tablet' },
  { stage: 'confirming', label: 'Approve backup' },
  { stage: 'transferring', label: 'Copy over USB' },
  { stage: 'indexing', label: 'Save & index' },
];

/** Progress strip under the top bar while syncing; shows the outcome for a while afterwards. */
export function SyncBar({ progress }: { progress: SyncProgress | null }): React.JSX.Element | null {
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const syncing = isSyncing(progress);
  useEffect(() => {
    if (syncing) setDismissedAt(null);
  }, [syncing]);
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
