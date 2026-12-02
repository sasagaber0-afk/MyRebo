# SlideFlow Studio

**SlideFlow Studio** unifies **Phase 1 (SlideFlow Presenter)** and **Phase 2 (SlideFlow Editor)** into a modular desktop application for Windows 10/11 and macOS.

Built for teachers, lecturers, conference speakers, smart board classrooms, and technical presenters, SlideFlow Studio combines:
- **Safe PowerPoint & PDF Reading**: `.pptx`, `.ppsx`, `.pptm` (safe read-only macro mode), legacy `.ppt` (text-atom extraction), and `.pdf` (vector zoom).
- **10%–3600% Seamless Zoom Engine**: Focal-point-preserving continuous zoom (`10%` to `3600%`), 17 preset levels, viewport-culled vector rendering, and progressive image mipmap pyramids.
- **Multi-Display Presenter Engine**: Independent Presenter Dashboard (timers, speaker notes, next slide preview, black/white/freeze output, auto-hiding floating toolbar) and zero-chrome Audience Output window with hot-plug display recovery.
- **Smart Board & Live Annotation Engine**: Touch gestures (single-finger swipe/tap, two-finger pinch zoom & pan, touch lock), stylus pressure-sensitive pen, highlighter, laser pointer, spotlight, magnifier loupe, shapes, text notes, and eraser.
- **Lightweight PowerPoint Editor (Edit Mode)**: Full slide management (add, delete, duplicate, drag-and-drop reorder, copy/paste, cross-presentation move, import, sections, hide, rename, layouts, backgrounds, dimensions), text formatting, image crop/flip/opacity/aspect lock, shapes/lines/connectors/freeform/diagrams, zoom-invariant selection & smart snap guides, command-based Undo/Redo with transaction grouping, autosave recovery, non-destructive PPTX round-trip saving, and PDF/PNG/JPEG export.

---

## Project Structure

```text
src/
  shared/
    documentModel.ts        # Canonical extensible SlideFlowDocument & SlideElement types
    ipc.ts                  # Main <-> Renderer IPC contracts (displays, audience, recovery)
    settings.ts             # Theme, Smart Board, Grid/Snap, Display preferences
  engine/
    zoom/
      zoomEngine.ts         # 10%–3600% focal-point zoom math & viewport culling
      imagePyramid.ts       # Progressive mipmap cache for large raster images
    document/
      documentFactory.ts    # Element/slide factories & ID-safe cloning
      searchEngine.ts       # Cross-slide / single-slide text & notes search
    parser/
      xmlUtils.ts           # OOXML DOM helpers & color transform resolution
      pptxParser.ts         # PPTX/PPTM/PPSX parser (shapes, text, images, tables, charts, SmartArt)
      legacyPptParser.ts    # Safe binary .ppt text-atom reader
      pdfParser.ts          # pdfjs-dist vector PDF loader & viewport renderer
      documentLoader.ts     # Unified file format dispatcher
    renderer/
      slideRenderer.ts      # Unified vector Canvas2D + tile renderer shared across all modes
    annotations/
      annotationEngine.ts   # Canonical-coordinate annotation store & undo/redo
    editor/
      historyManager.ts     # Command-based Undo/Redo & transaction grouping
      selectionEngine.ts    # Zoom-invariant handles, snap, smart guides, group/align/distribute
      slideOperations.ts    # Slide & section management operations
    serializer/
      pptxWriter.ts         # Non-destructive PPTX round-trip writer
    export/
      exportEngine.ts       # High-DPI PDF, PNG, and JPEG exporter
  main/
    index.ts                # Electron main process, menus, file dialogs, IPC, safe links
    displayManager.ts       # Native display enumeration & hot-plug recovery
    recoveryManager.ts      # Settings persistence & crash-recovery snapshots
    preload.ts              # Context-isolated window.slideflow bridge
  renderer/
    App.tsx                 # Studio workspace & 4-mode orchestration
    components/             # TopBar, LeftSidebar, SlideCanvas, RightInspector, BottomBar, PresenterDashboard, AudienceView, Dialogs
tests/                      # Vitest automated test suite
scripts/                    # Sample PPTX generator & icon asset generator
samples/                    # Generated sample .pptx presentations
docs/                       # Architecture, Editing User Guide, Compatibility Report, Release Notes
```

---

## Build & Run

### Prerequisites
- Node.js 20+ (tested on Node `v22.19.0`)
- npm 10+

### Development & Testing
```bash
npm install
npm run typecheck
npm run generate:samples
npm test
npm run build
npm start
```

### Packaging Desktop Installers
- **macOS DMG**:
  ```bash
  npm run package:mac
  ```
  Outputs `.dmg` into `release/`.
- **Windows NSIS Installer** (on Windows, or via `.github/workflows/build-installers.yml` CI):
  ```bash
  npm run package:win
  ```
  Outputs Windows setup `.exe` into `release/`.
