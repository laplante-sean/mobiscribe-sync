// App log: what the app is doing (sync steps, imports, OCR, exports, device changes), shown live in the Log panel
// and kept in a small rotating file under userData/logs for troubleshooting. Local only.
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import type { LogEntry, LogLevel } from '../shared/types';

const MAX_ENTRIES = 3000;
const MAX_FILE = 2 * 1024 * 1024; // rotate to msync.log.1 past 2 MB

export class AppLog {
  private buf: LogEntry[] = [];
  private nextId = 1;
  private listeners = new Set<(e: LogEntry[]) => void>();
  private pending: LogEntry[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private file: string | null = null;

  /** Also append to `<dir>/msync.log`. */
  setDir(dir: string): void {
    try {
      mkdirSync(dir, { recursive: true });
      this.file = path.join(dir, 'msync.log');
    } catch {
      this.file = null;
    }
  }
  get filePath(): string | null {
    return this.file;
  }

  add(level: LogLevel, scope: string, msg: string): void {
    const e: LogEntry = { id: this.nextId++, t: Date.now(), level, scope, msg: msg.length > 4000 ? `${msg.slice(0, 4000)}…` : msg };
    this.buf.push(e);
    if (this.buf.length > MAX_ENTRIES) this.buf.splice(0, this.buf.length - MAX_ENTRIES);
    this.pending.push(e);
    // Batch: one IPC message / file write per 150 ms, however chatty things get.
    this.flushTimer ??= setTimeout(() => this.flush(), 150);
  }

  debug = (scope: string, msg: string): void => this.add('debug', scope, msg);
  info = (scope: string, msg: string): void => this.add('info', scope, msg);
  warn = (scope: string, msg: string): void => this.add('warn', scope, msg);
  error = (scope: string, msg: string): void => this.add('error', scope, msg);

  entries(): LogEntry[] {
    return [...this.buf];
  }
  clear(): void {
    this.buf = [];
  }
  onEntries(l: (e: LogEntry[]) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private flush(): void {
    this.flushTimer = null;
    const batch = this.pending;
    this.pending = [];
    if (!batch.length) return;
    for (const l of this.listeners) l(batch);
    if (!this.file) return;
    try {
      try {
        if (statSync(this.file).size > MAX_FILE) renameSync(this.file, `${this.file}.1`);
      } catch {
        /* no file yet */
      }
      appendFileSync(this.file, batch.map(formatEntry).join('\n') + '\n');
    } catch {
      /* disk full / read-only: the in-app log still works */
    }
  }
}

export function formatEntry(e: LogEntry): string {
  const d = new Date(e.t);
  const pad = (n: number, w = 2): string => String(n).padStart(w, '0');
  const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  return `${ts} ${e.level.toUpperCase().padEnd(5)} [${e.scope}] ${e.msg}`;
}

/** The app-wide log. */
export const log = new AppLog();

/** Mirror console.warn / console.error from the main process into the log (they still print too). */
export function captureConsole(): void {
  for (const level of ['warn', 'error'] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]): void => {
      orig(...args);
      log.add(level, 'app', args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };
  }
}
