# SlideFlow Studio Architecture

## 1. Phase 1 / Phase 2 Modular Separation

SlideFlow Studio separates **data**, **rendering**, **interaction**, **presentation output**, and **editing commands** into independent modules so Phase 2 editing capabilities build directly on top of Phase 1 engines without duplication:

1. **Canonical Document Model (`src/shared/documentModel.ts`)**
   - Uses canonical point (`pt`) coordinates (`1 pt = 12700 EMU`, standard `960 × 540 pt` for 16:9).
   - Stores slides, sections, theme colors, embedded binary media assets (`assets` dictionary), compatibility warnings, and optional OOXML preservation metadata (`pptxRawSlideXml`, `pptxRels`, `animationsRawXml`, `transition.rawXml`, `protectedUnsupported`).
2. **Unified Vector Rendering Pipeline (`src/engine/renderer/slideRenderer.ts`)**
   - A single `SlideRenderer` renders every mode: Reading, Edit, Smart Board, Presenter Preview, Thumbnails (`SlideThumbnail`), Audience Output (`AudienceView`), and PDF/Image Export (`exportEngine.ts`).
   - Renders into a viewport-sized HiDPI Canvas2D backing store (`viewportWidth * dpr × viewportHeight * dpr`) rather than allocating giant offscreen canvases at extreme zoom. Memory stays bounded even at `3600%`.
   - Uses `getVisibleSlideBounds` and `isRectVisibleInBounds` to cull offscreen elements.
   - Uses `ImagePyramidCache` (`src/engine/zoom/imagePyramid.ts`) to downsample large images into `[256, 512, 1024, 2048]` mip levels for fast thumbnails/low zoom while sampling cropped/high-zoom images sharply.
3. **10%–3600% Focal-Point Zoom Engine (`src/engine/zoom/zoomEngine.ts`)**
   - Pure mathematical module (`zoomAtPoint`, `zoomByFactor`, `screenToSlide`, `slideToScreen`, `fitSlide`, `fitWidth`, `fitHeight`, `actualSize`).
   - Guarantees the slide coordinate beneath the cursor or pinch midpoint remains invariant across every magnification step.
4. **Multi-Display & Audience Isolation (`src/main/displayManager.ts`, `src/main/index.ts`, `src/renderer/components/AudienceView.tsx`)**
   - `DisplayManager` enumerates connected screens via Electron `screen`, tracks `display-added`, `display-removed`, and `display-metrics-changed`, persists user presenter/audience display selection, and repositions/recovers the audience window if a display disconnects.
   - `AudienceView` runs in an isolated `#audience` `BrowserWindow` receiving `AudienceSyncPayload` over IPC. It contains zero presenter notes, toolbars, or editing UI.
   - During active presentation (`presenterState.isPresenting`), edits in Edit Mode do not overwrite `liveAudienceDoc` until the presenter explicitly previews and pushes changes via **"Push to Audience"**.
5. **Command-Based Undo/Redo & Selection Engine (`src/engine/editor/`)**
   - `HistoryManager` records immutable `before`/`after` command snapshots and supports `beginTransaction`/`commitTransaction`/`rollbackTransaction`.
   - `selectionEngine.ts` computes zoom-invariant handle hit radii (`screenTolerancePx / viewport.zoom`), multi-object bounding boxes, smart alignment guides (`computeSnapAdjustment`), grouping/ungrouping, alignment, distribution, and Z-order transforms.
6. **Non-Destructive PPTX Serialization (`src/engine/serializer/pptxWriter.ts`)**
   - Starts from `originalPptxBase64` when available so original masters, layouts, themes, charts, diagrams, transitions, and animations survive round-trip saves.
   - Protected objects (`protectedUnsupported: true`) re-emit their preserved OOXML node verbatim.
   - `App.tsx` + `main/index.ts` enforce original-file protection with a **"Save as Copy (.pptx)"** vs **"Overwrite Original"** confirmation dialog.
