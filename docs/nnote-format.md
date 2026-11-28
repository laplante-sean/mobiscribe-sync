# nNote on-disk format (MobiScribe WAVE, `ntx.note2` v9.0.4)

Reverse-engineered from real data (Phase 0, 2026-11-28). **Not** from decompiled source: jadx was
not run. Everything is big-endian Java `DataOutputStream` encoding:
`int` = 4 bytes, `float` = IEEE-754 4 bytes, `UTF` = u16 length + modified-UTF-8 bytes, `bool` = 1 byte.

Reference implementation: [`tools/lib/nnote.mjs`](../tools/lib/nnote.mjs).
Status markers: ✅ verified against device renders · 🟡 provisional (few samples) · ❓ unknown.

## Getting the data

Notebooks live in nNote's private dir `/data/user/0/ntx.note2/`, which no other app or the adb shell can read.
nNote has `allowBackup=true` and `targetSdk=30`, so **`adb backup -noapk ntx.note2`** includes it. ✅

- Android shows a confirmation activity (`com.android.backupconfirm`). Its buttons report `[0,0][0,0]`
  bounds in `uiautomator dump`, so tapping by bounds doesn't work. **Keyboard focus does**: send
  `KEYCODE_TAB` until `com.android.backupconfirm:id/button_allow` has `focused="true"`, then
  `KEYCODE_ENTER`. Focus order: password field → deny → allow. ✅
- Leave the password empty: the stream is then `none` encryption.
- A device locked with a keyguard blocks this. The device in use has no lock screen.
- About 20 s for a 10 MB backup over USB.

### `.ab` container ✅
```
"ANDROID BACKUP\n" "5\n" "1\n" "none\n"   # magic, version, compressed, encryption
<zlib stream>                               # inflates to a POSIX tar
```
Tar layout (under `apps/ntx.note2/`):
| path | content |
|---|---|
| `_manifest` | backup manifest |
| `db/NoteFolderPathList` | SQLite (Room) DB: notebooks and folders ✅ |
| `sp/ntx.note2_preferences.xml` | app prefs (pen settings, current folder) |
| `f/recentNote.json` | recent notebooks with title, path, size, first page ✅ |
| `f/MemoTag.json`, `f/StarTag.json`, `f/quickDateNote.json` | tag maps (empty so far) ❓ |
| `f/notebook_<bookUuid>/…` | one dir per notebook (below) |
| `ef/attachments/` | external-files attachments (empty so far) ❓ |

## SQLite `NoteFolderPathList` ✅
- `BookList(bookUuid PK, folderId, bookPath, bookTitle, isLandscape, createTime ms, modifiedTime ms, isDeleted)`.
  `bookPath` is the folder path like `/Work/`. `isDeleted=1` means it's in the recycle bin (folder `RECYCLE/`).
- `FolderList(id, fullPath, folderName, createTime, modifiedTime)`. The full folder path is `fullPath + folderName`.
  The special folders are `/` (root), `RECYCLE/`, and `CALENDAR/`.
- `RecycleList(id, recycleDataJson, deleteTime, type, title, restorePath, size)`.

## Notebook directory `notebook_<bookUuid>/`
| file | meaning |
|---|---|
| `index` | ordered page list ✅ (and more metadata ❓) |
| `page_<pageUuid>.page` | per-page settings: background template, aspect 🟡 |
| `PageInfo_<pageUuid>.PageInfo` | the page's layer list ✅ |
| `layer_<layerUuid>.layer` | **vector ink** ✅ |
| `OcrResult_<pageUuid>.json` | MyScript OCR text done on the device ✅ |
| `fastShow_<pageUuid>.png` | 1404×1872 RGBA full composite (background + ink) ✅ |
| `strokeView_<layerUuid>.png`, `layerView_…` | ink-only renders of a layer, RGBA ✅ |
| `t*` prefixed PNGs | thumbnail/temporary variants (same size) |
| `custom_bg_mapping.json` | `{}` so far ❓ |

### `index` ✅ (first part)
```
int  version          # 8 seen; one older/deleted notebook has a different layout after this
int  pageCount
UTF  pageUuid × pageCount   # display order
...  title UTF, createTime long, modifiedTime long, notebook uuid, ...   (❓ not needed, the DB has these)
```

### `PageInfo_<page>.PageInfo` ✅
```
int layerCount
UTF layerUuid × layerCount   # bottom → top (assumed; only 1 layer seen)
UTF activeLayerUuid
```

### `page_<page>.page` 🟡 (108 bytes)
```
int  version (0x12)
UTF  pageUuid
int  1, int 0, int 0, int 0
int  backgroundId     # template id: 0, 0x0b, 0x0c, 0x0e, 0x45, 0x49, 0x4d seen
int  0
byte 0
float aspect          # width/height: 0.75 portrait, 1.3333 landscape
...  int, int, UTF ("na" or ""), zeros, UTF createTime (decimal ms string), int
```
The background templates are vector drawables in the APK (`res/drawable*/vector_page_bg_*.xml`,
binary XML). The id → drawable mapping is ❓.

### `layer_<layer>.layer` ✅
```
int   version (1)
UTF   layerUuid
UTF   name ("Layer1")
bool  visible
int × 3  unknown list counts (always 0 so far) ❓   -> the parser fails loudly if non-zero
int   shapeCount
  shape × shapeCount 🟡 (34 bytes; one sample, a straight line):
    int type (2) · u32 color ARGB · int thickness · int style (5)
    float x1, y1, x2, y2 (normalized) · byte, byte
int × 4  unknown list counts (always 0 so far) ❓   -> fails loudly if non-zero
int   strokeCount
  stroke × strokeCount:
    int kind        # always 4
    u32 color       # ARGB, e.g. 0xff000000. Values with alpha 0 (0x67, 0x69, 0x6d) are NOT ARGB (see below)
    int thickness   # 2, 6, 7, 8, 15 seen (pen size setting)
    int penType     # always 1 so far
    int pointCount
    int stride      # always 20 (bytes per point)
    point × pointCount: float x, float y, float pressure, float a, float b
```
- `x`, `y` are normalized 0..1 of page width and height (portrait 1404×1872 px). Verified pixel-exact against `strokeView_*.png`. ✅
- `pressure` is 0..1. It ramps up at the start of a stroke and drops at the end. ✅
- `a`, `b` are constant within a stroke: a ≈ 0.38–0.76, b ≈ 1.6–1.8. Probably pen tilt/orientation in radians. Not needed for rendering. 🟡
- The file ends exactly after the last stroke, so the parser checks there are no trailing bytes. ✅
- The eraser removes or splits strokes in the file. Nothing erased shows up.

#### Open items
- **Alpha-0 colors** (`0x00000067`, `0x69`, `0x6d`): they render on the device as dark purple, navy, and dark
  grey with what looks like a heavier or filled brush. They are probably a palette index or a different tool (brush/marker).
  Plan: a calibration notebook with one stroke per tool and color.
- **Stroke width curve**: the device renders thicker than `thickness × 0.6 × (0.5 + pressure)`. Calibrate in Phase 3.
- **Unknown lists** (3 before shapes, 4 after): likely images, text boxes, and other insertables. Need samples.
- **Shapes**: only a straight line has been seen. Rectangles, circles, and so on need samples.
- **Background templates**: decide between mapping ids to our own SVG renditions of lines/grid/dots, or extracting from the device `fastShow` PNG.

## OcrResult ✅
```json
{"en_US": ["<recognized text with \n line breaks>", "<ms timestamp string>"]}
```
This is MyScript output from nNote's on-device "convert". It's decent on neat handwriting and returns garbage on drawings.
It's a useful free search signal, but it's not a replacement for our own OCR.
