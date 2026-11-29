// HARD RULE: this app never makes a network connection. Several independent layers enforce it:
//   1. Chromium command-line switches: every hostname resolves to NOTFOUND, all traffic goes to a dead
//      proxy, and background/component/update networking is off. These apply before any code runs.
//   2. Session-level webRequest filter: cancels any request whose URL isn't local (file:, data:, blob:,
//      devtools:, and in dev only the loopback Vite server).
//   3. Renderer CSP (index.html): default-src 'self', no remote anything.
//   4. No window.open, no navigation away from the app, all permission requests denied,
//      spellchecker (which downloads dictionaries) disabled, no autoUpdater/crashReporter.
// The no-network audit test (tests/audit) launches the built app with a Chromium NetLog and fails
// on any non-local request or DNS lookup.
//
// Note: adb.exe (a separate process we spawn) talks to its own adb server on 127.0.0.1:5037 and to
// the device over USB. That's local IPC, not internet access.

import type { App, Session, WebContents } from 'electron';
import type { NetAuditSnapshot } from '../shared/types';

/** Exact dev-server origin (e.g. http://localhost:5173) or null in production. */
export type DevOrigin = string | null;

// msync: is our own protocol.handle() scheme serving files from the local library (never the network).
const LOCAL_SCHEMES = new Set(['file:', 'data:', 'blob:', 'devtools:', 'chrome-devtools:', 'msync:']);

/** Pure policy function: may the app load this URL? Exported for unit tests. */
export function isAllowedUrl(raw: string, devOrigin: DevOrigin = null): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (LOCAL_SCHEMES.has(u.protocol)) {
    // file: URLs with a host (file://server/share) would be SMB network access on Windows.
    return u.protocol !== 'file:' || u.host === '' || u.host === 'localhost';
  }
  if (devOrigin) {
    const dev = new URL(devOrigin);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    const sameServer = loopback && u.port === dev.port;
    if (sameServer && (u.protocol === 'http:' || u.protocol === 'ws:')) return true;
  }
  return false;
}

/** Must run before app 'ready'. */
export function applyCommandLineLockdown(app: App, devOrigin: DevOrigin): void {
  const cl = app.commandLine;
  // Everything resolves to NOTFOUND. In dev, keep loopback so the Vite server is reachable.
  cl.appendSwitch('host-resolver-rules', devOrigin ? 'MAP * ~NOTFOUND, EXCLUDE localhost' : 'MAP * ~NOTFOUND');
  // Route anything that slips past DNS rules into a dead proxy (port 9 = discard, nothing listens).
  cl.appendSwitch('proxy-server', 'http://127.0.0.1:9');
  // `<-loopback>` REMOVES Chromium's implicit loopback bypass, so even 127.0.0.1/localhost goes to the dead
  // proxy in production. In dev we keep the default bypass so the loopback Vite server is reachable.
  if (!devOrigin) cl.appendSwitch('proxy-bypass-list', '<-loopback>');
  for (const s of [
    'disable-background-networking',
    'disable-component-update',
    'disable-domain-reliability',
    'disable-client-side-phishing-detection',
    'disable-sync',
    'disable-breakpad',
    'no-pings',
    'no-default-browser-check',
    'disable-default-apps',
  ]) cl.appendSwitch(s);
  cl.appendSwitch('disable-features', 'SpellCheck,MediaRouter,OptimizationHints,Translate,AutofillServerCommunication,CertificateTransparencyComponentUpdater');
}

export class NetAudit {
  private snap: NetAuditSnapshot = { allowed: 0, blocked: 0, lastBlocked: [] };
  readonly log: { url: string; allowed: boolean; t: number }[] = [];
  private listeners = new Set<(s: NetAuditSnapshot) => void>();

  record(url: string, allowed: boolean): void {
    this.log.push({ url, allowed, t: Date.now() });
    if (allowed) this.snap.allowed++;
    else {
      this.snap.blocked++;
      this.snap.lastBlocked = [url, ...this.snap.lastBlocked].slice(0, 10);
      console.warn('[net-lockdown] BLOCKED', url);
    }
    for (const l of this.listeners) l(this.snapshot());
  }
  snapshot(): NetAuditSnapshot {
    return { ...this.snap, lastBlocked: [...this.snap.lastBlocked] };
  }
  onChange(l: (s: NetAuditSnapshot) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

/** Must run after 'ready' on every session the app uses (we only use the default one). */
export function installSessionLockdown(session: Session, devOrigin: DevOrigin, audit: NetAudit): void {
  session.webRequest.onBeforeRequest((details, cb) => {
    const ok = isAllowedUrl(details.url, devOrigin);
    audit.record(details.url, ok);
    cb({ cancel: !ok });
  });
  session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.setPermissionCheckHandler(() => false);
  session.setSpellCheckerEnabled(false);
  // Belt and braces: if anything re-enables spellcheck, point dictionary downloads at nothing.
  session.setSpellCheckerDictionaryDownloadURL('file:///dev/null/');
  session.on('will-download', (e) => e.preventDefault());
}

/** Apply to each window's webContents. */
export function lockDownWebContents(wc: WebContents, devOrigin: DevOrigin): void {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e, url) => {
    if (!isAllowedUrl(url, devOrigin)) e.preventDefault();
  });
  wc.on('will-attach-webview', (e) => e.preventDefault());
}
