#!/usr/bin/env bash
# Network audit of the PACKAGED Windows app (dist/win-unpacked), run from WSL with the tablet connected:
# fresh profile → auto-sync → OCR, while recording (1) Chromium's NetLog and (2) every OS-level socket owned by
# any MobiScribeSync.exe process. Fails if any socket appears or any non-local URL / DNS lookup is logged.
#   npm run dist:dir && scripts/audit-win.sh [seconds=110]
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
secs="${1:-110}"
W="$(wslpath "$(cmd.exe /c 'echo %LOCALAPPDATA%' 2>/dev/null | tr -d '\r')")/Temp/msync-audit"
rm -rf "$W" && mkdir -p "$W"
WW="$(wslpath -w "$W")"
cp "$here/scripts/monitor-sockets.ps1" "$W/"
( cd /mnt/c && powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$WW\\monitor-sockets.ps1" -Out "$WW\\sockets.json" -Seconds $((secs + 20)) >/dev/null 2>&1 ) &
mon=$!
sleep 4
MSYNC_USER_DATA="$W/ud" MSYNC_AUTOSYNC=1 MSYNC_AUDIT_OCR=1 MSYNC_AUDIT_USB=1 MSYNC_NET_AUDIT="$W/audit.json" MSYNC_AUDIT_MS=$((secs * 1000)) \
  timeout $((secs + 120)) "$here/scripts/run-win.sh" "--log-net-log=$WW\\netlog.json" >/dev/null 2>&1 || true
wait "$mon"
node - "$W" <<'NODE'
const fs = require('fs'); const W = process.argv[2];
const sockets = JSON.parse(fs.readFileSync(`${W}/sockets.json`, 'utf8').replace(/^﻿/, '') || '[]') ?? [];
const audit = JSON.parse(fs.readFileSync(`${W}/audit.json`, 'utf8'));
let raw = fs.readFileSync(`${W}/netlog.json`, 'utf8').trim(); if (!raw.endsWith('}')) raw = raw.replace(/,\s*$/, '') + ']}';
const urls = new Set(), hosts = new Set();
for (const e of JSON.parse(raw).events) { const p = e.params || {}; if (typeof p.url === 'string' && !/^(file|data|blob|devtools|chrome-devtools|msync):/.test(p.url)) urls.add(p.url); if (typeof p.host === 'string') hosts.add(p.host); }
const blocked = audit.requests.filter((r) => !r.allowed).map((r) => r.url);
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(`${W}/ud/library/library.db`, { readOnly: true });
const sync = db.prepare('SELECT source, status, notebooks_new FROM sync_runs').all();
const ocr = db.prepare("SELECT count(*) n FROM page_ocr WHERE status='ok'").get().n;
const list = Array.isArray(sockets) ? sockets : [sockets];
console.log(`sync: ${JSON.stringify(sync)}  OCR pages: ${ocr}`);
console.log(`OS sockets: ${list.length}  NetLog remote URLs: ${urls.size}  DNS: ${hosts.size}  blocked in-app: ${blocked.length}`);
for (const s of list) console.log('  SOCKET', s);
for (const u of urls) console.log('  URL', u);
for (const h of hosts) console.log('  DNS', h);
const ok = list.length === 0 && urls.size === 0 && hosts.size === 0 && blocked.length === 0 && sync.some((r) => r.status === 'ok') && ocr > 0;
console.log(ok ? 'AUDIT PASSED: the packaged app made no network connections.' : 'AUDIT FAILED');
process.exit(ok ? 0 : 1);
NODE
