# Compatibility Report & Known Limitations

## Verified Format Support
| Format | Read Mode | Edit / Save As `.pptx` | Preservation & Safety Notes |
| --- | --- | --- | --- |
| **PPTX** | Full | Full Round-Trip | Preserves slides, themes, masters/layouts, text formatting, bullets/numbers, RTL, images (PNG/JPEG/SVG/WebP), crop/flip/opacity, shapes, freeform paths, connectors, tables, charts, speaker notes, sections, hidden flags, transitions (`p:transition`), and animation timing XML (`p:timing`). |
| **PPSX** | Full | Save As `.pptx` | Opens PowerPoint Show packages cleanly; defaults to non-destructive Save As `.pptx`. |
| **PPTM** | Safe Read-Only | Save As `.pptx` | Opens in safe macro-disabled mode; VBA macros (`vbaProject.bin`) are **never executed** and trigger a security warning. |
| **PPT (Legacy Binary)** | Safe Text Recovery | Save As `.pptx` | Extracts UTF-16LE (`0x0FA0`) and ASCII (`0x0FA8`) text atoms safely without executing macros. Complex binary Escher vector graphics/images in `.ppt` require saving to `.pptx` in PowerPoint for full fidelity. |
| **PDF** | Vector Zoom (`10%–3600%`) | Overlay + Export PDF/Images | Uses `pdfjs-dist` viewport-slice rendering for sharp text/vectors at high zoom and searchable text extraction. Native PDF stream mutation is not performed; edits/annotations export cleanly via PDF/PNG/JPEG export. |

## Protected Objects & Non-Destructive Guarantees
- **SmartArt & Embedded Charts / OLE**: Rendered cleanly on the canvas and flagged with `protectedUnsupported: true`. On save, their original OOXML nodes and package relationships remain intact rather than being flattened or dropped.
- **Transitions & Animations**: Parsed for slide metadata and preserved (`transition.rawXml`, `animationsRawXml`) across slide edits and re-saves. Animated timeline playback/keyframe animation preview is not executed inside Reading/Presenter mode (slides transition immediately for classroom responsiveness).
- **Original File Protection**: Opening a presentation never modifies the file on disk. Attempting `Save` over an existing `.pptx` opens an explicit confirmation dialog defaulting to **"Save as Copy (.pptx)"**.

## Known Platform Packaging Notes
- **macOS (`x86_64` / `arm64`)**: Packaged natively via `electron-builder` + `hdiutil` targeting macOS 11+ (`Electron 35.7.5`).
- **Windows (`x64` NSIS)**: Configured in `package.json` (`build.win` + `build.nsis`) and automated in `.github/workflows/build-installers.yml` on `windows-latest` runners (macOS hosts without `makensis`/`wine` build macOS DMGs natively and produce Windows `.exe` installers via Windows CI or local `makensis`/`wine`).
