import { describe, expect, it } from 'vitest';
import { isAllowedUrl } from '../../src/main/net-lockdown';

describe('isAllowedUrl (production)', () => {
  it.each([
    'file:///C:/Program%20Files/MobiScribe%20Sync/resources/app.asar/out/renderer/index.html',
    'file:///home/me/app/out/renderer/assets/index.js',
    'data:image/png;base64,AAAA',
    'blob:file:///4c7a-uuid',
    'devtools://devtools/bundled/inspector.html',
  ])('allows local %s', (u) => expect(isAllowedUrl(u)).toBe(true));

  it.each([
    'https://example.com/',
    'http://localhost:5173/',
    'http://127.0.0.1:5037/',
    'ws://localhost:5173/',
    'https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-1.bdic',
    'file://fileserver/share/notes.png', // UNC = SMB network access
    'ftp://x/y',
    'chrome-extension://abc/x.js',
    'not a url',
  ])('blocks %s', (u) => expect(isAllowedUrl(u)).toBe(false));
});

describe('isAllowedUrl (dev)', () => {
  const dev = 'http://localhost:5173';
  it('allows only the exact loopback dev server', () => {
    expect(isAllowedUrl('http://localhost:5173/src/main.tsx', dev)).toBe(true);
    expect(isAllowedUrl('ws://localhost:5173/', dev)).toBe(true);
    expect(isAllowedUrl('http://127.0.0.1:5173/', dev)).toBe(true);
    expect(isAllowedUrl('http://localhost:5174/', dev)).toBe(false);
    expect(isAllowedUrl('https://localhost:5173/', dev)).toBe(false);
    expect(isAllowedUrl('http://evil.com:5173/', dev)).toBe(false);
    expect(isAllowedUrl('https://registry.npmjs.org/', dev)).toBe(false);
  });
});
