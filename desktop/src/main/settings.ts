import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { ExportPrefs, Settings, ThemeSetting } from '../shared/types';

export const DEFAULT_EXPORT: ExportPrefs = { format: 'pdf', paper: 'tablet', background: true, scale: 2, searchable: true, includeImages: true };
const DEFAULTS: Settings = { adbPath: null, theme: 'auto', textSource: 'device', ocrAuto: true, exportDir: null, exportPrefs: DEFAULT_EXPORT };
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
