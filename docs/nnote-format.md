# nNote on-disk format (MobiScribe WAVE, `ntx.note2` v9.0.4)

Reverse-engineered from real data plus a calibration notebook (2026-11-28). **Not** from decompiled
source: jadx was not run. Everything is big-endian Java `DataOutputStream` encoding:
`int` = 4 bytes, `long` = 8, `float` = IEEE-754 4 bytes, `UTF` = u16 length + modified-UTF-8 bytes, `byte`/`bool` = 1.

Reference implementation: [`tools/lib/nnote.mjs`](../tools/lib/nnote.mjs).
Status markers: ✅ verified against device renders · 🟡 provisional (few samples) · ❓ unknown.

## ⚠️ Coordinate system ✅
**All coordinates (strokes, shapes, text, tables, links) are normalized by the page HEIGHT on both axes.**
- Portrait (1404×1872 px): `px = x * 1872`, `py = y * 1872`. x ranges 0..0.75.
- Landscape (1872×1404 px): `px = x * 1404`, `py = y * 1404`. x ranges 0..1.333.

Phase 0 wrongly assumed `x * width`. That squashed everything 25% horizontally, and nobody noticed until the calibration overlay.

## Getting the data ✅
Notebooks live in nNote's private dir `/data/user/0/ntx.note2/`. nNote has `allowBackup=true` and `targetSdk=30`, so
`adb backup -noapk ntx.note2` includes it.
- Android shows a confirmation activity (`com.android.backupconfirm`). Its buttons report `[0,0][0,0]` bounds in
  `uiautomator dump`, so press `KEYCODE_TAB` until `…:id/button_allow` has `focused="true"`, then press `KEYCODE_ENTER`.
  Focus order: password field → deny → allow.
- Leave the password empty (encryption `none`). A keyguard (lock screen) would block this.
- About 22 s for 11 MB.

### `.ab` container
`"ANDROID BACKUP\n5\n1\nnone\n"` followed by a zlib stream that inflates to a POSIX tar. Paths are under `apps/ntx.note2/`:
| path | content |
|---|---|
| `db/NoteFolderPathList` | SQLite (Room): notebooks and folders |
| `sp/ntx.note2_preferences.xml` | app prefs (pen settings, current folder) |
| `f/recentNote.json` | recent notebooks (title, path, size, first page) |
| `f/StarTag.json` | **bookmarks**: `{StarTagDataMap:{<bookUuid>:[{BookName,BookUUID,Memo,Page(0-based),PageUUID}]}}` ✅ |
| `f/MemoTag.json` | **notemarks**: `{MemoTagDataMap:{<bookUuid>:[{…,Memo,Page,PageUUID,tagNameList}]}}` ✅ |
| `f/quickDateNote.json` | `DateNoteDataMap` (empty) ❓ |
| `f/notebook_<bookUuid>/…` | one dir per notebook |
| `ef/attachments/` | inserted images (empty so far) ❓ |

## SQLite `NoteFolderPathList` ✅
- `BookList(bookUuid PK, folderId, bookPath, bookTitle, isLandscape, createTime ms, modifiedTime ms, isDeleted)`.
  `bookPath` is like `/Work/`. `isDeleted=1` means it's in the recycle bin.
- `FolderList(id, fullPath, folderName, createTime, modifiedTime)`. Special folders: `/`, `RECYCLE/`, `CALENDAR/`.
- `RecycleList(id, recycleDataJson, deleteTime, type, title, restorePath, size)`.

## Notebook directory `notebook_<bookUuid>/`
| file | meaning |
|---|---|
| `index` | ordered page list ✅ |
| `page_<pageUuid>.page` | page settings: marks, background, orientation, memo, links ✅ |
| `PageInfo_<pageUuid>.PageInfo` | the page's layers ✅ |
| `layer_<layerUuid>.layer` | vector content ✅ |
| `OcrResult_<pageUuid>.json` | on-device MyScript OCR `{"en_US":[text, tsString]}` ✅ |
| `fastShow_<pageUuid>.png` | full page composite, dithered, RGBA, page size ✅ |
| `strokeView_<layerUuid>.png` | **strokes only** of a layer (no shapes or text), RGBA ✅ |
| `layerView_…`, `t*` PNGs | other caches |
| `custom_bg_mapping.json` | `{}` so far ❓ |

### `index` ✅
`int version(8) · int pageCount · UTF pageUuid × pageCount` (display order) · … (title etc. ❓; use the DB instead).

### `PageInfo_<page>.PageInfo` ✅
`int layerCount · UTF layerUuid × n` (bottom → top, verified with 3 layers) `· UTF activeLayerUuid`.

### `page_<page>.page` ✅
```
int   version (0x12)
UTF   pageUuid
int   1
int   markCount
  mark × markCount: int kind(1) · UTF text ("*" = bookmark, else the notemark memo) · long timeMs · int 0
int   0 · int 0
int   backgroundId        # see table below
int   0 · byte 0
float aspect              # 0.75 portrait, 1.3333 landscape
int   0 · UTF tag ("na" or "", ❓) · int 0
UTF   memo                # notemark memo text, or ""
int   0
UTF   createTime          # decimal ms as a string
int   linkCount
  link × linkCount:
    int kind(1) · int 0x17 ❓
    float l, r, t, b                  # hotspot rect (normalized by page height)
    UTF linkId · UTF targetPageUuid · UTF label ("")
    int textSize(16) · u32 color · int 0
```
Background ids seen: `0` blank, `2` graph, `5` lines, `11` TODO, `12` meeting, `14` lines with date,
`69` blue notepad cover, `73`, `76` (landscape cover), `77` (covers). The device doesn't draw links in `fastShow`.

**Rendering backgrounds** ✅: no id → artwork mapping is needed. Take `fastShow_<page>.png`, mask out the ink
(the union of the page's `strokeView_*` alpha **plus** our own vector render of shapes and text, dilated a
few px), and inpaint the holes. This gives an exact background for every template and cover, including
custom ones. It's verified on covers, graph, lines, meeting, TODO and landscape (see `tools/` for the approach; it'll be ported in Phase 3).

### `layer_<layer>.layer` ✅
```
int   version (1)
UTF   layerUuid
UTF   name ("Layer1", "Layer2", …)
bool  visible
…     8 object lists (each: int count + records)   🟡 order not fully pinned down (see below)
int   strokeCount + stroke × strokeCount           # always last, runs exactly to EOF
```
**Object list order** 🟡: in a shapes layer the counts were `[0, 0, 0, line, rect, oval, triangle, 0]`. In the
text+table layer they were `[0, text, 0, 0, 0, 0, table]` (one fewer list), which is inconsistent. The parser therefore reads
lists generically. Each record is self-describing, and the stroke list is recognized because it parses exactly to EOF.
An unknown record throws `UnsupportedFormat`, and the app should fall back to the `fastShow` PNG.

**Object records** ✅ (each verified against the device render):
| object | layout |
|---|---|
| text box | `int 2 · int 4 · float l,r,t,b · UTF text · int size · u32 color · byte bold · byte italic · byte ? · byte ?` |
| shape header | `int a · u32 color · int thickness · int shapeId`, then by id: |
| line (5) | `float x1,y1,x2,y2 · byte ? · byte ?` (probably arrowheads) |
| rectangle (10) | `float l,r,t,b · int n(4) · (float x,y) × n` |
| oval (11) | `(float x,y) × 4`: bottom, top, right, left extreme points |
| triangle (12) | `(float x,y) × 3` |
| table (15) | `float l,r,t,b · int nRowDiv · int nColDiv · float rowDiv × n · float colDiv × n` (fractions of the box; 4 rows × 5 cols ⇒ 3 and 4 dividers) |

Text rendering: font px ≈ `size × 3.5`, with an inner padding of about `0.005H` horizontally and `0.013H` vertically. Wrap to the box width.
The device uses a Roboto-like sans font.

**Stroke record** ✅
```
int kind (4) · u32 color · int thickness · int penType · int pointCount · int stride (20)
point × pointCount: float x · float y · float pressure(0..1) · float tiltA · float tiltB
```
- **penType**: `0` fountain pen · `1` ballpoint · `8` brush · `20` pencil · `21` mechanical pencil · `22` highlighter.
- **thickness**: the UI sizes 1–15 are stored as 2–15 (size 1 appears to be stored as 2 🟡). The brush stored 33 and the highlighter 20.
- **Width model (device px)**: ballpoint `t·(0.7+0.6p)` · fountain `t·(0.1+0.8p)` · brush `t·(0.05+0.25p)` ·
  pencil `≈t·1.4`, grainy · mechanical pencil `≈t` · highlighter `t`, translucent band.
- **color**: ARGB when alpha ≠ 0. The 18-color picker gives 12 ARGB colors: `ff000000 ff555555 ff888888 ffaaaaaa ff666666 ffffffff
  ffff0000 ff00ff00 ff0000ff ff00ffff ffff00ff ffffff00`. It also gives **6 palette indices** (alpha 0) that the device dithers as
  50% black + 33% primary A + 17% primary B:
  `0x65 #55002b maroon · 0x67 #2b0055 purple · 0x69 #002b55 navy · 0x6b #00552b green · 0x6d #2b5500 olive · 0x6f #552b00 brown`.
  Pencils store `0x63` and the highlighter stores `0x95` by default (rendered `#202020` and `#a0a0a0`).
- **color `0x00000000` = an eraser stroke** (the "eraser" tool). It erases everything drawn *before* it in the same
  layer, so render it as a mask. The stroke eraser deletes strokes outright, so it leaves nothing in the file.
- The `ff666666` color renders dotted or grainy on the device ❓ (cosmetic).

## Open items
- Inserted images (not sampled), and the unknown bytes in the text, line and link records.
- The exact order of the object lists (the generic parser makes this non-blocking).
- Pencil grain and the `ff666666` texture are cosmetic.

## nNote's own backup: `<title>.note` files ✅
nNote's **Backup** (to internal storage or an SD card) writes one file per notebook to `nNote/<folder>/<title>.note`, mirroring
nNote's folders. Each file is a **plain POSIX tar of `notebook_<uuid>/…`**: the same files as in the app's private storage
(index, page, PageInfo, layers, OcrResult, PNG previews). There's no database. The title, dates and orientation come from
the `index` tail:

```
int version (8) · int n · UTF pageUuid × n
int currentPage            # last viewed page (0-based)
UTF title
long createTime · long modifiedTime   # ms
UTF notebookUuid
int 1 · int 0 · int 0 · int 0
byte landscape             # 1 = landscape
2 bytes ? · UTF currentPageUuid · …
```
`parseIndexMeta()` in `desktop/src/main/nnote/format.ts` reads it. The folder comes from the file's path under `nNote/`.

## Companion-app bundle: `*.msync`
A tar of `nNote/<folder>/<title>.note` entries (GNU long names for paths over 100 bytes), written by the Android
companion app and imported by the desktop app (`notesFromBundle()`).
