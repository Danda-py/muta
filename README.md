# MUTA

<img src="docs/hero.png" alt="MUTA: a radial menu with a file waiting to be converted" width="100%">

**Drop a file. Say what it's for. Get it ready.**

MUTA is a local file converter with a radial menu instead of a settings dialog. Drag a file onto the wheel, pick a family — Images, Documents, PDF, Data, Sheets, Archives, Audio & video — then an action, then the exact format. Or stop at the family and let an *intent* (“for the web”, “for print”, “archive”) decide format, quality and what metadata to strip.

Everything runs on your machine: no account, no uploads, and no network request at startup. If you already run a local model (Ollama), MUTA can also summarize a document without it ever leaving the disk.

[![License: MIT](https://img.shields.io/badge/license-MIT-3da639.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-6b7bd6.svg)
![Status](https://img.shields.io/badge/status-beta-f0b45a.svg)
[Italiano](README.it.md) · [How it compares](#why-another-converter)

## Download (beta)

| OS | Package |
|---|---|
| macOS (Apple Silicon & Intel) | `.dmg` / `.zip` |
| Windows 10/11 (x64) | `.exe` installer or portable |
| Linux (x64) | `.AppImage` / `.tar.gz` |

They are built from source with `npm run dist` on the OS that will run them (see below). The builds are **not code-signed** yet: on macOS right-click the app → **Open** the first time; on Windows choose **More info → Run anyway** if SmartScreen complains. On Linux make the AppImage executable (`chmod +x MUTA-*.AppImage`).

## The wheel

<img src="docs/wheel.png" alt="The MUTA wheel with the families around the hub" width="360" align="right">

There is no main window. **The wheel is the window**: a frameless, always-on-top, transparent ring that you drop files onto.

- **Three concentric rings, like gears.** Family → action → exact choice. Each step adds a ring around the previous one instead of replacing it, so the sector you were aiming at stays where it was: `Images → Resize → 800 px`, or `Documents → Convert → DOCX`.
- **The rings open while you hold the file.** Hover a family for a moment and its actions appear around it; hover an action and the format ring follows. You drop once, on the last choice: no need to release the file to walk down the gears. The cursor is tracked by the main process, so this works with a real drag from Finder or Explorer, not just with the page's drag events.
- **Everything fades.** The wheel dissolves in when a drag starts and out when it ends; sectors and labels cross-fade between rings in 140–260 ms, with the system's reduced-motion setting respected.
- **It appears when you start dragging a file.** No shortcut needed: pick a file up in Finder/Explorer and the wheel opens in place. It deliberately does *not* open under the cursor, so it can't steal the drop from the app you were dragging into; when the drag ends without a drop, it closes itself again.
- **⌘⇧M / Ctrl+Shift+M** opens it under the cursor — the move for “drag, press, drop”. Press it again to move it, or close it when it's already under the pointer.
- **Files wait in the hub.** Drop onto a sector to convert; drop in the middle to use your default intent. Multiple files, cancel one or all.
- **`Space` previews** the waiting file inside the wheel (image, first PDF page, first lines of a text) without writing anything to disk.
- **Keyboard**: arrows / `Tab` move, `Enter` or `↓` goes deeper, `↑` and `Esc` go back, `1`…`9` jump to a sector.
- **Output lands next to the original**, never on top of it: `photo.webp`, `photo (1).webp`. The original is never modified.
- **Only real formats appear.** If FFmpeg or Ghostscript isn't installed, the sector is disabled and says so instead of pretending.
- **A quiet status signal.** While a job runs a red border glows around every screen; when it finishes the border turns orange, and a black island drops from the top centre — over the notch on Macs with one — saying “Caricamento” and then “MUTA completato”, with a progress bar. It never takes clicks or focus; turn it off in Settings (or with `MUTA_GLOW=0`). The macOS menu bar always paints above app windows, so the frame starts just below it rather than over the clock.

Runs in the menu bar / system tray, remembers where you left it, and can stay on screen permanently if you prefer.

## Why another converter?

| | Typical converters | MUTA |
|---|---|---|
| What you choose | a format | an **intent** (“for the web”, “archive-grade”) |
| Engines | one, or “install four other programs” | bundled JS engines, plus optional system FFmpeg/Ghostscript |
| Metadata | always kept | **EXIF/GPS stripped by default**, opt-in to keep |
| Automation | GUI only | **CLI + watch folders + GUI** from the same core |
| Privacy | “we don't upload” | no account, no telemetry, no request at startup |
| Desktop integration | a window you switch to | an overlay wheel you drag onto |

## What it converts

| Family | Engine | Formats |
|---|---|---|
| Images | sharp (libvips) + own BMP/ICO codecs | PNG, JPEG, WebP, AVIF, TIFF, GIF, SVG, BMP, ICO; resize, square crop, rotate, blur, flat-background removal → transparent PNG |
| Documents | pdfkit · docx · mammoth · unpdf + own ODT reader | PDF, DOCX, ODT, MD, TXT |
| Data | own parsers + yaml + smol-toml | JSON, YAML, CSV, TSV, XML, INI, JSONL, TOML |
| Spreadsheets | own ZIP reader and XML parser + pdfkit | XLSX, XLSM, XLTX, ODS → CSV, TSV, JSON, PDF |
| PDF operations | pdf-lib · unpdf · PDF.js + native canvas · Ghostscript (optional) | compress, extract text, PDF/A-2b, merge, pages → PNG |
| Archives | own ZIP and TAR writers (zlib, CRC32, ustar) | create/extract ZIP, TAR, TGZ, CBZ; gzip |
| Audio & video | system FFmpeg, if installed | MP3, WAV, FLAC, OGG, M4A, AAC, MP4, WebM, MKV, AVI, MOV, GIF (12 fps, 480 px) |
| OCR | Vision on macOS (no binary) · Tesseract elsewhere | images and scanned PDFs → `.txt` |
| Local AI | Ollama on `127.0.0.1` if running, otherwise the built-in extractive summarizer | summary of PDF, DOCX, MD, TXT → `<name>.riassunto.md` |
| Transcription (optional) | whisper.cpp, if installed (`whisper-cli` + a `ggml` model) | audio and video → `<name>.trascrizione.txt` + `.srt` |

Input and output are not the same list. sharp reads PNG, JPEG, WebP, AVIF, TIFF, GIF and SVG and writes the common ones; BMP and ICO are read and written by MUTA's own codecs (24/32-bit uncompressed bitmaps, ICO with a PNG or DIB inside). XLS (the old binary format), 7z, RAR and the 3D/vector formats (OBJ, FBX, STL, PLY, GLB, GLTF, 3MF, DAE, DXF) are **not supported** — they need a decoder or an engine MUTA doesn't ship. Audio and video are converted by FFmpeg; **transcription** runs through whisper.cpp when you install it, with the model you choose (`MUTA_WHISPER_MODEL`). MUTA never downloads weights. Background removal is flat-background only unless you point it at an ONNX model of your own (`--model` or `MUTA_BG_MODEL`), which needs `onnxruntime-node` installed: no model is bundled and none is fetched.

No LibreOffice, no Pandoc, no headless browser: `npm install` and it works the same on all three systems. Quick tools (resize, crop, rotate, blur, merge PDF) live in the wheel's back face and in the CLI.

## CLI

The same core, without the wheel:

```bash
muta formats
muta plan photo.png --intent web          # what will happen, before it happens
muta convert photo.png --to webp
muta convert ~/Scansioni/*.png --intent archive --out ~/Archivio --policy suffix
muta convert verbale.md --to docx
muta pdf compress contratto.pdf
muta pdf pages scansione.pdf              # one PNG per page
muta ocr scansione.pdf
muta ai verbale.pdf                       # local model, if Ollama is running
muta transcribe intervista.mp4            # whisper.cpp → .txt + .srt
muta archive zip foto.png nota.md
muta sheets vendite.xlsx --to csv
muta watch ~/Scansioni --intent archive --out ~/Archivio
muta watch ~/Cassetti --recursive --rule "stampa=print" --rule "**/fatture=ufficio"
```

Conflict policies: `suffix` (default), `overwrite`, `skip`, `fail`. Recipes are plain JSON and can be exported, versioned and shared.

## Privacy

- No account, no telemetry, no network call at startup. The only request MUTA can make is the update check, and it is off until you turn it on.
- Auto-update from signed releases (electron-updater) is opt-in and only runs in an installed build.
- Files never leave the machine.
- Output is written to a temporary file and renamed into place, so you never get half a file.
- The input is only ever read.
- EXIF/GPS are removed by default; you can keep metadata per recipe.
- The summary uses a model on your machine (Ollama at `127.0.0.1`; `MUTA_AI_URL` and `MUTA_AI_MODEL` change which one). When Ollama is not running it falls back to a built-in extractive summarizer: no weights, no downloads, and the footer of the file says which one wrote it.
- Transcription uses whisper.cpp on your machine, with a model file you own (`MUTA_WHISPER_MODEL`); nothing is uploaded.

## Build from source

```bash
cd muta
npm install
npm run desktop        # menu bar icon, then ⌘⇧M / Ctrl+Shift+M
npm run cli -- formats # or use the CLI
npm test               # typecheck + unit/integration tests
```

Package installers **on the OS that will run them** (sharp ships a native binary per platform):

```bash
npm run dist:mac     # dmg + zip
npm run dist:win     # NSIS + portable
npm run dist:linux   # AppImage + tar.gz
```

Each build produces the installer for its own platform in `release/`.

## How it's built

```
src/core/      formats · planner · recipes · convert · watch · engines
src/cli.ts     the command line
src/desktop/   main (wheel + tray + shortcuts + IPC) · dragwatch · queue
  renderer/    ring.html · ring.css · ring.ts — the whole UI
test/          planner, conversions end-to-end, archives, PDF, sheets, OCR, queue
```

Three rules the code keeps:

1. **The input is never touched.**
2. **No half-written files**: temp file + atomic rename.
3. **No empty promises**: a format appears only if an available engine can actually produce it.

## Status

Beta. Verified on macOS (including the automatic wheel on drag); the Windows and Linux drag hooks are implemented but not yet verified on real machines. Wayland can't tell an app that another app started a drag, so there the shortcut gesture remains.

## Contributing

Issues and pull requests are welcome. Run `npm run typecheck` and `npm test` before opening a PR; new formats need a test with a real file. Code comments and internal docs are in Italian.

## License

MIT — see [LICENSE](LICENSE).

---

**By [Davide Andaloro](https://andalorodavide.pages.dev)** — more projects in the [portfolio](https://andalorodavide.pages.dev).
