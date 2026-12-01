import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { ExportPrefs, IssueDestination, Settings, ThemeSetting } from '../shared/types';
import { cleanDestination } from '../shared/issue';

export const DEFAULT_EXPORT: ExportPrefs = { format: 'pdf', paper: 'tablet', background: true, scale: 2, searchable: true, includeImages: true };
const DEFAULTS: Settings = { adbPath: null, theme: 'auto', textSource: 'device', ocrAuto: true, bluetoothAuto: true, usbStorageAuto: true, exportDir: null, exportPrefs: DEFAULT_EXPORT, issueDestinations: [], issueFolders: {} };
const THEMES: ThemeSetting[] = ['auto', 'light', 'dark'];

export class SettingsStore {
  private data: Settings;
  constructor(private readonly file: string) {
    let loaded: Partial<Settings> = {};
    try {
      loaded = JSON.parse(readFileSync(file, 'utf8')) as Partial<Settings>;
    } catch {
      /* first run */
    }
    this.data = { ...DEFAULTS, ...loaded };
    if (!THEMES.includes(this.data.theme)) this.data.theme = 'auto';
    this.data.exportPrefs = sanitizeExportPrefs(this.data.exportPrefs);
    if (this.data.textSource !== 'device' && this.data.textSource !== 'app') this.data.textSource = 'device';
    if (typeof this.data.ocrAuto !== 'boolean') this.data.ocrAuto = true;
    if (typeof this.data.bluetoothAuto !== 'boolean') this.data.bluetoothAuto = true;
    delete (this.data as unknown as Record<string, unknown>).importInbox; // the old Bluetooth inbox folder (removed)
    if (typeof this.data.usbStorageAuto !== 'boolean') this.data.usbStorageAuto = true;
    this.data.issueDestinations = sanitizeDestinations(this.data.issueDestinations);
    this.data.issueFolders = sanitizeIssueFolders(this.data.issueFolders, this.data.issueDestinations);
  }
  get(): Settings {
    return { ...this.data };
  }
  set(patch: Partial<Settings>): Settings {
    this.data = { ...this.data, ...patch };
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    return this.get();
  }
}

export function sanitizeExportPrefs(p: Partial<ExportPrefs> | undefined): ExportPrefs {
  const d = DEFAULT_EXPORT;
  return {
    format: p?.format === 'png' || p?.format === 'pdf' || p?.format === 'md' || p?.format === 'docx' ? p.format : d.format,
    paper: p?.paper === 'letter' || p?.paper === 'a4' || p?.paper === 'tablet' ? p.paper : d.paper,
    background: typeof p?.background === 'boolean' ? p.background : d.background,
    scale: p?.scale === 1 || p?.scale === 2 || p?.scale === 3 ? p.scale : d.scale,
    searchable: typeof p?.searchable === 'boolean' ? p.searchable : d.searchable,
    includeImages: typeof p?.includeImages === 'boolean' ? p.includeImages : d.includeImages,
  };
}

/** Keep only valid destinations (unique ids); invalid entries are dropped. */
export function sanitizeDestinations(raw: unknown): IssueDestination[] {
  if (!Array.isArray(raw)) return [];
  const out: IssueDestination[] = [];
  for (const d of raw.slice(0, 50)) {
    try {
      const c = cleanDestination(d as Partial<IssueDestination>);
      if (!out.some((o) => o.id === c.id)) out.push(c);
    } catch {
      /* drop */
    }
  }
  return out;
}

/** Folder → destination mappings that point at an existing destination. */
export function sanitizeIssueFolders(raw: unknown, dests: IssueDestination[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && k.startsWith('/') && k.endsWith('/') && dests.some((d) => d.id === v)) out[k] = v;
  }
  return out;
}
