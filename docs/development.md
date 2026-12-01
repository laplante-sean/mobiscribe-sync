# Development

## Layout

| Path | What |
|---|---|
| `desktop/` | Electron app (electron-vite, React, TypeScript, `node:sqlite`, vitest) |
| `android/` | One Gradle build with both Android apps (plain Java, no dependencies, no permissions) |
| `android/sync-companion/` | MobiScribe Sync's Bluetooth companion app (`local.mobiscribe.sync.companion`) |
| `android/draw/` | MobiScribe Draw's tablet app: a blank drawing screen (`local.mobiscribe.draw`) |
| `windows/draw/` | MobiScribe Draw for Windows (C# 5, WinForms, no dependencies) |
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
| Bluetooth | `android/sync-companion/` + `src/main/inbox.ts` (watched inbox folder) |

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

## Android apps

```bash
gradle -p android assembleRelease   # builds both; needs JDK 17, Gradle 8.7 and the Android SDK (platform 34)
adb install android/sync-companion/build/outputs/apk/release/sync-companion-release.apk
adb install android/draw/build/outputs/apk/release/draw-release.apk   # MobiScribe Draw installs this by itself
```

`JAVA_HOME` must point to JDK 17, because Gradle 8.7 can't run on newer JDKs. Set `ANDROID_HOME`, or add a `local.properties`
with `sdk.dir=…`. CI builds both apps and checks that neither APK requests permissions. Release builds are signed
with the debug key, which CI generates fresh, so each release has a different signature. To update the companion,
uninstall it first. MobiScribe Draw handles that itself.

### Sync companion

The user picks nNote's backup folder once (Storage Access Framework). The app bundles the `.note` files into a `.msync` file (a tar of `nNote/<folder>/<title>.note`)
and hands it to Android's Bluetooth sharing.

## MobiScribe Draw

A USB pen tablet built from three parts:

- **Tablet:** `android/draw/`. `SurfaceActivity` is a full-screen view with no permissions. It swallows touch, pen and
  hover events so nothing else on the tablet reacts. It also keeps the screen on, takes its orientation and the
  active area from intent extras, and draws the frame.
- **Pen data:** the Windows app streams the digitizer's raw evdev events with `adb exec-out cat /dev/input/eventN`. The
  adb shell user is in the `input` group, so this needs no root and no Android permission.
- **Windows:** `windows/draw/` injects the events as a pen with `CreateSyntheticPointerDevice(PT_PEN)` and
  `InjectSyntheticPointerInput` (Windows 10 1809+).

| File | What |
|---|---|
| `src/Adb.cs` | Finds adb (WinGet, Android SDK, `PATH`, or a path override). Finds the pen with `getevent -lp`, reads the display rotation, and hashes the installed APK. |
| `src/Session.cs` | Installs or updates the tablet app when its SHA-256 differs from the embedded copy, then starts the drawing screen. Parses `struct input_event` (16 bytes on 32-bit ABIs, 24 on 64-bit) and emits a frame on each `SYN_REPORT`. A watchdog stops the session when the drawing screen is left. |
| `src/Mapping.cs` | Maps raw digitizer coordinates to the view the same way Android does for each rotation, then to the active area and the screen. Also tilt rotation and the pressure curve. `SelfTest()` checks it all. |
| `src/PenInjector.cs` | Pointer state machine: hover, down, update, up, leave. Eraser via `PEN_FLAG_INVERTED`/`ERASER`. Hand-laid x64 structs: `POINTER_TYPE_INFO` is 152 bytes. |
| `src/MainForm.cs`, `src/PenTestForm.cs` | Window and tray icon. The **Test pen…** canvas reads `WM_POINTER*` back from Windows. |

WAVE digitizer (`Wacom_I2C_Digitizer`):

- **Range:** X 0–1871, Y 0–1403 (the screen's natural landscape orientation), pressure 0–4095.
- **Tilt:** in whole degrees.
- **Keys:** `BTN_TOOL_PEN` for hover, `BTN_TOOL_RUBBER` for the eraser end, `BTN_TOUCH`. It also declares `BTN_STYLUS*`, but the pen has no side buttons.
- **Rate:** about 324 reports per second.

Points injected with `InjectSyntheticPointerInput` are measured from the **virtual screen's** top-left corner, not the
primary display's. `PenInjector` subtracts `SM_XVIRTUALSCREEN`/`SM_YVIRTUALSCREEN`. Without that, everything lands
offset whenever a display sits left of or above the primary one. To check the mapping on a given machine, run
`MobiScribe-Draw.exe --probe`. It hovers the pen over each display's corners and center and prints where the cursor
went. Pen hover doesn't always move the cursor, so a reading that stays put isn't conclusive.

```powershell
powershell -ExecutionPolicy Bypass -File windows\draw\build.ps1 -Apk android\draw\build\outputs\apk\release\draw-release.apk
```

This builds `windows/draw/bin/MobiScribe-Draw.exe` with `csc.exe` from .NET Framework 4.x, which is part of Windows, so it
needs no SDK and no NuGet. It embeds the APK, then runs `--selftest`. The script also works from WSL through
`powershell.exe` with `wslpath -w` paths. Without `-Apk`, the exe expects the tablet app to be installed already.

## Log

`src/main/log.ts` is the app log: `log.info/debug/warn/error(scope, msg)`. Entries are batched every 150 ms to the renderer
(`IPC.logEntries`) and to `<userData>/logs/msync.log`, which rotates to `msync.log.1` past 2 MB. The last 3,000 entries stay in memory.
`console.warn`/`console.error` in the main process are mirrored into it. Scopes in use: `app`, `device`, `sync`, `import`, `usb`,
`inbox`, `ocr`, `export`, `issue`. Debug entries (adb steps, timings, files found) show when **Details** is ticked in the
Log panel. The footer's **Log** and **History** buttons open `BottomDrawer.tsx`, a resizable panel that slides up from the bottom.

## Releases

Push a tag such as `v0.2.0`. `.github/workflows/release.yml` builds both APKs (Linux). Then the Windows runner builds
the Sync installer and zip (OCR model cached and verified) and `MobiScribe-Draw-<tag>.exe`, with the Draw APK
embedded. It publishes all five files with SHA-256 checksums as a GitHub Release.
