// "Send to issue tracker": turn pages into a prefilled *New issue* page on GitHub, GitLab or Gitea.
// The app never talks to those servers. It builds a URL and the user's own browser opens it; the user reviews and
// submits there. Pure functions (unit-tested); no runtime imports.
import type { IssueDestination, IssueHost } from './types';

export const HOST_NAME: Record<IssueHost, string> = { github: 'GitHub', gitlab: 'GitLab', gitea: 'Gitea' };
export const DEFAULT_BASE: Record<IssueHost, string> = { github: 'https://github.com', gitlab: 'https://gitlab.com', gitea: '' };

/** Browsers and servers reject very long URLs (GitHub ~8 KB). Longer bodies go through the clipboard instead. */
export const MAX_URL = 7500;

/** "https://git.example.com/" → "https://git.example.com". Throws a user-facing error when not a plain http(s) URL. */
export function normalizeBaseUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('Enter the server address, e.g. https://gitea.example.com');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('The address must start with https:// (or http://).');
  if (u.username || u.password) throw new Error("Don't put a user name or password in the address.");
  if (u.search || u.hash) throw new Error('Leave out any ?query or #fragment.');
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

/** "owner/repo" (GitHub, Gitea) or "group/subgroup/project" (GitLab). */
export function normalizeProject(raw: string, host: IssueHost): string {
  const p = raw.trim().replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  const parts = p.split('/');
  if (parts.length < 2 || parts.some((s) => !/^[A-Za-z0-9._-]+$/.test(s) || s === '.' || s === '..'))
    throw new Error(host === 'gitlab' ? 'Use group/project (subgroups allowed).' : 'Use owner/repository.');
  if (host !== 'gitlab' && parts.length !== 2) throw new Error('Use owner/repository.');
  return p;
}

/** Validate and normalize a destination; throws a user-facing error. */
export function cleanDestination(d: Partial<IssueDestination>): IssueDestination {
  const host: IssueHost = d.host === 'gitlab' || d.host === 'gitea' ? d.host : 'github';
  const base = String(d.baseUrl ?? '').trim() || DEFAULT_BASE[host];
  if (!base) throw new Error('Enter your Gitea server address.');
  const baseUrl = normalizeBaseUrl(base);
  const project = normalizeProject(String(d.project ?? ''), host);
  return {
    id: typeof d.id === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(d.id) ? d.id : Math.random().toString(36).slice(2, 10),
    name: String(d.name ?? '').trim().slice(0, 60) || project,
    host,
    baseUrl,
    project,
    labels: String(d.labels ?? '')
      .split(',')
      .map((l) => l.trim())
      .filter(Boolean)
      .join(', ')
      .slice(0, 300),
  };
}

const labelList = (d: IssueDestination): string[] => d.labels.split(',').map((l) => l.trim()).filter(Boolean);

/** The repository's "New issue" page, prefilled. */
export function newIssueUrl(d: IssueDestination, title: string, body: string): string {
  const q = new URLSearchParams();
  if (d.host === 'gitlab') {
    // GitLab has no label parameter; a quick action in the description applies labels on submit.
    const labels = labelList(d);
    const desc = labels.length ? `${body}\n\n/label ${labels.map((l) => `~"${l.replace(/"/g, '')}"`).join(' ')}` : body;
    q.set('issue[title]', title);
    q.set('issue[description]', desc);
    return `${d.baseUrl}/${d.project}/-/issues/new?${q.toString()}`;
  }
  q.set('title', title);
  q.set('body', body);
  if (d.host === 'github' && labelList(d).length) q.set('labels', labelList(d).join(','));
  return `${d.baseUrl}/${d.project}/issues/new?${q.toString()}`;
}

/** The prefilled URL, or (when the body is too long for a URL) one with only the title. */
export function issueLink(d: IssueDestination, title: string, body: string): { url: string; bodyInUrl: boolean } {
  const full = newIssueUrl(d, title, body);
  if (full.length <= MAX_URL) return { url: full, bodyInUrl: true };
  return { url: newIssueUrl(d, title, ''), bodyInUrl: false };
}

/** Whether `url` is a New-issue page of a configured destination (main checks before handing it to the browser). */
export function isIssueUrlFor(d: IssueDestination, url: string): boolean {
  const prefix = d.host === 'gitlab' ? `${d.baseUrl}/${d.project}/-/issues/new?` : `${d.baseUrl}/${d.project}/issues/new?`;
  return url.startsWith(prefix);
}

/** The destination for a notebook folder: its own mapping, else the nearest parent folder's. */
export function destinationForFolder(folderPath: string, folders: Record<string, string>, dests: IssueDestination[]): IssueDestination | null {
  const ids = new Set(dests.map((d) => d.id));
  let p = folderPath.endsWith('/') ? folderPath : `${folderPath}/`;
  for (;;) {
    const id = folders[p];
    if (id && ids.has(id)) return dests.find((d) => d.id === id)!;
    if (p === '/' || p === '') return null;
    p = p.replace(/[^/]+\/$/, '');
  }
}

export interface IssuePageText {
  idx: number; // 0-based
  text: string;
  created: number | null;
}

const cleanLines = (t: string): string[] => t.split('\n').map((l) => l.trim()).filter(Boolean);

/** A title from the first handwritten line, else "<notebook> p. N". */
export function issueTitle(notebook: string, pages: IssuePageText[]): string {
  const first = pages.flatMap((p) => cleanLines(p.text))[0]?.replace(/^[-*•#\s]+/, '') ?? '';
  if (first.length >= 3) return first.length > 100 ? `${first.slice(0, 99).trimEnd()}…` : first;
  return `${notebook} ${pageLabel(pages.map((p) => p.idx))}`;
}

/** "p. 3", "pp. 2–4", "pp. 1, 3, 5–6" (1-based). */
export function pageLabel(idx: number[]): string {
  const s = [...idx].sort((a, b) => a - b);
  const runs: string[] = [];
  for (let i = 0; i < s.length; ) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j]! + 1) j++;
    runs.push(i === j ? `${s[i]! + 1}` : `${s[i]! + 1}–${s[j]! + 1}`);
    i = j + 1;
  }
  return `${s.length === 1 ? 'p.' : 'pp.'} ${runs.join(', ')}`;
}

/**
 * The issue body (Markdown). Each handwritten line is kept as a line (two trailing spaces = a Markdown line break,
 * which GitHub, GitLab and Gitea all honor). `imageNote` adds a marker where the page picture should be pasted.
 */
export function issueBody(opts: { notebook: string; pages: IssuePageText[]; sourceName: string; imageNote: boolean; written?: string }): string {
  const { pages } = opts;
  const out: string[] = [];
  for (const p of pages) {
    if (pages.length > 1) out.push(`### Page ${p.idx + 1}`, '');
    const lines = cleanLines(p.text);
    out.push(lines.length ? lines.join('  \n') : '_(no handwriting text)_', '');
  }
  if (opts.imageNote) out.push('<!-- Page picture: it is on your clipboard. Click here and press Ctrl+V to attach it. -->', '');
  const when = opts.written ? ` · written ${opts.written}` : '';
  out.push('---', `<sub>From the MobiScribe notebook “${opts.notebook.replace(/[<>]/g, '')}”, ${pageLabel(pages.map((p) => p.idx))}${when} · text: ${opts.sourceName}</sub>`);
  return out.join('\n');
}
