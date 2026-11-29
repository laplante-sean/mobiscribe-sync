# MobiScribe Sync

Sync, view, and search your MobiScribe handwritten notebooks on your computer, **without ever putting the
tablet on Wi-Fi and without the app ever touching the network**.

Plug the MobiScribe in with a USB cable and press **Sync**. Every nNote notebook is copied to your computer, and
you don't need to tap anything on the tablet. Bluetooth sync is planned for later.

## 100% offline, by design

The desktop app **never makes a network connection, for any reason**. No cloud, no accounts, no telemetry, no update
checks, no downloaded fonts or dictionaries. Your notes go from the tablet to your disk over the cable and nowhere else.

This isn't only a policy. It's enforced in several independent layers and checked by an automated test:

- **No DNS, no routes out.** Chromium is started so that every hostname fails to resolve and any other traffic goes into a
  dead proxy. Background, component-update, and sync networking are switched off.
- **Request firewall.** Every request the app makes is checked, and anything that isn't a local file is cancelled.
- **Strict content policy.** The interface can only load its own bundled files.
- **Nothing that phones home.** The spellchecker (which Electron normally downloads dictionaries for), auto-update, crash
  upload, pop-ups, downloads, and permission requests are all disabled.
- **No networking in Node either.** In the app's own processes, `fetch`, HTTP(S), TCP/TLS sockets and DNS are replaced
  with functions that throw.
- **No native code that phones home.** The handwriting model runs on ONNX Runtime's **WebAssembly** build, which is sandboxed
  and can't open sockets. (The native Windows build was dropped after the audit below caught it opening an HTTPS connection.)
- **Proven by test, at two levels:**
  - `npm run test:netaudit` launches the app with Chromium's network log and fails on any non-local URL or DNS lookup.
  - `npm run audit:win` runs the **packaged Windows app** through a full sync and handwriting recognition while Windows
    itself records every TCP/UDP socket owned by any of the app's processes. It fails if even one appears. Result:
    **0 sockets, 0 URLs, 0 DNS lookups.**

All JavaScript libraries are bundled at build time, so nothing is fetched at runtime.

The app talks to the tablet with Google's `adb` tool over USB. That's a local cable connection, not the internet.

## Your notes are safe

- **Nothing is ever overwritten.** Every sync keeps a complete snapshot, and unchanged files are stored once, so history is cheap.
- **Deleting a notebook on the tablet doesn't delete it here.** It moves to "Removed from tablet".
- **The tablet is only read.** The app takes a standard Android backup of the notes app and never writes notebooks to the device.

## Install (Windows)

Run `MobiScribe-Sync-Setup-<version>.exe`, a per-user install that doesn't need admin rights. Or unzip
`MobiScribe Sync-<version>-win.zip` anywhere and run `MobiScribeSync.exe`. The builds aren't code-signed, so Windows
SmartScreen may ask you to confirm ("More info" → "Run anyway"). Your notes are stored in
`%APPDATA%\MobiScribe Sync\library\`.

## Requirements

- Windows (development also runs under WSL2).
- Google platform-tools (`adb`), for example `winget install Google.PlatformTools`. The app finds it automatically, or you
  can set the path in Settings.
- On the MobiScribe: USB debugging enabled and the computer authorized (the one-time "Allow USB debugging?" prompt).
  The tablet should be unlocked while syncing.

## Features

| | Status |
|---|---|
| One-button USB sync with progress, history, and snapshots | ✅ |
| Library by folder, with notebook covers, page grid, bookmarks, and notemarks | ✅ |
| Light / dark theme (follows your system by default) | ✅ |
| Crisp vector page rendering (drawn from the pen data) with zoom, pan, layers, and links | ✅ |
| Export to PDF (vector; tablet size, Letter, or A4) and PNG (1–3×), whole notebook or page ranges | ✅ |
| Handwriting text: the MobiScribe's own conversion **and** this app's offline OCR, side by side | ✅ |
| Full-text search across both transcriptions, titles, folders and memos (Ctrl+K), with hits highlighted on the page | ✅ |
| Export to Markdown / Word, and searchable PDF (invisible text layer), with your choice of transcription | ✅ |
| Windows installer (and portable zip) | ✅ |
| Bluetooth sync | Later |

## Handwriting recognition

Two transcriptions per page, shown as tabs in the viewer:
- **MobiScribe**: the tablet's own conversion (MyScript, done on the tablet and synced along with the notes).
- **This app**: offline OCR on your computer using Microsoft's TrOCR model (MIT). The model ships with the app,
  is never downloaded at runtime, and runs in a background thread after each sync.

On a hand-checked sample of 168 words, the tablet's own conversion was more accurate: 15% word errors versus 37%.
It sees the pen strokes as they were written, while TrOCR only sees a picture of each line. The default
transcription is a setting.

## Development

```bash
cd desktop
npm install            # also fetches the OCR model once (~240 MB, hash-verified) into resources/models/
npm run dev            # run the app with hot reload
npm test               # unit tests
npm run test:netaudit  # build + prove the app makes no network requests
npm run dist           # Windows installer + zip in desktop/dist/ (works from WSL; see AGENTS.md)
npm run audit:win      # from WSL, tablet connected: OS-level network audit of the packaged app
```

Project notes, the reverse-engineered nNote file format, and progress are in [AGENTS.md](AGENTS.md) and [docs/](docs/).
