import { describe, expect, it } from 'vitest';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { installNodeNetGuard, NetworkBlockedError } from '../../src/main/node-net-guard';

describe('node-net-guard', () => {
  installNodeNetGuard();
  it('blocks every Node networking entry point', async () => {
    expect(() => fetch('https://example.com')).toThrow(NetworkBlockedError);
    expect(() => http.get('http://example.com')).toThrow(NetworkBlockedError);
    expect(() => https.request('https://example.com')).toThrow(NetworkBlockedError);
    expect(() => net.connect(443, 'example.com')).toThrow(NetworkBlockedError);
    expect(() => net.createConnection({ host: '127.0.0.1', port: 9 })).toThrow(NetworkBlockedError);
    expect(() => new net.Socket().connect(80, '1.1.1.1')).toThrow(NetworkBlockedError);
    expect(() => tls.connect(443, 'example.com')).toThrow(NetworkBlockedError);
    expect(() => dns.lookup('example.com', () => undefined)).toThrow(NetworkBlockedError);
    expect(() => dns.promises.resolve4('example.com')).toThrow(NetworkBlockedError);
  });
  it('still allows local pipes / unix sockets (IPC)', () => {
    const s = net.createConnection({ path: '/nonexistent-msync-test.sock' });
    s.on('error', () => undefined); // ENOENT is fine: the point is it wasn't blocked
    s.destroy();
  });
});
