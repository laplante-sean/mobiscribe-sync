<div align="center">

<img src="desktop/build/icon.png" width="96" alt="" />

# MobiScribe Sync & Draw

**Two free, offline Windows apps for the MobiScribe E-Ink tablet: get your handwritten notes onto your computer, and
use the tablet as a pen tablet.**

[![CI](https://github.com/laplante-sean/mobiscribe-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/laplante-sean/mobiscribe-sync/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/laplante-sean/mobiscribe-sync?display_name=tag&sort=semver)](https://github.com/laplante-sean/mobiscribe-sync/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: Windows](https://img.shields.io/badge/platform-Windows%20x64-0078D6)
![Network connections: 0](https://img.shields.io/badge/network%20connections-0-success)

<img src="docs/screenshots/library.png" width="860" alt="Library view with notebooks grouped by folder" />

</div>

## BLUF

| | What it does for you |
|---|---|
| **[MobiScribe Sync](#getting-started)** | Copies every nNote notebook to your computer: press **Sync** with the USB cable in, and you don't touch the tablet. Or use USB storage, Bluetooth or an SD card. Then read your notes, **search your handwriting**, export to PDF, PNG, Markdown or Word, or turn pages into GitHub, GitLab or Gitea issues. |
| **[MobiScribe Draw](#mobiscribe-draw-use-the-tablet-as-a-pen-tablet)** | Turns the tablet into a **pressure-sensitive pen tablet**, like a small Wacom, for any Windows app: Paint, OneNote, Krita, Photoshop. It has pressure, tilt, an eraser and hover, over the USB cable or Bluetooth. |
| **Private by design** | The tablet never needs Wi-Fi. The apps never touch the network: no cloud, no accounts, no telemetry. The tablet apps have no internet permission; their only permission is Bluetooth ("Nearby devices"), asked for when you first use Bluetooth. |
| **Get it** | Download from the [latest release](https://github.com/laplante-sean/mobiscribe-sync/releases/latest). Each app is a separate download, so take only the one you want. |

## MobiScribe Sync

Plug the MobiScribe in with a USB cable and press **Sync**. Every nNote notebook is copied to your computer, and you don't
need to tap anything on the tablet. Don't want developer mode? Sync as a plain **USB storage** device, over **Bluetooth**,
or with an **SD card** ([four ways to sync](#2-pick-a-way-to-sync)).

| | |
|---|---|
| <img src="docs/screenshots/viewer.png" alt="Page viewer drawing a page from the pen data, with layers and both handwriting transcriptions" /> | <img src="docs/screenshots/search.png" alt="Search results matching both transcriptions" /> |
| **Viewer:** pages drawn from the pen data (crisp at any zoom), layers, links, and both handwriting transcriptions side by side. | **Search:** across the tablet's and the app's transcriptions, titles, folders and memos. Hits are highlighted on the page. |

## Features

| | |
|---|---|
| **Sync** | [Four ways](#2-pick-a-way-to-sync): fully automatic over USB (adb), USB storage with no developer mode, Bluetooth (no pairing), or SD card. New backups are imported automatically. |
| **Never lose a note** | Every sync is a full snapshot; unchanged files are stored once. Notebooks deleted on the tablet are kept. |
| **Library** | Folders, covers, page grid, bookmarks, notemarks, and the tablet's trash. |
| **Viewer** | Vector rendering from the pen data, zoom and pan, page backgrounds, layers, clickable links. Light and dark themes (follows your system). |
| **Handwriting text** | The MobiScribe's own conversion **and** this app's offline OCR, side by side. |
| **Log & history** | A live log (footer → **Log**) shows each step of a sync or import as it happens; **History** lists every sync. Also saved to `%APPDATA%\MobiScribe Sync\logs\msync.log`. |
| **Search** | Full text across both transcriptions, titles, folders and memos (Ctrl+K). |
| **Export** | Vector PDF (tablet size, Letter or A4; optionally searchable), PNG (1–3×), Markdown, Word. |
| **Issues** | Turn pages into a [GitHub, GitLab or Gitea issue](#send-notes-to-github-gitlab-or-gitea): text filled in, page picture ready to paste. Each folder can have its own default repository. |

## 100% offline, by design

The desktop app **never makes a network connection, for any reason**. No cloud, no accounts, no telemetry, no update
checks, no downloaded fonts or dictionaries. Your notes go from the tablet to your disk and nowhere else.

This isn't only a policy. It's enforced in independent layers and checked by automated tests:

- **No DNS, no routes out.** Chromium is started so that every hostname fails to resolve and any other traffic goes into a
  dead proxy. Background, component-update and sync networking are switched off.
- **Request firewall.** Every request the app makes is checked, and anything that isn't a local file is cancelled.
- **Strict content policy.** The interface can only load its own bundled files.
- **Nothing that phones home.** The spellchecker (which Electron normally downloads dictionaries for), auto-update, crash
  upload, pop-ups, downloads and permission requests are all disabled.
- **No networking in Node either.** In the app's own processes, `fetch`, HTTP(S), TCP/TLS sockets and DNS throw.
- **No native code that phones home.** The handwriting model runs on ONNX Runtime's **WebAssembly** build, which can't open
  sockets. (The native Windows build was dropped after the audit below caught it opening an HTTPS connection.)
- **Proven by test, at two levels:**
  - `npm run test:netaudit` (runs in CI) launches the app with Chromium's network log and fails on any non-local URL or DNS lookup.
  - `npm run audit:win` runs the **packaged Windows app** through a full sync and handwriting recognition while Windows
    itself records every TCP/UDP socket owned by any of the app's processes. It fails if even one appears. Result:
    **0 sockets, 0 URLs, 0 DNS lookups.**

**New issue** (below) is the one feature that involves another server, and it's a hand-off: the app opens the issue page
in **your browser**, and the browser connects, not the app. You review the issue and press Submit yourself.

The tablet apps have **no internet permission**. Their only permission is Bluetooth ("Nearby devices"), requested the first
time you use Bluetooth. CI checks that they ask for nothing else. Bluetooth is local radio between the tablet and your
computer, not network access.

## Getting started

### 1. Install the app

Download the latest **[release](https://github.com/laplante-sean/mobiscribe-sync/releases/latest)**:

- `MobiScribe-Sync-Setup-<version>.exe`: a per-user installer that doesn't need admin rights, or
- `MobiScribe Sync-<version>-win.zip`: portable; unzip anywhere and run `MobiScribeSync.exe`.

The builds aren't code-signed, so Windows SmartScreen may ask you to confirm (**More info → Run anyway**). Each release
lists SHA-256 checksums. Your notes are stored in `%APPDATA%\MobiScribe Sync\library\`.

### 2. Pick a way to sync

| | Tablet setup | Each sync | Needs |
|---|---|---|---|
| **[1. USB, fully automatic](#1-usb-fully-automatic)** | Developer mode + USB debugging (once) | Plug in, press **Sync** | USB cable, `adb` |
| **[2. Bluetooth](#2-bluetooth)** | Install the tablet app (once) | nNote **Backup all**, then **Start Bluetooth sync** in the tablet app | Bluetooth on both, no pairing |
| **[3. SD card](#3-sd-card)** | Nothing | nNote **Backup all** to the card, put the card in the computer | A model with a card slot |
| **[4. USB storage, no developer mode](#4-usb-storage-no-developer-mode)** | Nothing | Plug in, nNote **Backup all**; it's imported automatically | USB cable |

Everything ends up in the same library, and you can mix methods. Methods 2–4 use nNote's own **Backup all**, which writes one
`<title>.note` file per notebook into an `nNote` folder (mirroring your folders). Importing the same backup again is
safe: unchanged notebooks are skipped.

> **nNote Backup:** in nNote, tap **Notes** → **☰** (top right) → **Backup all** → **OK**, with **Internal memory** selected (choose the SD card instead for method 3).
> This saves every notebook, so you don't need to pick them one by one.

## Ways to sync

### 1. USB, fully automatic

The only method where you don't touch nNote: the app reads nNote's data directly with a standard Android backup over
`adb`, and confirms it on the tablet's screen by itself.

**Get `adb`** (Android Platform Tools). The app finds it automatically, or you can set its path in **Settings**.

- **Windows:** `winget install Google.PlatformTools`
- **Debian / Ubuntu:** `sudo apt install adb`

**Turn on USB debugging** (once). On a MobiScribe WAVE (other models are similar):

1. Open **Settings → About**.
2. Tap **Build number** 7 times. You'll see "You are now a developer".
3. Go to **Settings → System → Developer options** and turn on **USB debugging**.
4. Plug the tablet into the computer. On the tablet, accept **Allow USB debugging?** (tick **Always allow from this computer**).

You can leave Wi-Fi off. USB debugging works over the cable only.

**Sync:** open MobiScribe Sync. The tablet appears in the top bar (e.g. `WAVE · 87%`). Keep it unlocked and press
**Sync**. The first sync of a full tablet takes about half a minute.

### 2. Bluetooth

A small tablet app sends your notebooks to MobiScribe Sync over Bluetooth. There's **no pairing**, and nothing to do on
the computer: while MobiScribe Sync is open, it finds the tablet, takes the notebooks and imports them. A bar under the
top bar shows the transfer.

<img src="docs/screenshots/import.png" width="640" alt="Import dialog: USB storage, SD card, files, and Bluetooth (looking for the tablet)" />

**One-time setup**

1. Download `MobiScribe-Sync-Companion-<version>.apk` from the [release](https://github.com/laplante-sean/mobiscribe-sync/releases/latest)
   and install it on the tablet, either way:
   - with adb: `adb install MobiScribe-Sync-Companion-<version>.apk`, or
   - copy the APK to the tablet over USB (method 4's connection), open it in the tablet's file manager, and allow
     **Install unknown apps** when asked.
2. Open the tablet app, tap **Choose nNote folder**, and select the **nNote** folder.
3. **Don't pair** the tablet with the computer in either one's Bluetooth settings. A paired tablet can't be reached
   this way; MobiScribe Sync finds it on its own. On the computer, Bluetooth only has to be on.

**Each time**

1. In **nNote**, tap **Notes** → **☰** (top right) → **Backup all** → **OK** (with **Internal memory** selected).
2. In the tablet app, tap **Start Bluetooth sync**. The first time, allow **Nearby devices** (and let it turn Bluetooth
   on). Keep the screen open until it says **Done**.
3. On the computer, just have **MobiScribe Sync** open. It looks for the tablet every few seconds, then receives and
   imports the notebooks. A bar under the top bar shows the progress.

By default only notebooks that changed since the last sync are sent. Bluetooth on the tablet is slow (about 30 KB/s), so
a day's changes take seconds to a minute, while a first sync of a full tablet can take ten minutes or more. A dropped link
resumes where it stopped. For big syncs, USB is much faster. To turn Bluetooth sync off on the computer: **Import →
From the tablet over Bluetooth**.

**Used the earlier Bluetooth method** (Windows' **Send or receive files via Bluetooth**)? That's gone, and so is the
Bluetooth inbox folder. Update the tablet app, then remove the pairing on both sides: on Windows, **Settings →
Bluetooth & devices → WAVE → Remove device**; on the tablet, **Settings → Bluetooth → ⚙ next to your computer →
Forget**. Received `.msync` files you still have can be imported with **Import → From files**.

### 3. SD card

For MobiScribe models with a card slot.

1. In **nNote**, tap **Notes** → **☰** (top right) → **Backup all**, choose the **SD card** as the location, and tap **OK**.
2. Put the card in your computer. MobiScribe Sync detects the card's `nNote` folder and imports it automatically. If it
   doesn't, use **Import → Choose folder…** and pick the card (or its `nNote` folder).

### 4. USB storage (no developer mode)

No developer mode, no `adb`, no tablet app: the tablet is just a USB device, like a phone you copy photos from.

1. Plug the tablet into the computer. If the tablet asks what the USB connection is for, choose **File transfer**.
2. In **nNote**, tap **Notes** → **☰** (top right) → **Backup all** → **OK** (with **Internal memory** selected).
3. That's it. While MobiScribe Sync is open, it checks for the tablet every few seconds. When it sees a new backup in the
   tablet's `nNote` folder, it copies and imports it. The top bar shows `WAVE · USB storage`, and **Import** shows what was
   found, with an **Import now** button and a switch to turn automatic import off.

On Windows this goes through the tablet's standard file-transfer connection (MTP), the same one File Explorer uses; on Linux,
through GVFS. Like everything else in the app, it never uses the network.

## Send notes to GitHub, GitLab or Gitea

Turn meeting notes or design sketches into an issue: open a notebook or page and press **New issue…**.

<img src="docs/screenshots/issue.png" width="520" alt="New issue dialog: destination, pages, transcription, title and description" />

1. **Send to:** pick a repository. Add one with **Add…** (GitHub, GitLab or a self-hosted Gitea/GitLab: server address and
   `owner/repo` or `group/project`, plus optional labels). Each nNote folder remembers its own default, so for example
   *Work* notes go to GitLab and *Game design* notes to Gitea. Subfolders follow their parent.
2. **Pages:** this page, a range such as `2-4, 7`, or the whole notebook.
3. **Text from:** the MobiScribe's transcription or this app's. The first handwritten line becomes the title, and every
   page's text becomes the description. Both can be edited.
4. **Open in GitLab** (or GitHub, Gitea): your browser opens the repository's **New issue** page with everything filled in,
   and a picture of the pages is on your clipboard. Click in the description, press **Ctrl+V** to attach it, then **Submit**.

Up to 6 pages are copied as one picture; for more, copy pages one at a time from the dialog. If the text is too long to
fill in through the browser, the dialog gives you a **Copy text** button.

MobiScribe Sync doesn't store tokens or passwords and never connects to the server. You're signed in to GitHub, GitLab
or Gitea in your browser as usual. Manage repositories in **Settings → Issue trackers**.

## Handwriting recognition

Two transcriptions per page, shown as tabs in the viewer:

- **MobiScribe:** the tablet's own conversion (MyScript, done on the tablet and synced along with the notes).
- **This app:** offline recognition on your computer with Microsoft's TrOCR model (MIT). The model ships with the app,
  is never downloaded at runtime, and runs in the background after each sync.

On a hand-checked sample of 168 words, the tablet's own conversion was more accurate (15% word errors vs. 37%). It
sees the pen strokes as they were written, while TrOCR only sees a picture of each line. You choose the default
transcription in Settings, and every text export lets you pick.

## MobiScribe Draw: use the tablet as a pen tablet

MobiScribe Draw is a separate ~100 KB Windows app. It turns the MobiScribe into a USB pen tablet, like a small Wacom.
Windows sees a real pen, so it works in Paint, OneNote, Krita, Photoshop and any other app that takes pen input. You get:

- **Pressure:** 4,096 levels, with a Soft, Normal or Firm pressure setting.
- **Tilt.**
- **Eraser:** flip the pen over.
- **Hover:** moves the cursor without clicking.

It reads the pen about 320 times a second.

**Needs:**
- Windows 10 (version 1809 or later) or Windows 11.
- `adb`.
- Over USB: `adb`, and USB debugging turned on, set up the same way as [USB sync](#1-usb-fully-automatic).
- Over Bluetooth: Bluetooth on the computer; no `adb`, no USB debugging and no pairing.

Like MobiScribe Sync, it never uses the network.

1. Download `MobiScribe-Draw-<version>.exe` from the [release](https://github.com/laplante-sean/mobiscribe-sync/releases/latest)
   and run it. There's nothing to install. It's unsigned, so Windows SmartScreen may ask you to confirm (**More info →
   Run anyway**).
2. Plug in the tablet and click **Start drawing**. The first time, it installs a small drawing-screen app on the tablet
   by itself. The tablet then shows a blank drawing screen that ignores your pen and fingers, so nothing on the tablet
   reacts while you draw.
3. Draw. **Stop drawing** ends it, or tap **Stop** on the tablet with your finger. The app keeps running in the tray.

**Over Bluetooth:** install `MobiScribe-Draw-<version>.apk` on the tablet once, the same way as the Sync tablet app above
(over USB, the Windows app installs it by itself). On the tablet, open **MobiScribe Draw** and tap **Start Bluetooth pen**.
In the Windows app, set **Connection** to **Bluetooth** and click **Start drawing**. It finds the tablet, and reconnects
by itself if the link drops. Don't pair the tablet in Windows' Bluetooth settings: a paired tablet can't be reached
(see below). On Windows 11 the pen runs at about 390 updates a second; Windows 10 keeps a slower link.

Settings:

- **Computer screen:** one of your displays, or all of them. On one display it feels most precise. Across several, small
  movements on the tablet cover a lot of screen.
- **Hold the tablet:** landscape, portrait, or either one upside down. The drawing screen turns to match.
- **Shape:** keep proportions (circles stay round; a frame on the tablet shows the area that maps to the screen) or
  stretch to the whole tablet.
- **Test pen…** opens a scratch canvas that shows the pressure, tilt and eraser that Windows receives.

How it works:

- The Windows app reads the pen's raw digitizer events over `adb` and hands them to Windows as a pen, through Windows'
  pen-injection API.
- Over Bluetooth, the tablet app reads the pen itself and sends each sample to the Windows app over a small Bluetooth LE
  service, which injects it the same way.
- The tablet app has no internet permission. Over USB it never sees the pen data; it only keeps the screen awake and
  blank. Bluetooth needs the **Nearby devices** permission, asked for when you first start the Bluetooth pen.
- The buttons on the tablet's drawing screen respond to your finger only, so the pen can't press them by accident.
- The tablet's pen has only a tip and an eraser end, so there are no side-button settings.
- Why not a standard Bluetooth pen that needs no app on the computer? We tried it. Windows paired, but once paired it
  could never reconnect to this tablet, and it listed the tablet as an audio device. Unpaired connections always work, so
  the Windows app does the connecting.

## Development

```bash
cd desktop
npm install            # also fetches the OCR model once (~240 MB, SHA-256 verified) into resources/models/
npm run dev            # run the app with hot reload
npm test               # unit tests
npm run test:netaudit  # build + prove the app makes no network requests
npm run dist           # Windows installer + zip in desktop/dist/
```

The Android apps (the Sync companion and the Draw tablet app) are one plain Gradle project in [`android/`](android/)
(`gradle -p android assembleRelease`). MobiScribe Draw for Windows is in [`windows/draw/`](windows/draw/) and builds with the
C# compiler that ships with Windows (`windows\draw\build.ps1`). See
[docs/development.md](docs/development.md) for building from WSL, the Windows network audit and the release process,
and [docs/nnote-format.md](docs/nnote-format.md) for the reverse-engineered nNote file format.

## License

[MIT](LICENSE). Not affiliated with MobiScribe or nNote.
