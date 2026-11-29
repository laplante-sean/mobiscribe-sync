# Calibration notebooks (on the device, created 2026-11-28)

Used to reverse-engineer the format. Keep them on the device. Re-pull them (`node tools/pull.mjs out/calib`) to
regression-test the parser and renderer after nNote updates.

## "Calibtation Notebook (portrait)" (bookUuid 52d21e74-…)
| page | contents | what it pinned down |
|---|---|---|
| 1 | Blue notepad cover, empty | bg id 69 |
| 2 | One line per pen, top→bottom: ballpoint, pencil, mechanical pencil, fountain, brush, highlighter | penType 1, 20, 21, 0, 8, 22 |
| 3 | 18 colors in picker order | 12 ARGB + palette 0x65…0x6f |
| 4 | Stroke widths 1→15 (14 strokes were recorded: t=2…15) | width model |
| 5 | Line, square, circle, triangle (shape tool) | shape records 5/10/11/12 |
| 6 | Text box, bold+italic larger text box, 5×4 table, link to page 2 | text, table (15) and link records |
| 7 | 3 lines: top removed by stroke eraser, middle cut by the eraser, bottom untouched | eraser = color-0 mask stroke |
| 8 | "Lines" background + handwriting | bg 5 |
| 9 | "Lines with date" | bg 14 |
| 10 | Graph paper | bg 2 |
| 11 | Meeting | bg 12 |
| 12 | TODO | bg 11 |
| 13 | "Layer 1/2/3" each on its own layer | PageInfo layer order |
| 14 | Bookmarked page | page mark "*" + StarTag.json |
| 15 | Notemark "a notemark" | page mark + memo + MemoTag.json |
| 16 | Blank | — |

## "calibration notebook (landscape) 1" (bookUuid e2c67045-…)
| page | contents |
|---|---|
| 1 | Stock cover (bg 76) |
| 2 | "Top Left", "Bottom Left", "Bottom Right", "Top Right" in the corners → coordinates scale by page height (1404) |
