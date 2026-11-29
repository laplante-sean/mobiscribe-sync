# Development

## Layout

| Path | What |
|---|---|
| `desktop/` | Electron app (electron-vite, React, TypeScript, `node:sqlite`, vitest) |
| `android/` | Bluetooth companion app (plain Java, no dependencies, no permissions) |
| `tools/` | Dependency-free Node tools used while reverse-engineering (`pull.mjs`, `dump.mjs`) |
| `docs/nnote-format.md` | The nNote on-disk format (notebooks, layers, strokes, `.note` backups) |

## Desktop

```bash
cd desktop
npm install            # postinstall fetches the TrOCR model (SHA-256 pinned) into resources/models/
                       # (set MSYNC_SKIP_MODELS=1 to skip; OCR then reports the model as missing)
npm run dev            # hot reload
npm run typecheck
npm test               # unit tests (synthetic fixtures only, never real notebooks)
npm run test:netaudit  # builds, launches the app with a Chromium NetLog, fails on any network access
```

### Building the Windows app

- **On Windows:** `npm run dist` builds the NSIS installer and zip into `desktop/dist/`.
- **From WSL (no Wine):** `npm run dist` also works. `scripts/dist.mjs` puts `scripts/wine-shim` on `PATH`, so
  electron-builder's Wine calls run the real Windows tools through WSL interop. Two quirks:
  - `scripts/after-pack.cjs` sets the `.exe` icon and version info with `rcedit-x64.exe`.
  - NSIS builds its uninstaller by running the installer with Wine-style `Z:\…` paths. The shim temporarily maps `Z:` to
    `\\wsl$\<distro>` (non-persistent) and removes it afterwards. It refuses if `Z:` is already in use.

There's no auto-update and no publish target.

### Windows network audit

With the tablet connected, from WSL:

```bash
npm run dist:dir && npm run audit:win
```

This runs the packaged app on a fresh profile through a sync and OCR, while `scripts/monitor-sockets.ps1` records every
TCP/UDP socket owned by any `MobiScribeSync.exe` process and Chromium writes a NetLog. It fails on any socket, remote
URL or DNS lookup. This OS-level check is what caught the native ONNX Runtime connecting to Microsoft. NetLog can't see
native code.

`scripts/run-win.sh` runs the packaged app from WSL with the test hooks below (passed through `WSLENV`).

### Test hooks (environment variables)

| Variable | Effect |
|---|---|
| `MSYNC_USER_DATA=<dir>` | Use a separate profile and library |
| `MSYNC_SCREENSHOT=<png>` | Capture the window after `MSYNC_AUDIT_MS` and quit |
| `MSYNC_SCREENSHOT_JS=<js>` | Run JS in the page before the capture (the CSP forbids `eval`: pass functions) |
| `MSYNC_NET_AUDIT=<json>` | Write the in-app request log after `MSYNC_AUDIT_MS` and quit |
| `MSYNC_AUTOSYNC=1` | Start a sync when the tablet appears |
| `MSYNC_AUDIT_OCR=1` | Run OCR in audit mode too |
| `MSYNC_AUDIT_USB=1` | Run the USB-storage watcher in audit mode too |
| `MSYNC_EXPORT_DIR` / `MSYNC_IMPORT_DIR` | Skip the export / import dialogs |
| `MSYNC_WINDOW_SIZE=WxH` | Window size |
| `MSYNC_ISSUE_LOG=<file>` | **New issue** appends the URL (and what's on the clipboard) to the file instead of opening the browser |

## Sync methods (code map)

| Method | Code |
|---|---|
| USB, automatic (adb backup) | `src/main/backup.ts`, `src/main/sync.ts` (`SyncService.run`), `Library.ingest` |
| USB storage, no developer mode | `src/main/usb-storage.ts` (scan + copy), `src/main/usb-watcher.ts` (8 s poll, auto-import) |
| SD card | `usb-storage.ts` drive-letter scan + `ImportDialog` "Choose folder…" (`src/main/import.ts`) |
| Bluetooth | `android/` (companion) + `src/main/inbox.ts` (watched inbox folder) |

Methods 2–4 import nNote's `.note` backup files through `SyncService.importFrom` → `Library.importNotes` (a partial ingest
that never marks other notebooks removed).

**USB storage on Windows:** Android tablets connect as MTP "portable devices" with no drive letter. `usb-storage.ts` runs
local PowerShell scripts (`-EncodedCommand`) that use the Explorer shell (`Shell.Application`, namespace 17 = This PC):
`SCAN_PS` lists `<device>/<storage>/nNote/**/*.note` with `System.Size` / `System.DateModified`, and `COPY_PS` runs
`CopyHere` into a temp folder, then waits until the expected bytes have arrived (CopyHere is asynchronous). A backup's
fingerprint (names, sizes, dates) is recorded in the `imports` table, so each backup is imported once. From WSL, the same
scripts run through `powershell.exe` interop (temp dir under Windows `%TEMP%`). On Linux, GVFS MTP mounts are read directly.

## New issue (GitHub / GitLab / Gitea)

A browser hand-off, so the app itself stays offline. `src/shared/issue.ts` (pure, unit-tested) validates destinations,
builds the prefilled **New issue** URL and composes the title and body:

| Host | URL |
|---|---|
| GitHub | `<base>/<owner>/<repo>/issues/new?title=…&body=…&labels=a,b` |
| GitLab | `<base>/<group>/<project>/-/issues/new?issue[title]=…&issue[description]=…` (labels as a `/label ~"x"` quick action) |
| Gitea | `<base>/<owner>/<repo>/issues/new?title=…&body=…` (no labels: Gitea takes label ids) |

URLs over 7,500 characters drop the body; the dialog then offers **Copy text**. `src/main/issue.ts` gets the text (through
`ExportService.texts`, so this app's OCR runs first when needed), renders pages at 1× (`ExportService.pagePng`), stacks up to
6 into one PNG on the clipboard (`ClipboardItem`), checks the URL belongs to a configured destination (`isIssueUrlFor`), and
calls `shell.openExternal`. Destinations and folder defaults live in settings (`issueDestinations`, `issueFolders`).

## Companion app (Android)

```bash
gradle -p android assembleRelease   # needs JDK 17, Gradle 8.7 and the Android SDK (platform 34)
adb install android/app/build/outputs/apk/release/app-release.apk
```

CI builds it and checks that the APK requests no permissions. The app lets the user pick nNote's backup folder once
(Storage Access Framework). It bundles the `.note` files into a `.msync` file (a tar of `nNote/<folder>/<title>.note`)
and hands it to Android's Bluetooth sharing.

## Log

`src/main/log.ts` is the app log: `log.info/debug/warn/error(scope, msg)`. Entries are batched every 150 ms to the renderer
(`IPC.logEntries`) and to `<userData>/logs/msync.log`, which rotates to `msync.log.1` past 2 MB. The last 3,000 entries stay in memory.
`console.warn`/`console.error` in the main process are mirrored into it. Scopes in use: `app`, `device`, `sync`, `import`, `usb`,
`inbox`, `ocr`, `export`, `issue`. Debug entries (adb steps, timings, files found) show when **Details** is ticked in the
Log panel. The footer's **Log** and **History** buttons open `BottomDrawer.tsx`, a resizable panel that slides up from the bottom.

## Releases

Push a tag such as `v0.2.0`. `.github/workflows/release.yml` builds the APK (Linux) and the Windows installer and zip
(Windows runner, OCR model cached and verified). It publishes all three with SHA-256 checksums as a GitHub Release.
