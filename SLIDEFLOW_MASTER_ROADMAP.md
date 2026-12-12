# SlideFlow Studio — Master Product & Engineering Roadmap

- **Product:** SlideFlow Studio (`v2.1.1-beta.1`)
- **Current Workstream Branch:** `feat/multipane-independence-and-medical-cine` (stacked on `fix/smartboard-freeze-and-performance` -> `feat/windows-migration`; initial baseline commit: `1db4662`)
- **Stack:** Electron `35.7.5`, React `19.0.0`, TypeScript `5.7.3`, Vite `6.1.0` (`vite v6.4.6`), Vitest `3.0.5`, `pdfjs-dist 4.10.38`, `pdf-lib 1.17.1`, `jszip 3.10.1`, `@xmldom/xmldom 0.8.10`, `lucide-react 0.475.0`, `electron-updater 6.8.11`
- **Governed By:** [.agents/skills/slideflow-autonomous-engineering/SKILL.md](.agents/skills/slideflow-autonomous-engineering/SKILL.md) · **Tracked In:** [EXECUTION_LOG.md](EXECUTION_LOG.md)

---

## 1. Status Classification Key

- **Existing & Working** — Verified in source code and covered by automated tests / smoke checks.
- **Existing but Incomplete** — Implemented partially or works for baseline paths while lacking fidelity, parity, or edge-case hardening.
- **UI-only / Disconnected** — Controls or placeholders exist in the UI/model without full end-to-end backend or cross-system wiring.
- **Missing** — Not present in the current codebase.
- **Not Yet Verified on Hardware** — Logic/CI exists, but requires physical Windows Smart Board / multi-monitor hardware testing.

---

## 2. Audited Current Product State (Verified Against Source)

### 2.1 Existing & Working
- **Application Modes & Workspace Layout:** Reading, Presenter (`PresenterDashboard.tsx`), Smart Board (`SmartBoardWorkspace.tsx`), and Edit (`App.tsx`, `TopBar.tsx`, `RightInspector.tsx`, `LeftSidebar.tsx`) modes.
- **Focal-Point Zoom & Pan (`src/engine/zoom/zoomEngine.ts`, `imagePyramid.ts`):** `10%–3600%` continuous focal zoom, mipmap downsampling (`[256, 512, 1024, 2048]`), viewport culling, HiDPI Canvas2D backing store (`SlideRenderer`).
- **PDF Vector Parsing & Resource Lifecycle (`src/engine/parser/pdfParser.ts`, `audiencePdfController.ts`, `thumbnailCache.ts`):** Worker-backed `pdfjs-dist` rendering with offline `standard_fonts`, explicit ref-counted `PdfLease` ownership (`owner:default`, `live-audience-doc`, `audience-live`, `audience-frozen`, `export`, `export-batch`, `thumbnail`), React StrictMode lease isolation, pending live vs. frozen load promotion, and full shutdown teardown (finished in Prompt 01 / 01R / 02 Part A).
- **Electron IPC Security Boundary (`src/main/security/fileCapabilities.ts`, `ipcAuthorization.ts`, `preload.ts`, `index.ts`):** Capability-token file authorization (`sfcap_*`), window/main-frame/origin/role sender enforcement (`studio` vs `audience`), sample/recent confinement, symlink escape checks, `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `will-navigate` + `will-attach-webview` blocking, Content-Security-Policy, and async `fs.promises.readFile` handlers (completed & committed in `0120f84`).
- **Safe File Persistence (`src/main/platform/safeFileWrite.ts`, `recoveryManager.ts`):** Atomic temp-write + `fsync` + rename with Windows lock retry (`EBUSY`/`EPERM`/`EACCES`), per-path queueing, abandoned temp sweeper, and traversal-safe recovery directory.
- **PPTX Round-Trip Fidelity (`src/engine/parser/pptxParser.ts`, `src/engine/serializer/pptxWriter.ts`):** Preserves external URL & internal slide-jump `<a:hlinkClick>` relationships, table `gridSpan`/`rowSpan`/`hMerge`/`vMerge`/alignment/fontSize, exact `rId` reservations for Charts & multi-part SmartArt/OLE/media alongside slide layout preference, protected XML fallback for unparsed complex charts & embedded `<a:videoFile>`/`<a:audioFile>` media elements, and `[Content_Types].xml` diagram/custom overrides. Legacy binary `.ppt` import remains baseline text-only extraction.
- **Filtered Slide, PDF & Image Export (`src/engine/export/exportEngine.ts`, `slideRenderer.ts`):** Standard/handout PDF and PNG/JPEG export with active `radiologyFilter` (brightness/contrast/invert/grayscale), layer-visibility filtering (`visibleLayerIds`), exclusion of transient (`temporary: true`) overlays, and recursive grouped image preloading.
- **Persistent Medical Annotation Layers & Versioned `.sfsession` Sessions (`src/shared/documentModel.ts`, `src/engine/annotations/annotationEngine.ts`, `src/shared/teachingSession.ts`, `AnnotationToolbar.tsx`, `TopBar.tsx`, `App.tsx`, `src/main/index.ts`):** 5 named persistent medical teaching layers (`Anatomy`, `Pathology`, `Teaching Notes`, `Quiz Answers`, `Live Ink`) with visibility/lock enforcement across draw/erase/edit/clear/undo, strict separation of transient strokes (`temporary: true`), versioned `.sfsession` v1 serialization + v0 migration + positional slide remapping across restarts, crash-recovery `sessionJson` persistence/restoration, and studio-only `file:open-session-dialog` IPC.
- **Multi-Display Coordination & Shared Control Authority (`src/main/syncCoordinator.ts`, `src/main/index.ts`, `src/shared/ipc.ts`, `AudienceView.tsx`, `PresenterDashboard.tsx`, `Dialogs.tsx`, `App.tsx`):** Deterministic Main-process coordinator (`MultiDisplaySyncCoordinator`) supporting `Shared Control`, `Operator Priority`, and `Board Priority`; source-tagged `AnnotationDeltaOp` sync (`add`, `replace-slide`, `remove-ids`, `clear-slide`, `pin-toggle`, `full-sync`); per-owner `Undo`/`Redo` (`undoForOwner` / `redoForOwner` isolating Operator vs Board strokes while protecting locked layers); lease-gated anti-tug-of-war viewport arbitration; and hot-plug disconnect lease cleanup.
- **Controls & Modes, Gestures & Shortcuts (`src/shared/controlsModes.ts`, `shortcuts.ts`, `gestureEngine.ts`):** Laptop / Pro Mouse (thumb wheel & side buttons) / Smart Board presets, custom shortcut remapping, search (`searchEngine.ts` with Arabic normalization), Slide Browser (`SlideBrowser.tsx`, `FullScreenSlideBrowser.tsx`), Auto-Updater (`UpdateManager` + GitHub releases validation).
- **Interactive Smart Board Teaching Experience (`src/shared/smartBoardTouch.ts`, `SlideCanvas.tsx`, `SmartBoardWorkspace.tsx`, `AudienceView.tsx`):** Reach Mode dock presets (`bottom`, `left`, `right`, `floating`), 5 Medical Touch modes (`navigate`, `ink`, `wl-drag`, `slice-scrub`, `touch-lock`), configurable palm/stylus policies (`auto`, `stylus-ink-finger-pan`, `touch-and-stylus`, `strict-stylus-only`), stylus eraser tail + `penAutoInk`, and full clinical parity (`radiology-filter`, Before/After toggle, Whiteboard toggle, Split Compare toggle, Quiz Pin Reveal All) on interactive Smart Board displays while keeping passive projectors completely clean.
- **Embedded Media & Medical Video Playback (`src/shared/mediaPlayback.ts`, `pptxParser.ts`, `documentLoader.ts`, `MediaOverlayPlayer.tsx`, `SlideCanvas.tsx`, `syncCoordinator.ts`, `App.tsx`, `AudienceView.tsx`):** Real HTML5/Electron `<video>`/`<audio>` playback for PPTX-embedded media (`<a:videoFile>` / `<a:audioFile>` / `<p14:media>`), standalone video/audio files (`mp4`, `webm`, `mov`, `mp3`, `wav`, `m4a`, `ogg`), and inserted ultrasound cine clips; Blob URL lifecycle revocation; Play/Pause, Freeze, `-1f`/`+1f` frame stepping, Seek, `0.25x..2x` Speed, Loop, and Mute; live `radiologyFilter` W/L application over video pixels with unfiltered ink on top; and Main-coordinated timestamp sync without IPC byte floods.
- **Native 2D DICOM Foundation (`src/shared/dicomModel.ts`, `src/shared/dicomDir.ts`, `src/engine/dicom/*`, `DicomToolbarStrip.tsx`, `SlideCanvas.tsx`, `fileCapabilities.ts`, `syncCoordinator.ts`):** Self-contained zero-dependency DICOM Part 10 parser supporting Implicit VR LE, Explicit VR LE/BE, RLE Lossless (PS3.5 Annex G), and JPEG Baseline plus clean warnings for JPEG 2000/JPEG-LS; `DICOMDIR` + root-confined folder series scanner (`realpathSync` symlink containment + extensionless `DICM` magic); 3D patient-space `IPP`/`IOP` slice sorting; true 16-bit HU Modality/VOI LUT Window/Level presets (`Soft`, `Lung`, `Bone`, `Brain`, `Liver`, `Med`, `Angio`) + right-drag/touch W/L drag; bounded LRU `DicomSliceStore`; `PixelSpacing` auto-calibration; corner HUD PHI masking (`ANONYMIZED — Teaching Mode`), US/SC/Burned-in PHI risk badges, and offset-safe header scrubbing (`.dcm` export).
- **Clinical Measurements, Cross-Doc/2x2 Compare & Teaching Cases (`src/shared/clinicalTools.ts`, `TeachingCasePanel.tsx`, `slideRenderer.ts`, `SlideCanvas.tsx`, `AnnotationToolbar.tsx`, `teachingSession.ts`, `App.tsx`):** Direction-invariant 4-point Cobb angle `[0–90°]`, Ellipse ROI & multi-vertex Polygon ROI with calibrated physical area (`mm²`/`cm²`) and exact DICOM HU pixel statistics (`sampleCount`, `mean`, `stdDev`, `min`, `max`), per-slide `calibrationsBySlide` persistence + `PixelSpacing` auto-calibration, `1×2` / `2×2` Quad Compare + cross-document deck selection + DICOM patient-space `Z-Lock`, and progressive-reveal `TeachingCasePanel` (Vignette / Findings / Differential / Diagnosis + W/L Snapshots persisted in `.sfsession`).
- **Volumetric Imaging & Orthogonal MPR (`src/engine/dicom/mprVolume.ts`, `src/renderer/components/MprViewer.tsx`, `DicomToolbarStrip.tsx`, `App.tsx`):** Compatible DICOM series validation (`>= 4` monochrome uniform slices with parallel `IOP` cosines and clean 2D fallback notice when unsupported), anisotropic 3D voxel reconstruction (`Int16Array`), Axial / Coronal / Sagittal slicing with synchronized 3D cursor crosshairs & spatial reference lines, `Slice` / `MIP` / `MinIP` / `Avg` adjustable slab projections (`1–30 mm`), right-drag 16-bit W/L across all 3 planes, and bounded cache cleanup (`releaseMprVolume`).

### 2.2 Existing but Incomplete
- None remaining in core slide/PDF/multi-display/Smart Board workflows (embedded media playback, DICOM imaging, clinical ROI measurements, and MPR follow in Phases 6–9).

### 2.3 UI-only / Disconnected
- **Quick Overlay Ink (`quickInkBySlide` in `SlideCanvas.tsx` / `QuickSmartBoardDock.tsx`):** Lightweight quick-overlay strokes remain separate from `AnnotationStore` layers during transient quick-dock gestures (intentional fast ephemeral overlay; persistent clinical ink flows through `AnnotationStore` layers).
- **Cineloop (`cinePlaying` / `cineFps`):** Advances PowerPoint/PDF/DICOM slice indices cleanly at configurable FPS (synchronized video/ultrasound clips use `MediaOverlayPlayer`).
- **CT/MRI Window/Level (`radiologyFilter` vs. 16-bit `dicomWindowLevel`):** Native DICOM slides now render via true 16-bit HU Modality/VOI LUT Window/Level (`dicomPixelPipeline.ts`), while non-DICOM PPTX/PDF/image slides continue to use CSS brightness/contrast/invert/grayscale filters.

- **App Refactoring & Bundle/Leak Verification (`src/renderer/hooks/*`, `src/renderer/App.tsx`, `vite.config.ts`, `tests/performanceAndLeaks.test.ts`):** Extracted `welcomeDoc.ts`, `useMediaPlayback.ts`, and `useDicomClinicalState.ts` out of `App.tsx` (reducing `App.tsx` from `5409` to `5239` lines); added `React.lazy` code-splitting (`SmartBoardWorkspace`, `MprViewer`, `TeachingCasePanel`) and acyclic Rollup `manualChunks` (`react-vendor`, `xml-zlib`, `engine-core`, `dicom`, `icons`, `jszip`, `pdfjs`, `pdflib`) lowering the entry `index-*.js` chunk from `809.85 kB` to `475.12 kB` with zero Vite chunk/circular warnings; verified 120-slide PPTX round-trip/search, 512×512 16-bit LUT & 256×256×20 MPR slicing budgets, multi-doc DICOM/MPR leak cleanup, and `LRUBitmapCache` eviction in `tests/performanceAndLeaks.test.ts`.

### 2.4 Missing
- Windows x64 signed installer & automated Windows Smart Board CI/hardware verification.

### 2.5 Not Yet Verified on Hardware
- Physical Windows 10/11 laptop + 65–86" Samsung/IR Smart Board touch/palm/stylus behavior, mixed-DPI multi-monitor placement, SMB UNC network shares under Windows Defender/OneDrive locks, NSIS install/uninstall + `.pptx`/`.pdf`/`.dcm` file associations, and GPU WebGL performance under clinical multi-series loads.

---

## 3. Target Product Architecture & Feature Dependency Graph

```text
Phase 0 (PDF Lifecycle) ──► Phase 1 (Electron IPC Security & Async I/O)
                                    │
                                    ▼
                        Phase 2 (PPTX Round-Trip & Export Fidelity)
                                    │
                                    ▼
                 Phase 3 (Unified Annotations, Layers & Teaching Sessions)
                                    │
                                    ▼
              Phase 4 (Shared Control Authority & Delta Multi-Display Sync)
                     │                                 │
                     ▼                                 ▼
     Phase 5 (Smart Board Reach & Touch UX)   Phase 6 (Embedded Media & Video Sync)
                     │                                 │
                     └───────────────┬─────────────────┘
                                     ▼
                  Phase 7 (Native 2D DICOM Imaging & True Window/Level)
                                     │
                                     ▼
               Phase 8 (Clinical Measurements, Multi-Doc Compare & Cases)
                                     │
                                     ▼
                    Phase 9 (Volumetric Imaging & Spatial MPR)
                                     │
                                     ▼
               Phase 10 (Profiling, Memory & Architecture Optimization)
                                     │
                                     ▼
                  Phase 11 (Windows & macOS Platform Readiness)
                                     │
                                     ▼
               Phase 12 (Final E2E QA, Checklists & Release Artifacts)
```

---

## 4. Implementation Phases & Acceptance Gates

| Phase | Scope | Key Deliverables & Acceptance Criteria | Status |
| --- | --- | --- | --- |
| **Phase 0** | PDF Lifecycle Finalization | Fix A/B/C in `audiencePdfController.ts`, `AudienceView.tsx`, `pdfParser.ts`; 4 new regression tests (`116/116`); smoke clean. | Complete |
| **Phase 1** | Electron IPC Security & Hardening | `FileCapabilityManager`, `IpcAuthorizationGuard`, `sandbox: true`, CSP, removal of arbitrary path IPCs, async `fs.promises.readFile` in Main handlers, `25` security tests (`141/141`), smoke clean. | Complete |
| **Phase 2** | PDF, PPTX, Import/Export & Reliability | Preserved hyperlinks (`url`/`slide`), table `colSpan`/`rowSpan`/`hMerge`/`vMerge`/`fontSize`/`align`, exact Chart + multi-part SmartArt `rId`s, protected fallback XML, `[Content_Types].xml` diagram/custom overrides, and `radiologyFilter` + grouped image preloading in exports (`6` tests in `pptxRoundTrip.test.ts`, `145/145` suite pass, smoke clean). | Complete |
| **Phase 3** | Unified Annotations & Teaching Sessions | 5 persistent layer-backed annotations (`Anatomy`, `Pathology`, `Teaching Notes`, `Quiz Answers`, `Live Ink`) with visibility/lock guards; transient (`temporary: true`) separation; versioned `.sfsession` v1/v0 migration, cross-restart remapping, `sessionJson` crash recovery, `file:open-session-dialog` IPC, and `visibleLayerIds` export parity (`6` tests in `teachingSession.test.ts` + `ipcSecurity` updates, `151/151` suite pass, smoke clean). | Complete |
| **Phase 4** | Shared Control & Multi-Display Sync | Deterministic Main-process `MultiDisplaySyncCoordinator` supporting `Shared Control`, `Operator Priority`, `Board Priority`; source-tagged `AnnotationDeltaOp` delta sync; per-owner `Undo`/`Redo`; lease-gated zero viewport tug-of-war; hot-plug disconnect lease cleanup (`4` tests in `sharedControlSync.test.ts` + `ipcSecurity.test.ts`, `155/155` suite pass, smoke clean). | Complete |
| **Phase 5** | Smart Board Teaching Experience | Reach Mode (`bottom`/`left`/`right`/`floating`), 5 Medical Touch modes (`navigate`, `ink`, `wl-drag`, `slice-scrub`, `touch-lock`), configurable palm/stylus handling (`auto`, `stylus-ink-finger-pan`, `touch-and-stylus`, `strict-stylus-only`), and full clinical parity in interactive `AudienceView` with passive projectors unchanged (`5` tests in `smartBoardExperience.test.ts`, `160/160` suite pass, smoke clean). | Complete |
| **Phase 6** | Embedded Media & Medical Video | Real HTML5/Electron video/audio decoder for PPTX embedded media (`<a:videoFile>`/`<a:audioFile>`/`<p14:media>`), standalone video/audio & inserted ultrasound cine clips; scrub/loop/speed/frame-step/freeze; Blob URL revocation; `media-src 'self' blob: data:` CSP; Main-coordinated `mediaStates` timestamp sync without IPC byte floods (`5` tests in `mediaPlayback.test.ts` + `ipcSecurity.test.ts` updates, `165/165` suite pass, smoke clean). | Complete |
| **Phase 7** | Native 2D DICOM Foundation | Zero-dep DICOM Library ADR (`0` added deps), `.dcm`/`DICOMDIR`/symlink-confined folder Series import, patient-space `IPP`/`IOP` sorting, 16-bit HU Modality/VOI LUT Window/Level presets + RLE Lossless + JPEG Baseline, bounded LRU `DicomSliceStore`, auto `PixelSpacing` calibration, default corner PHI mask, burned-in warning badge, and `.dcm` header scrubber (`6` tests in `dicomFoundation.test.ts` + `ipcSecurity.test.ts` #26, `172/172` suite pass, smoke clean). | Complete |
| **Phase 8** | Clinical Measurements, Compare & Cases | 4-pt Cobb angle (`0–90°`), Ellipse/Polygon ROI area (`mm²`/`cm²`) + exact HU stats (`mean`/`stdDev`/`min`/`max`), per-slide calibration + `PixelSpacing`, cross-doc & `2×2` Compare + patient-space `Z-Lock`, and progressive `TeachingCasePanel` + snapshots persisted in `.sfsession` (`5` tests in `clinicalMeasurementsAndCases.test.ts`, `177/177` suite pass, smoke clean). | Complete |
| **Phase 9** | Volumetric Imaging & MPR | Series compatibility validator + clean 2D fallback notice, anisotropic 3D `Int16Array` volume builder, Axial/Coronal/Sagittal orthogonal slicing, synchronized 3D crosshairs & spatial reference lines, `MIP`/`MinIP`/`Avg` slab projections (`1–30 mm`), and bounded `releaseMprVolume` cleanup (`5` tests in `mprVolumetric.test.ts`, `182/182` suite pass, smoke clean, `f8ce43f`). | Complete |
| **Phase 10** | Performance & Refactoring | Extracted `welcomeDoc.ts`, `useMediaPlayback.ts`, and `useDicomClinicalState.ts` out of `App.tsx` (`5409 → 5239` lines), added `React.lazy` workspace/modal code-splitting (`SmartBoardWorkspace`, `MprViewer`, `TeachingCasePanel`) + acyclic Vite `manualChunks` (`index-*.js` `809.85 kB → 475.12 kB` with zero Vite warnings), and added `tests/performanceAndLeaks.test.ts` (`4` benchmark/leak tests, `25/25` files / `186/186` suite pass, smoke clean, `3688e83`). | Complete |
| **Phase 11** | Windows & macOS Readiness | Aligned `SUPPORTED_LAUNCH_EXTENSIONS` (`launchArgs.ts`) with DICOM (`.dcm`/`.dicom`/`.ima`) and medical video/audio extensions across Windows `second-instance` CLI / Explorer launch & macOS `open-file`; added `.dcm`/`.dicom` OS `fileAssociations` in `package.json` (`0` added deps, `package-lock.json` unchanged); expanded `tests/windowsMainUtils.test.ts` (`21` platform tests, `25/25` files / `187/187` pass); verified unpacked `package:dir` macOS bundle `Info.plist` registration; documented Windows SmartScreen / macOS Gatekeeper status (`build-installers.yml` builds unsigned when `CSC_LINK` absent, while `release.yml` signs/notarizes when `WIN_CSC_LINK` / `MAC_CSC_LINK` + `APPLE_*` secrets are provided) (`0e3b6d8`). | Complete |
| **Phase 12** | Final Product Validation & Release | Executed final full verification gate (`npm run typecheck` PASS, `25/25` files / `187/187` tests in `3.71s`, `vite build` `4.34s` with `index-*.js` at `475.12 kB` and zero chunk/circular warnings, `smoke:electron` `exceptions: []` in `556ms`), authored [RELEASE_VALIDATION_REPORT.md](RELEASE_VALIDATION_REPORT.md) with verified feature inventory, commit ledger, known limitations, hardware checklist, and build commands. | Complete |
| **Workstream A (PR #2)** | Freeze Hardening, Flight Recorder & Windows Perf Closure | Closed intermittent freeze contributors (`WeakMap` autosave diff, per-doc serialized recovery writes, O(1) temp-ink pruning, bounded stylus lease & `abortActiveGesture`, `SmartBoardClock` isolation, `LeftSidebar` virtualization, rAF Audience coalescing, `SLIDEFLOW_DIAGNOSTICS=1` Flight Recorder), adaptive low/mid resource policy, and `2.1.1-beta.1` Windows/macOS CI + packaged E2E (`31/31` files, `245/245` tests; physical Smart Board capture remains hardware-blocked). | Open in PR #2 |
| **Workstream B (PR #3)** | Multi-Pane Independence, Scope Isolation, Audience Mirroring & Medical Video Cine | Unified `1×1`/`1×2`/`2×2` state (`retainedPanes`, independent/linked zoom/pan/W/L/Z-Lock), strict `pane::<paneId>::<docId>::<slideId>` annotations/undo/redo/whiteboard/export-merge, `.sfsession` v2, Audience 1×2/2×2 mirroring + secondary PDF/DICOM relay safety (`excludeStudyTokens`), frame-accurate CFR video cine ±1f/±5f + shared Blob URL pooling + contextual gestures, 23 review/bug-hunt fixes (`35/35` files, `269/269` tests, `5/5` Multi-Pane/Cine E2E, `7/7` Full Product UI `A–G`, `SHORT_CI_SMOKE` soak `PASS`; physical board & native Windows multi-pane execution hardware-gated). | Open in PR #3 |

---

## 5. Testing, Windows/macOS & Release Standards

- **Mandatory Local Checks Per Phase:** `npm run typecheck`, `npm test`, `npm run build`, and `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (whenever renderer/Electron/preload/parser pipelines change).
- **Platform Targets:** Windows 10/11 x64 (`nsis`, UNC/drive/Arabic/mixed-DPI/Touch/Windows Ink + fallback), macOS x64/supported targets (Retina, trackpad, Cmd shortcuts, `.dmg`/`.zip`).
- **Release Gate:** Zero critical security defects, zero failing tests, clean separation of automated/simulated vs. physical hardware verification, and local commits per phase without unauthorized remote publishing.
