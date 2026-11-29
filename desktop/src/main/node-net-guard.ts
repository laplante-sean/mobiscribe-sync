// In-process guard: make Node-level networking impossible in this thread (main process, OCR worker).
// The Chromium side is locked down separately (net-lockdown.ts). This covers JS that runs in Node:
// fetch/undici, http(s), net/tls TCP sockets, DNS. Local IPC (named pipes / unix sockets, `path` option)
// and child processes (adb.exe) are unaffected. Any attempt throws loudly and is logged.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

let installed = false;

export class NetworkBlockedError extends Error {
  constructor(what: string) {
    super(`Network access is disabled in MobiScribe Sync (${what}).`);
  }
}

const block = (what: string) => (): never => {
  const err = new NetworkBlockedError(what);
  console.error('[node-net-guard] BLOCKED', what, new Error().stack?.split('\n').slice(2, 5).join(' | '));
  throw err;
};

/** True for a connect() call that targets a local pipe/unix socket rather than TCP. */
function isLocalPipe(args: unknown[]): boolean {
  // Node internally re-calls Socket#connect with its normalized [options, cb] array.
  const a = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (typeof a === 'string' && !/^\d+$/.test(a)) return true; // connect(path)
  return !!a && typeof a === 'object' && typeof (a as { path?: unknown }).path === 'string';
}

export function installNodeNetGuard(): void {
  if (installed) return;
  installed = true;
  const g = globalThis as Record<string, unknown>;
  g.fetch = block('fetch');
  if ('WebSocket' in g) g.WebSocket = block('WebSocket');
  if ('EventSource' in g) g.EventSource = block('EventSource');

  for (const mod of [http, https] as const) {
    (mod as { request: unknown }).request = block(`${mod === http ? 'http' : 'https'}.request`);
    (mod as { get: unknown }).get = block(`${mod === http ? 'http' : 'https'}.get`);
  }
  (tls as { connect: unknown }).connect = block('tls.connect');

  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    if (!isLocalPipe(args)) block('net TCP connect')();
    return (origConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof origConnect;
  const origCreate = net.createConnection;
  const guarded = ((...args: unknown[]) => {
    if (!isLocalPipe(args)) block('net.createConnection')();
    return (origCreate as (...a: unknown[]) => net.Socket)(...args);
  }) as typeof net.createConnection;
  (net as { createConnection: unknown }).createConnection = guarded;
  (net as { connect: unknown }).connect = guarded;

  for (const fn of ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCname', 'resolveMx', 'resolveTxt', 'resolveSrv', 'reverse'] as const) {
    (dns as Record<string, unknown>)[fn] = block(`dns.${fn}`);
    (dns.promises as Record<string, unknown>)[fn] = block(`dns.promises.${fn}`);
  }
}
