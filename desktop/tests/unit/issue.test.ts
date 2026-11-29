import { describe, expect, it } from 'vitest';
import {
  cleanDestination,
  destinationForFolder,
  issueBody,
  issueLink,
  issueTitle,
  isIssueUrlFor,
  MAX_URL,
  newIssueUrl,
  normalizeBaseUrl,
  pageLabel,
} from '../../src/shared/issue';
import { sanitizeDestinations, sanitizeIssueFolders } from '../../src/main/settings';
import type { IssueDestination } from '../../src/shared/types';

const gh = cleanDestination({ id: 'gh', host: 'github', project: 'alex/game', labels: 'design, notes' });
const gl = cleanDestination({ id: 'gl', host: 'gitlab', baseUrl: 'https://gitlab.example.com/', project: 'team/sub/meetings', labels: 'meeting' });
const gt = cleanDestination({ id: 'gt', host: 'gitea', baseUrl: 'http://gitea.lan:3000', project: 'alex/rpg' });

describe('destinations', () => {
  it('fills defaults and normalizes', () => {
    expect(gh).toEqual({ id: 'gh', name: 'alex/game', host: 'github', baseUrl: 'https://github.com', project: 'alex/game', labels: 'design, notes' });
    expect(gl.baseUrl).toBe('https://gitlab.example.com');
    expect(gt.baseUrl).toBe('http://gitea.lan:3000');
  });
  it('rejects bad input', () => {
    expect(() => cleanDestination({ host: 'gitea', project: 'a/b' })).toThrow(/Gitea server/);
    expect(() => cleanDestination({ host: 'github', project: 'just-a-name' })).toThrow(/owner\/repository/);
    expect(() => cleanDestination({ host: 'github', project: 'a/b/c' })).toThrow(/owner\/repository/);
    expect(() => cleanDestination({ host: 'github', project: 'a/../b' })).toThrow();
    expect(() => normalizeBaseUrl('javascript:alert(1)')).toThrow(/https/);
    expect(() => normalizeBaseUrl('https://u:p@git.example.com')).toThrow(/password/);
    expect(() => normalizeBaseUrl('https://git.example.com/?x=1')).toThrow(/query/);
  });
  it('keeps subpaths of self-hosted servers and strips .git', () => {
    expect(cleanDestination({ host: 'gitea', baseUrl: 'https://example.com/git/', project: 'a/b.git' })).toMatchObject({ baseUrl: 'https://example.com/git', project: 'a/b' });
  });
  it('settings sanitizers drop invalid entries and dangling folder mappings', () => {
    const d = sanitizeDestinations([gh, { host: 'github', project: 'bad' }, gh, 'x']);
    expect(d.map((x) => x.id)).toEqual(['gh']);
    expect(sanitizeIssueFolders({ '/Work/': 'gh', '/Games/': 'nope', 'Work': 'gh' }, d)).toEqual({ '/Work/': 'gh' });
  });
});

describe('new issue URLs', () => {
  it('GitHub: title, body and labels', () => {
    const u = new URL(newIssueUrl(gh, 'Boss fight', 'Line 1\nLine 2'));
    expect(u.origin + u.pathname).toBe('https://github.com/alex/game/issues/new');
    expect(u.searchParams.get('title')).toBe('Boss fight');
    expect(u.searchParams.get('body')).toBe('Line 1\nLine 2');
    expect(u.searchParams.get('labels')).toBe('design,notes');
  });
  it('GitLab: issue[title] / issue[description], labels via a quick action', () => {
    const u = new URL(newIssueUrl(gl, 'Standup', 'notes'));
    expect(u.pathname).toBe('/team/sub/meetings/-/issues/new');
    expect(u.searchParams.get('issue[title]')).toBe('Standup');
    expect(u.searchParams.get('issue[description]')).toBe('notes\n\n/label ~"meeting"');
  });
  it('Gitea: title and body', () => {
    const u = new URL(newIssueUrl(gt, 'Map', 'b & c'));
    expect(u.href.startsWith('http://gitea.lan:3000/alex/rpg/issues/new?')).toBe(true);
    expect(u.searchParams.get('body')).toBe('b & c');
    expect(u.searchParams.has('labels')).toBe(false);
  });
  it('drops the body when the URL would be too long', () => {
    const long = 'x'.repeat(MAX_URL);
    const r = issueLink(gh, 'T', long);
    expect(r.bodyInUrl).toBe(false);
    expect(new URL(r.url).searchParams.get('body')).toBe('');
    expect(issueLink(gh, 'T', 'short').bodyInUrl).toBe(true);
  });
  it('isIssueUrlFor only accepts the destination\'s own new-issue page', () => {
    expect(isIssueUrlFor(gh, newIssueUrl(gh, 'a', 'b'))).toBe(true);
    expect(isIssueUrlFor(gh, 'https://github.com/alex/game-evil/issues/new?title=a')).toBe(false);
    expect(isIssueUrlFor(gh, 'https://github.com.evil.com/alex/game/issues/new?')).toBe(false);
    expect(isIssueUrlFor(gl, newIssueUrl(gl, 'a', 'b'))).toBe(true);
  });
});

describe('folder routing', () => {
  const dests: IssueDestination[] = [gh, gl];
  it('uses the folder, then the nearest parent, then nothing', () => {
    const map = { '/Work/': 'gl', '/Games/RPG/': 'gh' };
    expect(destinationForFolder('/Work/', map, dests)?.id).toBe('gl');
    expect(destinationForFolder('/Work/Meetings/', map, dests)?.id).toBe('gl');
    expect(destinationForFolder('/Games/RPG/Maps/', map, dests)?.id).toBe('gh');
    expect(destinationForFolder('/Games/', map, dests)).toBeNull();
    expect(destinationForFolder('/', { '/': 'gh' }, dests)?.id).toBe('gh');
    expect(destinationForFolder('/Work/', { '/Work/': 'deleted' }, dests)).toBeNull();
  });
});

describe('issue text', () => {
  const pages = [
    { idx: 1, text: '- Sprint review\n\n  ship v2 Friday  ', created: null },
    { idx: 2, text: '', created: null },
  ];
  it('title from the first handwritten line, else notebook + pages', () => {
    expect(issueTitle('Meetings', pages)).toBe('Sprint review');
    expect(issueTitle('Meetings', [{ idx: 4, text: '', created: null }])).toBe('Meetings p. 5');
    expect(issueTitle('M', [{ idx: 0, text: 'a'.repeat(150), created: null }]).length).toBe(100);
  });
  it('page labels', () => {
    expect(pageLabel([2])).toBe('p. 3');
    expect(pageLabel([1, 2, 3])).toBe('pp. 2–4');
    expect(pageLabel([4, 0, 2, 3])).toBe('pp. 1, 3–5');
  });
  it('body keeps handwritten lines, headings per page, image marker and source', () => {
    const b = issueBody({ notebook: 'Meetings', pages, sourceName: 'MobiScribe', imageNote: true, written: 'Nov 28, 2026' });
    expect(b).toContain('### Page 2\n\n- Sprint review  \nship v2 Friday');
    expect(b).toContain('### Page 3\n\n_(no handwriting text)_');
    expect(b).toContain('Ctrl+V');
    expect(b).toContain('“Meetings”, pp. 2–3 · written Nov 28, 2026 · text: MobiScribe');
    const one = issueBody({ notebook: 'N', pages: [pages[0]!], sourceName: 'x', imageNote: false });
    expect(one.startsWith('- Sprint review')).toBe(true);
    expect(one).not.toContain('Ctrl+V');
  });
});
