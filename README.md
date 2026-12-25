# SN Studio

English | [简体中文](README.zh-CN.md)

An unofficial browser studio for StarNote `.note` notebooks: recolour, filter, write, print, and
export to PDF, PNG, SVG, or JSON. Everything runs locally on your device and works offline after one
visit.

SN Studio is not made by or affiliated with the makers of StarNote.

## Getting started

1. Export a notebook from StarNote as a `.note` file.
2. Drop the file onto SN Studio or click **Choose .note files** (multiple notebooks can be open at
   once).
3. Recolour, filter, edit, or rearrange pages, then print, export, or save back to `.note`.

## Privacy

Nothing leaves your device: no uploads, analytics, or remote fonts. A service worker caches the
app for offline use. Your browser stores only:

- **Settings** (language, theme, layout, pens, colours, presets, print options, autosave interval)
  in `localStorage`.
- **Recent notebooks, autosaves, and fonts** (up to 12 `.note` copies, autosaved copies, and any
  `.ttf`/`.otf` font files you add) in IndexedDB. Turning off **Remember notebooks opened here**
  forgets stored notebooks except browser autosaves.

Clearing site data removes everything.

## What it does

- **Recolour:** Replace page, template, ink, shape, text box, table, tag, and tape colours (pictures
  and stickers keep their own colours). Apply 30 built-in themes or import your own.
- **PDF imports:** Notebooks made from a PDF show its pages under the ink, on screen and in every
  export. PDF export and printing keep the PDF's text and drawings as vectors.
- **Show and hide:** Toggle page colour, template dots/lines, PDF pages, pictures, text boxes, stickers,
  tables, tags, tape, pen kinds, ink colours, or stroke widths. Show erased ink in red or play/save
  voice recordings in Info.
- **Read:** Scroll through every page in one column, or turn off continuous scrolling to show one
  page at a time. The page counter and page list follow the page that fills most of the view.
- **Write and arrange:** Draw with six pens (stylus pressure-sensitive) and your own colour palette,
  erase by stroke or selection (click, freeform lasso, or rectangle) with undo, combine notebooks,
  reorder/crop/delete pages, and change templates. Right-click (or Shift+F10 / Menu key) for
  context menus.
- **Print and export:** Preview and print on standard or page sizes with margins, trimming, page
  numbers, and colour/greyscale/print/black-ink modes. Export PDF, PNG, layered SVG, JSON, replay
  video, or `.note` (keep your original `.note` as a backup).
- **Keep your work:** Optional per-notebook autosave (1–30 min), recent notebooks shelf, presets,
  and resizable panels.
- **Languages:** Switch between English and Simplified Chinese from the top bar or context menu
  (matched to your browser language on first visit).

## Keyboard shortcuts

| Keys                             | Action                            |
| -------------------------------- | --------------------------------- |
| `V`, `P`, `E`, `L`               | Move, write, erase, select tools  |
| `1`–`6`                          | Pick a pen                        |
| `[` / `]`                        | Thinner / thicker pen             |
| `←`, `→`, `Page Up`, `Page Down` | Previous / next page              |
| `Ctrl+Z` / `Ctrl+Shift+Z`, `Y`   | Undo / redo                       |
| `Ctrl+S`                         | Save as `.note`                   |
| `Delete` / `Backspace`           | Delete picked pages (in the list) |
| `Menu` / `Shift+F10`             | Context menu for focused item     |

On macOS, use `Cmd` instead of `Ctrl`.

## Browser support

Built for current Chromium browsers, Firefox, and Safari:

- **Save as / Autosave to file:** File-picker saving requires a Chromium browser; Firefox and
  Safari download on Save as and keep autosaves in browser storage.
- **Touch menus:** iOS Safari does not fire `contextmenu` on long press, so touch context menus
  are unavailable there.
- **Replay video:** Uses `MediaRecorder` (WebM where supported, otherwise MP4).

## Theme files

Import or paste TOML or JSON themes (`#rgb` or `#rrggbb`):

```toml
name = "Sepia"
page = "paper"

[colors]
paper = "#f4ecd8"
ink = "#3b2f2f"
red = "#a63d40"
```

Pages take the theme's `page` colour; matching colour names map directly, and other colours map to
the nearest theme colour in OKLab (with Auto/Swap/Keep lightness inversion for light↔dark changes).

## How it works

`.note` zip/protobuf records are decoded in the browser, pen and shape outlines are computed in Web
Workers, and one shared draw list feeds the tiled canvas, vector PDF, and SVG exporters. Text boxes
use Android-style line layout in the default sans-serif font, or in `.ttf`/`.otf` font files you
supply in **Info** (stored only in your browser).

Checked against StarNote 1.5.4.1 exports. If a file contains newer format markers in areas the
writer modifies, `.note` saving is disabled while other exports stay available.

## Limitations

- Fountain, pencil, and soft-paint pens approximate the app's output; pencil grain becomes uniform
  opacity in PDF/SVG, and SVG layer mode groups strokes by pen rather than paint order.
- Colour changes apply per colour across the notebook, not per individual stroke.
- PDF pages are drawn without their annotations or form fields. On screen they are rendered at
  most 3072 pixels wide, so they soften at very high zoom; SVG export shows them as 300 dpi
  images. An encrypted PDF is printed and exported as 300 dpi images, not vectors.
- Text boxes using custom font files fall back to the default sans-serif font unless you supply
  their `.ttf`/`.otf` file in **Info**, and WebP images convert to PNG in PDFs.
- Saving to `.note` does not save template replacements, hidden page colours/templates, width scale,
  cropping, or page order. Importing edited `.note` files (including added strokes) back into
  StarNote is untested.

## Credits & Licence

- Interface font: [Inter](https://rsms.me/inter/) (`@fontsource-variable/inter`, SIL Open Font
  License 1.1).
- PDF rendering: [PDF.js](https://mozilla.github.io/pdf.js/) (`pdfjs-dist`, Apache 2.0), with its
  bundled standard fonts, image decoders and character maps under their own licences.
- Licence: MIT ([LICENSE](LICENSE)).

SN Studio is an unofficial project and is not affiliated with the makers of StarNote.
