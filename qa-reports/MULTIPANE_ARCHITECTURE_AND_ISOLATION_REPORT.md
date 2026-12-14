# Multi-Pane Architecture & Annotation Isolation Report — Workstream B

- **Product / Version:** SlideFlow Studio `2.1.1-beta.1`
- **Branch:** `feat/multipane-independence-and-medical-cine` (stacked on `fix/smartboard-freeze-and-performance` / PR #2)
- **Host Qualified On:** Apple M1 macOS (`darwin/arm64`, 8 cores, 8 GiB RAM) using local Electron dev build + CDP input injection
- **Hardware / Native OS Boundaries:** Physical Smart Board multi-touch hardware and native Windows multi-pane/video runtime remain **HARDWARE-BLOCKED / NOT EXECUTED ON HARDWARE**.

---

## 1. Unified Multi-Pane State Architecture (`src/shared/multiPane.ts`)

SlideFlow Studio replaces the older coupled dual-view assumptions with a canonical 4-slot multi-pane workspace state (`MultiPaneWorkspaceState`):

- **Supported Layouts:** `1x1` (`['pane-1']`), `1x2` (`['pane-1', 'pane-2']`), and `2x2` (`['pane-1', 'pane-2', 'pane-3', 'pane-4']`).
- **Per-Pane State (`PaneState`):** Each pane independently stores `paneId`, `documentId`, `slideIndex`, `slideId`, `normalizedViewport` (`centerSlideX`, `centerSlideY`, `relativeZoom`), `savedZoomOverview`, `radiologyFilter`, `dicomWindowLevel`, `dicomPrivacyMask`, and `annotationScopeKey`.
- **Retained Pane Memory (`retainedPanes`):** Switching `2x2 -> 1x2 -> 1x1 -> 2x2` preserves hidden panes' document assignments, slide indices, radiology states, and normalized viewports. Closing a document calls `pruneClosedDocumentFromPanes()` across both `panes` and `retainedPanes` (even when closed while in `1x1`), resetting pruned viewports cleanly to fallback document defaults (`createDefaultNormalizedViewport(fallbackDoc.slideWidth, fallbackDoc.slideHeight)`).
- **Explicit Sync Controls (`MultiPaneSyncOptions`):**
  - `linkZoomPan` (OFF by default): When OFF, zooming/panning one pane never mutates sibling panes. When ON, wheel/drag/zoom deltas propagate to all active panes proportionally in normalized slide space (`updatePaneViewport`).
  - `linkAnnotations` (OFF by default): Selects isolated `pane::<paneId>::<docId>::<slideId>` vs. canonical `<slideId>` annotation scopes.
  - `linkVideoPlayback` (OFF by default): Opt-in synchronized Play/Pause/Seek/Step/Speed across panes displaying video/ultrasound media.
  - `linkRadiology` (OFF by default): Opt-in synchronization of `radiologyFilter`, `dicomWindowLevel`, and `dicomPrivacyMask` across panes.
  - `patientSpaceLock` (`Z-Lock`): Accessible inside `[data-testid="multipane-sync-menu-btn"]` popover for cross-pane anatomical Z-location matching on orthogonal DICOM stacks, syncing active pane slide jumps cleanly to Studio session & presenter state.
- **Pane Controls & Actions:** Focus active pane (`setActivePane`), Swap Panes (`swapPanes`), Reset Zoom per-pane or All Panes, Resize Handle + Reset Split Ratio, Close Pane (`closePane` also switches `activeDocId` in `App.tsx` when collapsing to `1x1` on another open document), and IPC boundary validation via `sanitizeMultiPaneWorkspaceState()` in `src/main/security/ipcAuthorization.ts`.

### Live Drag & React Committed State Fix (`Bug #1`)
During live pan/wheel interaction, `SlideCanvas.tsx` fires `onLiveViewportChange` on rAF and debounces `onViewportChange` at ~80ms/120ms. Previously, mutating `multiPaneRef.current = updated` in `handlePaneLiveViewportChange` caused the subsequent committed `handlePaneViewportChange` callback to see `normChanged === false` and skip `setMultiPane`, preventing linked sibling panes from committing React state and snapping back on subsequent re-renders. `src/renderer/App.tsx` now separates `committedMultiPaneRef` from `pendingAudienceMpRef` (`sendLiveViewportToAudience(vp, overrideMultiPane)`), keeping rAF Audience mirroring responsive without suppressing React state commits.

---

## 2. Strict Per-Pane Annotation & Undo/Redo Isolation

- **Deterministic Scope Keys (`buildPaneAnnotationScopeKey` / `parsePaneAnnotationScopeKey`):**
  - Independent comparison (`layout !== '1x1'` and `!linkAnnotations`): `pane::<paneId>::<documentId>::<slideId>` (including whiteboard scope `pane::<paneId>::<documentId>::__whiteboard__`).
  - Linked comparison (`linkAnnotations: true`) or `1x1`: canonical `<slideId>` (or `__whiteboard__`).
- **Complete Tool & Action Routing:**
  - Freehand Pen, Highlighter, Eraser (object & partial split), Ruler, Cobb Angle, Ellipse/Polygon ROI, Anatomical Quiz Pins, Reveal All Pins (`handleRevealAllPins` via `activeAnnotationScopeKeyRef`), Clear Slide / Clear Active Layer / Clear Whiteboard (`clearWhiteboard`), Quick Overlay strokes (`quickInkBySlide` keyed by `annotationScopeKey`), and Presenter `FloatingAnnotationDock` all operate strictly on the target pane's `annotationScopeKey`.
  - In `SlideCanvas.tsx`, `gestureScopeKeyRef` locks the gesture's start scope so rapid layout changes or pane focus shifts mid-stroke cannot leak pointer commits across panes.
- **Scoped Undo/Redo (`src/engine/annotations/annotationEngine.ts`):**
  - `AnnotationStore.undo(slideId)`, `redo(slideId)`, `undoForOwner(owner, slideId)`, `redoForOwner(owner, slideId)`, and `commitTransaction()` isolate stacks by owner and `pane::` scope so erasing/drawing in Pane 1 never invalidates Pane 2's undo or redo stacks.
- **Session Persistence & Export Compatibility (`src/shared/teachingSession.ts`, `src/shared/multiPane.ts`):**
  - `.sfsession` schema v2 serializes `multiPane` and `paneAnnotationsByScope` cleanly alongside v1/v0 backwards migration.
  - `remapSessionAnnotationsToDocument()` reconstructs `paneAnnotationsByScope` keys using `{ comparisonActive: true, linkAnnotations: false }` regardless of current layout/link flags, preventing pane-scoped strokes from stripping into canonical slide IDs.
  - `buildTeachingSessionSnapshot()` filters pane scopes strictly by `parsedScope.documentId === sess.doc.id` so same-slide-ID panes in different documents never cross-contaminate session snapshots.
  - `mergePaneAnnotationsForExport(annotationsBySlide, doc)` folds pane-scoped ink back onto canonical slide IDs for PDF/PNG/JPEG exports of the matching document only.

---

## 3. Verification Evidence & Known Limits

- **Unit & Integration Suites (`npm test` -> `35/35` files, `269/269` tests PASS):**
  - `tests/multiPaneArchitecture.test.ts` (8 tests): `1x1`/`1x2`/`2x2` transitions, `retainedPanes` close pruning & fallback viewport reset (`Bug #11`), `TeachingSession` v2 round-trip, `remapSessionAnnotationsToDocument` preservation under `1x1`/`linkAnnotations=true` (`Bug #7`), `fromNormalizedViewport` alignment, IPC sanitization.
  - `tests/multiPaneAnnotationIsolation.test.ts` (7 tests): 4-pane duplicate-slide pen/highlighter/ruler/partial-eraser/clear isolation, peer `undo`/`redo` and `commitTransaction()` redo stack preservation (`Bug #9`), `temporaryCount` rollback invariant, whiteboard scope key, `mergePaneAnnotationsForExport`, 8 CFR FPS frame-math checks.
- **Real Electron Chromium E2E (`scripts/qa/qa_multipane_and_cine_ui.cjs` -> `5/5 PASS`, `exceptions=0`):**
  - `W1_MultiPane_Indep_Linked_Swap_Retained` (`PASS`): verified independent zoom (`p1ZoomIndep: 1.655`, `pane-2` ~1.0), linked zoom React committed state + zero snap-back across re-render, unlink independence, Swap Panes viewport exchange, cross-doc `2x2` StudyB zoom (`p3ZoomRetained: 1.287`), and `2x2 -> 1x2 -> 2x2` retention.
  - `W2_DuplicateSlide_Annotation_Eraser_Undo_Isolation` (`PASS`): verified pen + highlighter + partial/object eraser + scope-isolated Undo on identical slide IDs (`StudyA` slide 0 in both `pane-1` and `pane-2`) plus deliberate `Link Annotations` convergence and restore.
- **Full Product E2E (`scripts/qa/qa_full_product_ui.cjs` -> `7/7` Groups PASS):** verified `C1` (`schemaVersion: 2`, `v0MigratedTo: 2`), `F1` (popover `Z-Lock` + Split View + DICOM resource release).
- **Honest Limitations:**
  - Export of pane-scoped ink is verified via `mergePaneAnnotationsForExport` unit test, not yet asserted end-to-end inside an exported multi-pane PDF rasterization test.
  - Simultaneous 4-pane 16-bit DICOM / 4-pane video stress and mixed-DPI physical multi-display setups were not benchmarked on native Windows or physical Smart Board hardware.
  - Evidence artifacts: `qa-reports/evidence/logs/multipane_cine_ui_results.json`, `qa-reports/evidence/screenshots/multipane_w1_2x2_crossdoc.png`.
