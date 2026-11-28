# MobiScribe Sync — Plan

## Context
You want to take work meeting notes on a MobiScribe WAVE (E-Ink) while keeping it off WiFi, and sync every notebook to a desktop app that never touches the network. The desktop app will view the notes, run OCR, support search, and export to PDF/DOCX/etc. The repo is empty apart from README.md. We work one phase at a time and you test between phases. You handle all commits.

### What I found on the device (read-only probe)
- Model WAVE (`E70P24`), Android 12 / SDK 31, `armeabi-v7a`, user build, not rooted (`ro.debuggable=0`, no `su`).
- adb.exe lives at `/mnt/c/Users/<you>/AppData/Local/Microsoft/WinGet/Packages/Google.PlatformTools_Microsoft.Winget.Source_8wekyb3d8bbwe/platform-tools/adb.exe`. It is not on the WSL PATH. Pull destinations must be Windows paths (`wslpath -w`).
- Notes app: `ntx.note2` "nNote" v9.0.4, a system app in `/system/app/nNote`, sharing the uid `ntx.shared` with `com.ntx.npaper`. **Notebooks live in the private `/data/user/0/ntx.note2`**, which neither shell nor any other app can read.
  - Room DB tables include `BookList(bookUuid, folderId, bookPath, bookTitle, isLandscape, createTime, modifiedTime, isDeleted)`, `FolderList` and `RecycleList`. Notebook dirs use the prefix `notebook_`. There are `DIRECTORY_NOTE_BACKUP` and `DIRECTORY_NOTE_CONVERT` constants, a `backupAllNoteBook`/`backupToTar` code path, and MyScript (JIIX) OCR on the device.
  - `allowBackup=true` and `targetSdk=30`, so **`adb backup ntx.note2` should include the app data** (Android 12 only blocks apps that target 31+).
  - Exported provider `ntx.note2.database.provider` exists. A bare query crashed its process, so we don't poke it any further.
  - The app ships cloud services (Dropbox, Evernote, MobiCloud, MQTT). This supports your instinct to stay offline.
- `/sdcard/nNote` exists and is empty. It is probably the local backup/convert target.

**Consequence:** a custom on-device app can't read the notebooks. For USB, the desktop app can do everything over adb, so no device app is needed.

**Your question: can the desktop app back up without anyone touching the device?** Very likely yes. The adb shell user is in the `input` group, so the desktop can:
1. wake the screen (`input keyevent WAKEUP`),
2. start `adb backup -noapk ntx.note2 com.ntx.npaper -f <path>` (or stream it with `exec-out`),
3. poll `uiautomator dump` until the confirmation screen appears, find the "Back up my data" button by resource-id or text, and `input tap` its center.

Phase 0 tests this for real. Fallbacks: drive nNote's own "Backup all" UI the same way, or look for an exported service or broadcast that triggers the backup headlessly (we'd find it in the decompiled manifest). One caveat: a device lock-screen PIN would block step 3, so we detect that and tell the user.

## Decisions (from your answers)
- **USB only, no device app.** The desktop drives adb. Bluetooth comes later, and it would need a small device app that reads nNote's *own* `/sdcard` backups, since adb isn't available over BT.
- **Production target:** Windows. Development happens in WSL, with Electron running under WSLg.
- **ADB:** use the installed adb.exe. Auto-detect WinGet, Android SDK and PATH locations, with a path override in settings.
- **OCR:** a local ML handwriting model (ONNX) run through `onnxruntime-node`. The model files are bundled in the app.

## Stack
- Electron + electron-vite + TypeScript + React for the renderer.
- `better-sqlite3` for the library index, with FTS5 for search.
- Main/renderer IPC goes through a typed preload bridge, with `contextIsolation` on and `nodeIntegration` off.
- Exports: vector PDF (`pdf-lib`, or Electron `printToPDF` of rendered SVG), PNG, Markdown, and DOCX (`docx`).
- `vitest` for unit tests, plus Playwright-for-Electron smoke tests later.
- Packaging: electron-builder producing a Windows NSIS installer or portable build, with auto-update disabled.

### Hard no-network rule (built in from day 1, enforced in code and tests)
- `session.webRequest.onBeforeRequest` cancels anything that isn't `file:`, `app:` (a custom protocol), `devtools:` or `data:`/`blob:`.
- `app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND')` and a proxy pointed at an invalid host, as a second layer.
- Strict CSP (`default-src 'self'`). No remote fonts or CDNs. All assets and the OCR model are bundled.
- Spellchecker disabled, because Electron downloads hunspell dictionaries from Google. Also: no `autoUpdater`, no crashReporter upload, and no telemetry dependencies.
- The build disallows packages with `postinstall` downloads at runtime. The OCR model is fetched once at *dev/build* time into `resources/`, never at runtime.
- A test launches the app with a request logger and asserts that zero network attempts are made.

## Repo layout (target)
```
AGENTS.md                 # progress log, lessons, how to resume (source of truth for agents)
CLAUDE.md                 # one-liner: "See AGENTS.md"
docs/nnote-format.md      # reverse-engineered backup + notebook format
tools/                    # dev-only spike scripts (adb probing, backup, extract)
desktop/                  # Electron app
  src/main/               # adb client, sync, parser, library db, ocr, export, net-lockdown
  src/preload/
  src/renderer/           # React UI
  resources/models/       # bundled OCR model (gitignored if large; fetched by script at build time)
```

## Phases (each ends with you testing; I update AGENTS.md at the end of every phase)

### Phase 0 — Discovery spike (no UI)
- Create `AGENTS.md` and `CLAUDE.md`.
- `tools/adb.ts` (or a `.sh`): locate adb.exe, `devices`, and convert WSL↔Windows paths.
- Try `adb backup -noapk ntx.note2` with the auto-confirm via `uiautomator dump` + `input tap`. Then parse the `.ab` file: a 24-byte "ANDROID BACKUP" header followed by zlib-compressed tar. Extract it and list its contents.
- Also try nNote's own "Backup all" (you trigger it once by hand) and inspect what lands in `/sdcard/nNote`.
- Decompile nNote with jadx, which we download once into the scratchpad as a dev tool and never ship. Document the on-disk notebook format in `docs/nnote-format.md`: page files, stroke encoding (points, pressure, pen type, width, color), templates/backgrounds, page sizes, inserted images, any stored MyScript text, and exported intents/services.
- **Exit criteria:** one command pulls all notebooks to the laptop without touching the device, and the format is understood well enough to render strokes.

### Phase 1 — Desktop skeleton + lockdown
- Scaffold electron-vite + React + TS in `desktop/`. Add the network lockdown module and the no-network test.
- An adb service in main (detect device, model and battery) and a "Device: connected" indicator in the UI.
- Verify: `npm run dev` under WSLg shows the window and the connected device, and the network test passes.

### Phase 2 — Sync engine
- "Sync" button → `backup.ts`: wake, start the backup, auto-confirm, stream to a temp file, parse and extract.
- A library under `userData/library/`, with one folder per `bookUuid` holding the raw files and the metadata from BookList/FolderList. Snapshots are kept, so sync never destroys earlier versions, and deleted-on-device notebooks are only marked as deleted.
- An SQLite index for notebooks, folders, pages and sync history. Progress events go to the UI.
- Verify: sync twice. The second sync should be incremental with no duplicates, and the notebook list should match what's on the device.

### Phase 3 — Parser + viewer
- A TS parser for the stroke format, with unit tests against real fixture files from your device (anonymized or sample notebooks).
- A renderer that turns pages into SVG (vector, crisp at any zoom) and caches PNG thumbnails.
- UI: folder/notebook sidebar, page thumbnail grid, page viewer with zoom/pan, and dark/light themes.

### Phase 4 — Export
- Export a notebook, a page range, or a single page to vector PDF and PNG.
- After Phase 5, also Markdown and DOCX that include the OCR text, plus an optional "searchable PDF" with an invisible text layer.

### Phase 5 — OCR (local)
- Group strokes into lines using the vector geometry (a cleaner signal than pixels). Rasterize each line and run a handwriting recognition ONNX model (e.g. TrOCR-small-handwritten, converted) through `onnxruntime-node` in a worker thread.
- Import nNote's MyScript conversion text if Phase 0 finds that it's stored.
- Store per-page text with bounding boxes. Process in the background after each sync, with re-OCR and manual correction available per page.

### Phase 6 — Search
- FTS5 over titles, folders, OCR text, and the tags/memos nNote stores (`MemoTagData`/`StarTagData`). Results highlight the hit's region on the page.

### Phase 7 — Windows packaging
- An electron-builder Windows build with the model bundled and nothing downloaded at runtime. Run the network audit on the packaged app, possibly also watching with Windows Resource Monitor or a firewall rule.

### Phase 8 (later) — Bluetooth
- A small Android app (Kotlin, minSdk 27, armv7) that reads nNote backup archives from `/sdcard/nNote` and serves them over BT RFCOMM to the desktop (Node BT bindings on Windows). Kept for later.

## Verification (overall)
- Every phase has a manual test step for you plus `npm test` (vitest), using real fixture notebooks from the device.
- The no-network test runs in CI/locally on every phase from Phase 1 on.
- End-to-end check: write on the device → press Sync on the desktop without touching the device → the new page shows up, rendered, searchable by its handwritten words, and exportable to PDF.

## Risks / open items
- An `adb backup` confirmation layout that differs on this firmware, or a lock-screen PIN. Fallback: drive nNote's own backup UI.
- A proprietary or obfuscated stroke format. jadx plus real samples should handle it.
- Handwriting OCR quality and model size (~250–350MB). We pick the model in Phase 5 based on accuracy on your handwriting.
