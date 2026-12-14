# SlideFlow Studio — Engineering Execution Log

- **Current Branch:** `feat/multipane-independence-and-medical-cine` (stacked on `fix/smartboard-freeze-and-performance` @ `4f3ed4d`; preserved untouched: `main` @ `15bd0cc`, `feat/windows-migration` @ `fb03dac`, `fix/clinical-dicom-reliability` @ `4b5d1bc`, `qa/full-product-dicom-performance-qualification` @ `c6f6eb2`, `fix/dicom-scalability-and-audience-sync` @ `268390a`, `fix/qa-final-stability-and-reproducibility` @ `0614ffc`, `qa/windows-performance-and-release-closure` @ `5f2c07a`)
- **Starting Baseline Commit:** `1db4662` (`feat(controls): add Pro Mouse, Smart Board suite, Split View upgrades and release v2.1.0`)
- **DICOM Hardening Baseline Commit:** `fb03dac` (preserved untouched on `feat/windows-migration`)
- **Engineering Governance Commit:** `ac0de07` (`docs(engineering): add autonomous skill, master roadmap, and execution log`)
- **Current Phase:** **Workstream B + Full-Codebase 21-Bug Remediation (`BUG-01`..`BUG-21`)** ([PR #3](https://github.com/sasagaber0-afk/MyRebo/pull/3) -> stacked on open [PR #2](https://github.com/sasagaber0-afk/MyRebo/pull/2); [Draft Prerelease v2.1.1-beta.1 (406446f / untouched)](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf))
- **Active Blockers:** Unsigned builds (no Apple Developer ID / Notarization or Windows Authenticode secrets configured), Windows physical GPU acceleration (`SOFTWARE_SWIFTSHADER` on CI -> `HARDWARE-GATED (Not Verified)`), physical low-end 8 GB PC (`SIMULATED_RESOURCE_PROFILE`), physical multi-monitor EDID + hardware Smart Board 20–30s lecture reproduction (`SMARTBOARD-WIN-HANG-20261209-LECTURE-01`, `INCIDENT NOT REPRODUCED` offline; `PHYSICAL HARDWARE VALIDATION PENDING` / `ENVIRONMENT/HARDWARE BLOCKED` in [qa-reports/SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md](qa-reports/SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md) awaiting on-site capture via `Run-SlideFlow-SmartBoard-Diagnostics.bat`), and 3D Slicer absent on host (`pydicom 3.0.2 + numpy 2.5.5` used instead).

---

## Dependency Decisions

| Package | Version | Decision | Reasoning |
| --- | --- | --- | --- |
| Existing stack | See `package.json` | Kept unchanged (`0` added runtime/dev deps in `package.json`) | Only `version` bumped to `2.1.1-beta.1`, dual-arch macOS packaging scripts added, and Python QA oracle packages pinned separately in [scripts/qa/requirements-qa.lock.txt](scripts/qa/requirements-qa.lock.txt). |
| **DICOM Library ADR (Phase 7)** | Self-contained (`src/engine/dicom/`) vs. `@cornerstonejs/core` / `dcmjs` | Selected zero-dependency strict-TS engine | Avoids WASM/`SharedArrayBuffer`/COOP+COEP/WebGL2 multi-window conflicts under Electron `sandbox: true` & CSP (`script-src 'self'`). Supports Implicit VR LE, Explicit VR LE/BE, RLE Lossless (PS3.5 Annex G), and JPEG Baseline (`Blob`/`createImageBitmap`), with clean actionable warnings on JPEG 2000 / JPEG-LS. |

---

## Milestone History

### [2026-12-15] Full-Codebase 21-Bug Remediation (`BUG-01`–`BUG-21`) — Completed Locally
- **Wave 1 (`P0 Critical` & `P1 High`, `BUG-01`–`BUG-12`):**
  - `BUG-01`: Preserved `Int8Array` signed 8-bit DICOM pixels in [src/engine/dicom/dicomDecodeWorker.ts](src/engine/dicom/dicomDecodeWorker.ts).
  - `BUG-02`: Updated `findNearestSlideByPatientZ` in [src/shared/clinicalTools.ts](src/shared/clinicalTools.ts) to enforce co-planar normals (`|dot| >= 0.95`) and project both IPPs onto the target reference normal.
  - `BUG-03`: Added `resolveSlideMmPerPt` in [src/shared/clinicalTools.ts](src/shared/clinicalTools.ts) and wired per-pane `mmPerPt` across [src/renderer/App.tsx](src/renderer/App.tsx), [src/renderer/hooks/useDicomClinicalState.ts](src/renderer/hooks/useDicomClinicalState.ts), [src/renderer/components/SlideCanvas.tsx](src/renderer/components/SlideCanvas.tsx), [src/renderer/components/PresenterDashboard.tsx](src/renderer/components/PresenterDashboard.tsx), [src/renderer/components/SmartBoardWorkspace.tsx](src/renderer/components/SmartBoardWorkspace.tsx), and [src/renderer/components/AudienceView.tsx](src/renderer/components/AudienceView.tsx).
  - `BUG-04`: Rendered DICOM pixel/bitmap backdrops during PDF/Handout/PNG/JPEG exports in [src/engine/export/exportEngine.ts](src/engine/export/exportEngine.ts) (via dynamic `@engine/dicom/dicomPixelPipeline` import to avoid Rollup chunk TDZ cycles) and forwarded `dicomWindowLevel` from `App.tsx`.
  - `BUG-05`: Enforced `stat`-before-`readFile` size limits (`readFileWithinSizeLimit`, `resolveMaxIpcFileBytes`) in [src/main/security/fileCapabilities.ts](src/main/security/fileCapabilities.ts) and [src/main/index.ts](src/main/index.ts).
  - `BUG-06`: Added `getActiveDicomSyncForToken` in [src/main/syncCoordinator.ts](src/main/syncCoordinator.ts) for secondary multi-pane DICOM broker reads in `src/main/index.ts` and surfaced secondary DICOM sync status/error banners in `AudienceView.tsx`.
  - `BUG-07`: Added studio-only `recovery:reopen-source` IPC (`src/shared/ipc.ts`, `src/main/security/ipcAuthorization.ts`, `src/main/recoveryManager.ts`, `src/main/dicomStudyBroker.ts`, `src/main/preload.ts`, `src/main/index.ts`) with main-owned `trustedSource` stripping in `listRecoverySnapshots`, full PDF/DICOM/PPTX rehydration + `syncSessionSwitch` in `App.tsx`, and `clearRecovery` on `onCloseDocTab`.
  - `BUG-08`: Fixed missing `handleDoubleClick` `useCallback` dependencies for `roiPolygon` commit in `SlideCanvas.tsx`.
  - `BUG-09`: Added sliding FIFO decoded-pixel retention within 85% budget + `evictedCount` accounting in [src/engine/dicom/dicomSeries.ts](src/engine/dicom/dicomSeries.ts) and [src/engine/dicom/dicomPixelPipeline.ts](src/engine/dicom/dicomPixelPipeline.ts).
  - `BUG-10`: Buffered drag coordinates locally during `onPointerMove` and committed placement once on release in [src/renderer/components/AnnotationToolbar.tsx](src/renderer/components/AnnotationToolbar.tsx) and [src/renderer/components/QuickSmartBoardDock.tsx](src/renderer/components/QuickSmartBoardDock.tsx).
  - `BUG-11` & `BUG-12`: Gave `PresenterDashboard.tsx` full `1×2`/`2×2`/cross-doc/Quick Ink multi-pane parity, added `pointerPaneId` routing across Studio/Presenter/Smart Board/Audience, and wired pointer + calibration props into `SmartBoardWorkspace.tsx`.
- **Wave 2 (`P2 Medium`, `BUG-13`–`BUG-18`):**
  - `BUG-13`: Added `helpOpen`, `activeTourId`, and `recoveryEntries.length > 0` keyboard modal guards in `App.tsx` plus capture-phase `Escape` handling in [src/renderer/components/HelpOnboardingDialog.tsx](src/renderer/components/HelpOnboardingDialog.tsx).
  - `BUG-14`: Added in-memory `cachedSettings` and serialized `updateSettings` in `StorageAndRecoveryManager` (`src/main/recoveryManager.ts`), used across `src/main/index.ts` with `broadcastSettingsChanged` in `displays:set-prefs`.
  - `BUG-15`: Added `try/catch setPointerCapture`, `onPointerCancel`, and `onLostPointerCapture` across [src/renderer/components/MprViewer.tsx](src/renderer/components/MprViewer.tsx), `AnnotationToolbar.tsx`, and `QuickSmartBoardDock.tsx`, plus multi-touch capture and `onPointerLeave` guard in `SlideCanvas.tsx`.
  - `BUG-16`: Rasterized JPEG Baseline DICOM frames via `extractDicomPixelsFromRgba` (`dicomPixelPipeline.ts`, `SlideCanvas.tsx`) so Window/Level, Presets, and Invert apply uniformly.
  - `BUG-17`: Added `slideDimsByDocId` viewport aspect-ratio scaling to `setPaneDocument` in [src/shared/multiPane.ts](src/shared/multiPane.ts) and callers in `App.tsx`.
  - `BUG-18`: Enforced decompressed per-entry and cumulative Zip limits (`PPTX_LIMITS`) in [src/engine/parser/pptxParser.ts](src/engine/parser/pptxParser.ts).
- **Wave 3 (`P3 Low`, `BUG-19`–`BUG-21`):**
  - `BUG-19`: Added `'cobbAngle'`, `'roiEllipse'`, and `'roiPolygon'` to `isDrawStartTool` locked-layer check in `SlideCanvas.tsx`.
  - `BUG-20`: Added `AnnotationStore.pruneDocument` in [src/engine/annotations/annotationEngine.ts](src/engine/annotations/annotationEngine.ts) and pruned closed-doc annotations, Quick Ink, camera bookmarks, calibrations, and `liveAudienceDoc` in `App.tsx:onCloseDocTab`.
  - `BUG-21`: Passed `onSwitchMode={handleChangeMode}` to `SpotlightTourOverlay` in `App.tsx` and tightened `isTrustedOnboardingVideoUrl` in [src/renderer/onboarding/demoVideoCatalog.ts](src/renderer/onboarding/demoVideoCatalog.ts) to the pinned `onboarding-videos-v1` release path.
- **Verification Results:**
  - `npm run typecheck`: exit `0` (`0` errors).
  - `npm test`: exit `0` (**`36 / 36` test files, `291 / 291` tests passed**, `3.22s`).
  - `npm run build`: exit `0` (`vite build` + `tsc -p tsconfig.electron.json`, `0` circular chunk warnings).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron`: exit `0` (`loadedSampleTitle: true`, `loadWaitMs: 339`, `canvasCount: 6`, `nonZeroPixels: 6400`, `exceptions: []`).
  - `node scripts/qa/qa_multipane_and_cine_ui.cjs`: exit `0` (**`5 / 5 PASS`**, `exceptions: 0`).

### [2026-12-13] Workstream B — Multi-Pane Independence, Annotation Isolation, Audience Mirroring & Medical Video Cine (`feat/multipane-independence-and-medical-cine`, Round 2B Closure) — Completed Locally, PR #3 Updated
- **Completed Architecture & Remediation Work:**
  - Implemented unified `1×1`/`1×2`/`2×2` multi-pane workspace ([src/shared/multiPane.ts](src/shared/multiPane.ts)), scope-isolated annotations/eraser/undo/redo/pins/whiteboard (`pane::<paneId>::<docId>::<slideId>`), `.sfsession` schema v2 serialization & migration ([src/shared/teachingSession.ts](src/shared/teachingSession.ts)), export folding (`mergePaneAnnotationsForExport`), Audience multi-pane mirroring with secondary PDF/DICOM support ([src/renderer/components/AudienceView.tsx](src/renderer/components/AudienceView.tsx), [src/main/syncCoordinator.ts](src/main/syncCoordinator.ts)), and frame-accurate medical video cine ([src/shared/mediaPlayback.ts](src/shared/mediaPlayback.ts), [src/renderer/components/MediaOverlayPlayer.tsx](src/renderer/components/MediaOverlayPlayer.tsx)).
  - Closed all 23 targeted review/bug-hunt defects (`B-01`..`B-04`, `R-01`..`R-21`, `T-01` in [qa-reports/BUG_HUNT_AND_FIX_REPORT.md](qa-reports/BUG_HUNT_AND_FIX_REPORT.md)): committed vs rAF viewport ref split in [src/renderer/App.tsx](src/renderer/App.tsx), Presenter per-pane wiring ([src/renderer/components/PresenterDashboard.tsx](src/renderer/components/PresenterDashboard.tsx)), `cancelPendingRelayRequests` `excludeStudyTokens` protection ([src/main/dicomStudyBroker.ts](src/main/dicomStudyBroker.ts), [src/main/index.ts](src/main/index.ts)), initial frozen snapshot & secondary cleanup guards (`AudienceView.tsx`), whiteboard per-pane clear & scope, `remapSessionAnnotationsToDocument` scope preservation, `commitTransaction()` peer-pane redo isolation ([src/engine/annotations/annotationEngine.ts](src/engine/annotations/annotationEngine.ts)), `pruneClosedDocumentFromPanes` `retainedPanes` pruning, per-pane radiology & `dicom-privacy` `paneId` routing ([src/shared/ipc.ts](src/shared/ipc.ts)), collision-safe `buildPoolKey` + `try/catch` + `Space` capture + inline error banners (`MediaOverlayPlayer.tsx`), and Gestures select option alignment ([src/renderer/components/Dialogs.tsx](src/renderer/components/Dialogs.tsx)).
  - Added 5 targeted regression tests in [tests/multiPaneAnnotationIsolation.test.ts](tests/multiPaneAnnotationIsolation.test.ts), [tests/multiPaneArchitecture.test.ts](tests/multiPaneArchitecture.test.ts), [tests/medicalVideoCine.test.ts](tests/medicalVideoCine.test.ts), and [tests/dicomScalabilityAndAudienceSync.test.ts](tests/dicomScalabilityAndAudienceSync.test.ts).
  - Extended [scripts/qa/generate_video_fixtures.cjs](scripts/qa/generate_video_fixtures.cjs) (all 8 standard CFR presets `23.976`–`60` fps), [scripts/qa/qa_multipane_and_cine_ui.cjs](scripts/qa/qa_multipane_and_cine_ui.cjs) (W1 committed React state + no-snap-back assertion; W4 `60fps` `+1f` pixel check), and [scripts/qa/qa_full_product_ui.cjs](scripts/qa/qa_full_product_ui.cjs) (`schemaVersion === 2`, popover `Z-Lock`, B1 layer-show rAF wait, D1 `React.lazy` poll).
- **Authoritative Verification Results (Apple M1 macOS, Hardware Smart Board & Native Windows Runtime Remain Hardware-Gated):**
  - `npm run typecheck`: exit `0` (`0` errors).
  - `npm test`: exit `0` (**`35 / 35` files, `269 / 269` tests**, `6.08 s`).
  - `npm run build`: exit `0` (`4.25 s`, `dist/assets/index-Ds4F-MaG.js` = `546.19 kB` / `141.88 kB` gzip — Vite >500 kB notice).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron`: exit `0` (`loadWaitMs: 349`, `exceptions: []`).
  - `node scripts/qa/generate_video_fixtures.cjs`: exit `0` (8/8 CFR WebM clips verified with `ffmpeg` & `ffprobe`).
  - `node scripts/qa/qa_multipane_and_cine_ui.cjs`: exit `0` (**`5 / 5 PASS`**, `exceptions: 0`, `23 s`; `p1ZoomIndep: 1.655`, `p3ZoomRetained: 1.287`, `aud2x2PaneCount: 4`, `delta24: 0.0434`, `delta60: 0.0167`, `initialSharedBlobCount: 1 -> 0`).
  - `node scripts/qa/qa_smartboard_soak.cjs --mode=smoke`: exit `0` (**`PASS`**, `22,135 ms`, `42` nav P50/P95 `32.3/32.7 ms`, `1,043` rAF P50/P95 `16.7/17.6 ms`, `stallsOver2s=0`, `maxMainLoopMs=444.86 ms`, `exceptions: []`).
  - `npx tsx scripts/qa/qa_resource_policy_bench.ts`: exit `0` (`256 -> 128 MiB`, `80/80` markers intact, `0 B` after close).
  - `node scripts/qa/qa_full_product_ui.cjs`: exit `0` (**`7 / 7` Groups `A–G PASS`**, `exceptionsRun1: 0`, `exceptionsRun2: 0`).
- **Reports Updated:** [qa-reports/SLIDEFLOW_COMPLETE_STABILITY_AND_MULTIPANE_QUALIFICATION.md](qa-reports/SLIDEFLOW_COMPLETE_STABILITY_AND_MULTIPANE_QUALIFICATION.md), [qa-reports/MULTIPANE_ARCHITECTURE_AND_ISOLATION_REPORT.md](qa-reports/MULTIPANE_ARCHITECTURE_AND_ISOLATION_REPORT.md), [qa-reports/MEDICAL_VIDEO_CINE_REPORT.md](qa-reports/MEDICAL_VIDEO_CINE_REPORT.md), [qa-reports/AUDIENCE_MULTIPANE_MIRROR_REPORT.md](qa-reports/AUDIENCE_MULTIPANE_MIRROR_REPORT.md), [qa-reports/BUG_HUNT_AND_FIX_REPORT.md](qa-reports/BUG_HUNT_AND_FIX_REPORT.md).

### [2026-12-09] Workstream A Closure — Recovery Race, Interrupted Gesture & Flight Recorder Audit (`fix/smartboard-freeze-and-performance`, `QA-FINAL-20261209T151328Z`) — Completed
- **Dispositions (`SMARTBOARD-WIN-HANG-20261209-LECTURE-01`):** `CODE DEFECT CONFIRMED AND FIXED` · `CONTRIBUTING FACTOR CONFIRMED AND FIXED` · `INCIDENT NOT REPRODUCED` · `PHYSICAL HARDWARE VALIDATION PENDING` · `ENVIRONMENT/HARDWARE BLOCKED` (physical 20–30s Smart Board lecture capture remains hardware-gated via `Run-SlideFlow-SmartBoard-Diagnostics.bat`). See [qa-reports/SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md](qa-reports/SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md).
- **Additional Audit Defects Closed (`fix/smartboard-freeze-and-performance` HEAD):**
  - **Recovery Clear Race & Retry Guard:** Added per-doc `recoveryEpochs` + `globalClearEpoch`, synchronous validation/unlink + async cleanup queued behind active writes (`clearRecoverySnapshot`, `clearAllRecoverySnapshots`), `hasPendingWrites()` / `flushPendingWrites()`, and write error propagation in [src/main/recoveryManager.ts](src/main/recoveryManager.ts), plus `inFlightAutosaveDocsRef` + promise-gated `lastAutosavedRevRef` update in [src/renderer/App.tsx](src/renderer/App.tsx).
  - **Annotation `temporaryCount` Invariant:** Added `getTemporaryCount()` and `recalculateTemporaryCount()` in `cancelTransaction()`, `eraseAlongSegment()`, and `updateItemsById()` ([src/engine/annotations/annotationEngine.ts](src/engine/annotations/annotationEngine.ts)).
  - **Interrupted Smart Board Gestures:** Extracted shared `abortActiveGesture()` for `onWindowBlur` + `handlePointerCancelOrLostCapture` (`onPointerCancel` & `onLostPointerCapture`) in [src/renderer/components/SlideCanvas.tsx](src/renderer/components/SlideCanvas.tsx), rolling back uncommitted strokes, erasures, marquees, and move/resize previews cleanly.
  - **Multi-Window Flight Recorder Attribution, Deduplication, Atomic Export & 10-Category Privacy:** Added `'studio'` + `'audience'` independent tracking (`roleStates`, `unregisterWindowRole`), deduplicated stall+unresponsive correlation, ring-buffer wrap preservation, atomic writes + `flushPendingWrites()` ([src/main/flightRecorder.ts](src/main/flightRecorder.ts)), strict `assertValidDiagnosticHeartbeat` ([src/main/security/ipcAuthorization.ts](src/main/security/ipcAuthorization.ts)), hardened UNC/drive/clinical-filename/case-insensitive key redaction ([src/shared/diagnostics.ts](src/shared/diagnostics.ts)), Audience diagnostics wiring ([src/renderer/components/AudienceView.tsx](src/renderer/components/AudienceView.tsx)), and targeted `syncStudioBackgroundThrottling()` + `hasPendingWrites()` fast-path `before-quit` flush ([src/main/index.ts](src/main/index.ts)).
  - **Harness Modes & PR CI Coverage:** Updated [scripts/qa/qa_smartboard_soak.cjs](scripts/qa/qa_smartboard_soak.cjs) with distinct `--mode=smoke` (`SHORT_CI_SMOKE`), `--mode=stress` (`CONTROLLED_STRESS`), and `--mode=soak` (`EXTENDED_SOAK`, `--duration-min=30|120`), plus PR trigger `feat/**` & `fix/**` in [.github/workflows/build-installers.yml](.github/workflows/build-installers.yml).
- **Verification Results:**
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: PASS (**`31 / 31` files, `245 / 245` tests**, `6.21s`, incl. `flightRecorder.test.ts` `6/6` + `smartBoardFreezeHardening.test.ts` `8/8` + `ipcSecurity.test.ts` `26/26`).
  - `npm run build` & `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron`: PASS (`index-DpFBTYlL.js` `498.40 kB / 128.33 kB` gzip, `loadWaitMs: 540`, `0` exceptions, clean exit `0`).
  - `SLIDEFLOW_DIAGNOSTICS=1 node scripts/qa/qa_smartboard_soak.cjs --mode=smoke` (`SHORT_CI_SMOKE`, `21,017 ms`): PASS (`42` nav P50/P95 `32.1/32.5 ms`, `1,122` rAF P50/P95 `16.7/18.5 ms`, `audienceHeartbeatsObserved=6`, `stallsOver2s=0`, `rawBundleCheckHasUserLeak=false`, `exceptions=[]`).
  - `SLIDEFLOW_DIAGNOSTICS=1 node scripts/qa/qa_smartboard_soak.cjs --mode=stress` (`CONTROLLED_STRESS`, `69,913 ms`, `12` rounds, `6` fixtures incl. `540 CT`): PASS (`168` nav P50/P95 `32.3/32.7 ms`, `4,045` rAF P50/P95 `16.7/18.1 ms`, `audienceHeartbeatsObserved=27`, `stallsOver2s=0`, `maxMainLoopMs=887.62 ms`, `rawBundleCheckHasUserLeak=false`, `exceptions=[]`).

### [2026-12-09] Smart Board Freeze Root-Cause Investigation, Flight Recorder & Windows Performance Hardening (`fix/smartboard-freeze-and-performance`) — Completed
- **Incident Tracked & Verdict:** `SMARTBOARD-WIN-HANG-20261209-LECTURE-01` (P1, intermittent 20–30s lecture freeze x2 on physical Windows + Smart Board) -> classified **`MULTIPLE CONTRIBUTING CAUSES FOUND`** (physical 20–30s hardware reproduction remains `HARDWARE-BLOCKED` pending on-site `Run-SlideFlow-SmartBoard-Diagnostics.bat` telemetry; single-display simulation reproduced ~25s Chromium occluded-window `rAF` throttling when Audience covered Studio). See [qa-reports/SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md](qa-reports/SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md).
- **Code Commit / Run ID / Timestamp:** `e185d7d` (`e185d7d3a54ba93c91d928f0244be4fc87d321c2`) / `QA-FINAL-20261209T143838Z`
- **CI / Draft Prerelease:**
  - GitHub Actions CI Run `48319498039`: https://github.com/sasagaber0-afk/MyRebo/actions/runs/48319498039 — `Build & Verify (Windows x64)` **`success`**, `Build & Verify (macOS Intel x64)` **`success`**, `Build & Verify (macOS ARM64)` **`cancelled`** (hosted `macos-15` runner queued ~15m twice with `stepCount: 0`; verified locally on Apple Silicon M1 from identical `e185d7d`), `Merge Dual-Arch` **`skipped`** (prior `4/4` green CI preserved at Run `48229410570`).
  - Draft Prerelease `v2.1.1-beta.1` (`406446f`, 11 unsigned assets) and PR #1 preserved untouched; follow-up PR opened from `fix/smartboard-freeze-and-performance` -> `feat/windows-migration`.
- **Engineering, Diagnostics & Performance Work (`e185d7d`):**
  - **Opt-In Smart Board Flight Recorder (`SLIDEFLOW_DIAGNOSTICS=1`):** Created [src/shared/diagnostics.ts](src/shared/diagnostics.ts), [src/main/flightRecorder.ts](src/main/flightRecorder.ts), [src/renderer/diagnosticsClient.ts](src/renderer/diagnosticsClient.ts), and `tests/flightRecorder.test.ts` (`5/5` PASS), wired via [src/shared/ipc.ts](src/shared/ipc.ts), [src/main/security/ipcAuthorization.ts](src/main/security/ipcAuthorization.ts), [src/main/preload.ts](src/main/preload.ts), [src/main/index.ts](src/main/index.ts), [src/renderer/components/Dialogs.tsx](src/renderer/components/Dialogs.tsx) (`Mark Freeze Incident` + `Export Local Diagnostics`), and [src/renderer/App.tsx](src/renderer/App.tsx). Captures main event-loop delay/utilization, slow IPC `>= 100 ms`, `unresponsive`/`responsive`, 1 Hz renderer longtasks/rAF/passive pointer counts, automatic `> 2500 ms` stall detection, and redacted local bundle export (zero no-op overhead when disabled).
  - **On-Site Windows Lecture Capture Kit:** Created [scripts/qa/capture_smartboard_session.ps1](scripts/qa/capture_smartboard_session.ps1) (process tree + Win32 `GetGuiResources` GDI/USER counts), [scripts/qa/inspect_smartboard_windows_events.ps1](scripts/qa/inspect_smartboard_windows_events.ps1) (Event IDs 1000/1001/1002, 4101 TDR, 2004, Disk, WHEA), [scripts/qa/Run-SlideFlow-SmartBoard-Diagnostics.bat](scripts/qa/Run-SlideFlow-SmartBoard-Diagnostics.bat), and bilingual [qa-reports/SMARTBOARD_DIAGNOSTICS_USER_GUIDE.md](qa-reports/SMARTBOARD_DIAGNOSTICS_USER_GUIDE.md) + updated [qa-reports/SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md](qa-reports/SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md).
  - **Confirmed Freeze & UI Stall Fixes (`tests/smartBoardFreezeHardening.test.ts` `5/5` PASS):**
    - WeakMap O(1) revision diffing + `1500ms` interaction deferral + removal of `sessions` interval churn + serialized per-`docId` `recoveryWriteChains` ([src/renderer/App.tsx](src/renderer/App.tsx), [src/main/recoveryManager.ts](src/main/recoveryManager.ts)).
    - `AnnotationStore.pruneExpiredTemporary()` O(1) `temporaryCount` fast path ([src/engine/annotations/annotationEngine.ts](src/engine/annotations/annotationEngine.ts)).
    - Bounded `STYLUS_ACTIVE_LEASE_MS = 1200`, active contact `(sample.pressure ?? 0) > 0` gating, `4000ms` `pruneStaleTouches`, rAF `schedulePointerUiFlush`, `onLostPointerCapture`, and `window` `blur` reset ([src/engine/input/gestureEngine.ts](src/engine/input/gestureEngine.ts), [src/renderer/components/SlideCanvas.tsx](src/renderer/components/SlideCanvas.tsx)).
    - Isolated `React.memo` `<SmartBoardClock />` ([src/renderer/components/SmartBoardWorkspace.tsx](src/renderer/components/SmartBoardWorkspace.tsx)) + windowed virtualization in [src/renderer/components/LeftSidebar.tsx](src/renderer/components/LeftSidebar.tsx) (`> 40` slides, `overscan = 6`).
    - Worker navigation priority yield `notifyUserInteraction(120)` ([src/engine/dicom/dicomWorkerPool.ts](src/engine/dicom/dicomWorkerPool.ts)), rAF-coalesced `sendLiveViewportToAudience` ([src/renderer/App.tsx](src/renderer/App.tsx)), and `2.25 GiB` recovery band hysteresis in `evaluateResourcePolicyWithHysteresis` ([src/shared/resourcePolicy.ts](src/shared/resourcePolicy.ts)).
- **Qualification & Validation Results (`e185d7d` + CI Run `48319498039`):**
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: PASS (**`31 / 31` files, `241 / 241` tests**, `6.85s`; `tests/flightRecorder.test.ts` `5/5`, `tests/smartBoardFreezeHardening.test.ts` `5/5`, `tests/ipcSecurity.test.ts` `26/26`).
  - `npm run build` & `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron`: PASS (`index-Cl184WCc.js` `496.84 kB / 127.87 kB` gzip, `loadWaitMs: 510`, `0` exceptions).
  - `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac:arm64` + `qa_macos_native_dmg.cjs`: PASS (`SlideFlow-Studio-2.1.1-beta.1-arm64.dmg`, `138,169,792` B, unsigned ad-hoc, `0` exceptions).
  - `qa_full_product_ui.cjs --binary=...` (`2.1.1-beta.1` packaged): **`7 / 7` Groups A–G PASS**, `0` exceptions; 60-page PDF open improved **`1023.68 -> 505.19 ms`**.
  - `qa_resource_policy_bench.ts`: PASS (`256 -> 128 MiB` decoded LRU, `80/80` markers intact, `0/0` after close).
  - `qa_smartboard_soak.cjs --mode=smoke` (`SLIDEFLOW_DIAGNOSTICS=1`): PASS (`42` nav P50/P95 `31.4 / 33.4 ms`, Max `45.3 ms`; `1,100` rAF P50/P95 `16.7 / 17.7 ms`; `stallsOver2s=0`, `stallsOver20s=0`, `maxMainLoopMs=481.3 ms`, `slowIpcCount=8`, `exportedBundleRedacted=true`, `rawBundleCheckHasUserLeak=false`, `exceptions=[]`).
  - Windows Native CI (`48319498039`, `windows-latest`, `AMD EPYC 7763`, `SOFTWARE_SWIFTSHADER`, `Hardware GPU: HARDWARE-GATED`): PASS (`9/9` installer/shortcut/uninstall checks, `0` failedChecks, `0` exceptions; Cold Mid `1647.8 ms`, Warm Mid `900.36 ms`, Cold Low `988 ms`; Mid `267 CT` `1264.49 ms` / scrub P50/P95 `49.36/55.78 ms` / MPR `427.98 ms` / Audience `996.83 ms` (`267/267`); Low `Affinity=3` `48 MR` `531.53 ms` + MPR `345.59 ms` + Audience `951.7 ms`, `540 CT` `3064.63 ms` / scrub P50/P95 `89.46/135.98 ms` / restore `353.14 ms` (`298` evict, `14` redecode) / Audience `1266.98 ms` (`540/540`)).
  - macOS Intel x64 CI (`48319498039`, `macos-15-intel`): PASS (`241/241` tests + `macos-x64-release` `282,484,645` B). Hosted `macos-15` ARM64 timed out twice in GitHub runner queue (`stepCount: 0`, skipping `Merge Dual-Arch`).

### [2026-12-09] Windows Performance Qualification, Packaged `2.1.1-beta.1` E2E & Cross-Platform 4/4 CI Closure (`qa/windows-performance-and-release-closure`) — Completed
- **Code Commit / Run ID / Timestamp:** `58e8bb8` (`58e8bb82515dabcd7238187a212510cec047015c`) / `QA-FINAL-20261209T044512Z` (`generatedAt: 2026-12-09T04:45:12.439Z`)
- **PR / CI / Draft Prerelease:**
  - PR #1 (`fix/qa-final-stability-and-reproducibility` -> `feat/windows-migration`, updated with closure summary for `qa/windows-performance-and-release-closure`): https://github.com/sasagaber0-afk/MyRebo/pull/1
  - GitHub Actions CI Run `48229410570` (**4 / 4 jobs green**): https://github.com/sasagaber0-afk/MyRebo/actions/runs/48229410570 (`Build & Verify (Windows x64)` `success`, `Build & Verify (macOS ARM64)` `success`, `Build & Verify (macOS Intel x64)` `success`, `Merge Dual-Arch macOS YML & Verify All Artifacts` `success` -> `combined-release-bundle` `663,184,725` B)
  - Draft Prerelease `v2.1.1-beta.1` (`406446f` / CI `48171120439`, 11 unsigned assets): preserved untouched per safety policy (`https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf`)
- **Engineering, Performance & QA Hardening (`58e8bb8`):**
  - **Strict Windows Native QA False-Pass Guards & Full-Series DICOM E2E:** Added [scripts/qa/windowsQaHelpers.cjs](scripts/qa/windowsQaHelpers.cjs) + `7` unit tests in [tests/windowsQaHarness.test.ts](tests/windowsQaHarness.test.ts) and rewrote [scripts/qa/ci_verify_windows_native.cjs](scripts/qa/ci_verify_windows_native.cjs) to enforce strict FAIL on installer, executable, desktop/Start Menu shortcuts (verified against installer config), relaunch, uninstaller/shortcut/temp cleanup, explicit `SOFTWARE_SWIFTSHADER` (`HARDWARE-GATED (Not Verified)`), PowerShell `Get-CimInstance Win32_Process` process-tree memory, and 20-step multi-slice CT/MR workflows (`48` MR+MPR, `267` CT+MPR+Audience, and preflight-gated `540`-slice eviction/restoration+Audience) under `mid` & `low` (`ProcessorAffinity = 3`) `SIMULATED_RESOURCE_PROFILE` modes.
  - **Adaptive Resource-Aware Concurrency & Cache Policy:** Implemented [src/shared/resourcePolicy.ts](src/shared/resourcePolicy.ts) (`low` 1 worker / `128 MiB` decoded / `64 MiB` raw / `32 MiB`/doc / `[1]` prefetch; `mid` 2 workers / `256`/`128`/`64 MiB`; `high` up to 4 workers), wired through [src/shared/ipc.ts](src/shared/ipc.ts), [src/main/preload.ts](src/main/preload.ts), [src/main/index.ts](src/main/index.ts), [src/engine/dicom/dicomWorkerPool.ts](src/engine/dicom/dicomWorkerPool.ts), [src/engine/dicom/dicomPixelPipeline.ts](src/engine/dicom/dicomPixelPipeline.ts), [src/renderer/App.tsx](src/renderer/App.tsx), [src/renderer/components/AudienceView.tsx](src/renderer/components/AudienceView.tsx), and [src/renderer/components/SlideCanvas.tsx](src/renderer/components/SlideCanvas.tsx), verified by `4` tests in [tests/resourcePolicy.test.ts](tests/resourcePolicy.test.ts) and before/after 540-slice benchmark [scripts/qa/qa_resource_policy_bench.ts](scripts/qa/qa_resource_policy_bench.ts) (`256 MiB -> 128 MiB` decoded cache cap, `80/80` pixel marker integrity, `0 B` after close).
  - **Packaged `2.1.1-beta.1` Full Product E2E & Serialized Settings Epoch Guard:** Extended [scripts/qa/qa_full_product_ui.cjs](scripts/qa/qa_full_product_ui.cjs) with `--binary=<path>`, exposing a real rapid `touch-lock` race where concurrent `settings:save` disk completions echoed stale `settings:changed` back to Studio. Resolved via serialized `settingsSaveChain` ([src/main/recoveryManager.ts](src/main/recoveryManager.ts)), monotonic `settingsSaveEpoch` ([src/main/index.ts](src/main/index.ts)), `pendingSettingsSaveCountRef` + `persistSettings` ([src/renderer/App.tsx](src/renderer/App.tsx)), and Test 7 in [tests/smartBoardExperience.test.ts](tests/smartBoardExperience.test.ts).
  - **CI Resilience:** Updated [.github/workflows/build-installers.yml](.github/workflows/build-installers.yml) with `'qa/**'` push trigger, 3-attempt `npm ci` retry loop for transient GitHub network DNS errors, and `SLIDEFLOW_WIN_STRESS: '1'`. `0` added runtime/dev npm deps in [package.json](package.json).
- **Qualification & Validation Results (`58e8bb8` + CI Run `48229410570`):**
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: PASS (**`29 / 29` files, `231 / 231` tests**, `5.92s`).
  - `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac:arm64`: PASS (`SlideFlow-Studio-2.1.1-beta.1-arm64.dmg`, `138,167,234` bytes).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron`: PASS (`loadWaitMs: 477`, `0` exceptions).
  - `node scripts/qa/qa_macos_native_dmg.cjs`: PASS (`2.1.1-beta.1 arm64`, unsigned ad-hoc, `0` exceptions).
  - **Packaged `2.1.1-beta.1` Full Product E2E (`qa_full_product_ui.cjs --binary=...`):** **`7 / 7` Groups A–G PASS**, `appVersion: "2.1.1-beta.1"`, `binaryMode: "packaged-release"`, `0` exceptions across Run 1 & Run 2.
  - **Windows Native CI (`48229410570`, `win32 x64 10.0.26100`, `AMD EPYC 9V74`, `SOFTWARE_SWIFTSHADER`, `Hardware GPU: HARDWARE-GATED (Not Verified)`):** PASS (`0` failedChecks, `0` exceptions). Mid (`2` workers, `256 MiB`): `267`-CT `openMs=959.91`, `scrub P50/P95=34.47/45.28 ms`, `rAF P50/P95=15.6/15.7 ms`, `0` dropped >33 ms, `MPR build=387.35 ms`, `Audience sync=904.37 ms (267/267)`, tree RSS `364.76 -> 683 -> 643.73 -> 697.8 MiB`, store `0/0`. Low (`ProcessorAffinity=3`, `1` worker, `128 MiB`): `48`-MR `openMs=387.44`, `MPR build=333.41 ms`, `Audience sync=874.12 ms (48/48)`; `540`-CT `openMs=2374.5`, `scrub P50/P95=70.55/116.05 ms`, `restore=254.61 ms (evict=300, redecode=16)`, `Audience sync=1090.56 ms (540/540)`, tree RSS `362.43 -> 798.85 -> 556.52 -> 935.95 MiB`, store `0/0`.

### [2026-12-09] Final Product Stabilization, Full Feature Qualification (`2.1.1-beta.1`) & Dual-Platform Release (`fix/qa-final-stability-and-reproducibility`) — Completed
- **Code Commit / Run ID / Timestamp:** `406446f` (`406446fc190da95e08fd0727ee2813ada8bad962`) / `QA-FINAL-20261209T034709Z` (`generatedAt: 2026-12-09T03:47:09.029Z`)
- **PR / CI / Draft Prerelease:**
  - PR #1 (`fix/qa-final-stability-and-reproducibility` -> `feat/windows-migration`): https://github.com/sasagaber0-afk/MyRebo/pull/1
  - GitHub Actions CI Run `48171120439`: https://github.com/sasagaber0-afk/MyRebo/actions/runs/48171120439 (`windows-latest` PASS `2m04s`, `macos-15-intel` PASS `5m50s`, `macos-15` ARM64 queued 15m02s and auto-canceled)
  - Draft Prerelease `v2.1.1-beta.1` (11 assets uploaded, unsigned): https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf
- **Phase 1 Stabilization & Product Fixes (`84d6399`..`406446f`):**
  - **AbortSignal Cleanup, Source Modification Check & Real Worker Cancellation:** Fixed listener leak in `ensureSlice()` (`dicomPixelPipeline.ts`), added O(1) bounded header+tail source fingerprint `SOURCE_MODIFIED` check (`dicomStudyBroker.ts`, `ipc.ts`), and wired worker-level queued/active task cancellation + recycle (`dicomDecodeWorker.ts`, `dicomWorkerPool.ts`), verified in [tests/dicomScalabilityAndAudienceSync.test.ts](tests/dicomScalabilityAndAudienceSync.test.ts).
  - **Multi-Process Electron RSS Leak Audit (`scripts/qa/qa_rss_investigation.cjs`):** Measured Main/Renderer/GPU/Utility RSS, `workerTargets`, V8 heap, DOM nodes, and listeners across 6 CT-267 + 3 CT-540 cycles: `+0.23 MiB` V8 heap delta, `0` DOM node delta, `0` JS listener delta, `0` workers, `0 slices / 0 B / 0 vols`; OS RSS `+142.9 MiB` traced to Chromium native allocator page reuse.
  - **Full Product E2E (`scripts/qa/qa_full_product_ui.cjs` Groups A–G) & 2 Bug Fixes:** Fixed `SmartBoardWorkspace` rapid settings race (`settingsRef` + `commitSettingsPatch` in `src/renderer/App.tsx`, + Test 6 in [tests/smartBoardExperience.test.ts](tests/smartBoardExperience.test.ts)) and fixed `audience:close` disconnect notification (`src/main/index.ts`) + reconnect full-hydration `audienceSyncNonce` (`src/renderer/App.tsx`). All **7 / 7** functional groups (A–G, covering all 32 features in [qa-reports/FEATURE_INVENTORY_AND_TEST_MATRIX.md](qa-reports/FEATURE_INVENTORY_AND_TEST_MATRIX.md)) PASSED with `0` exceptions (executed against pre-bump `2.1.0` build, followed by `2.1.1-beta.1` native installer tests on M1 ARM64 & Windows x64).
  - **Dual-Arch Packaging & Channel Feed Scripts:** Bumped version to `2.1.1-beta.1`, added [scripts/mergeMacUpdateYml.cjs](scripts/mergeMacUpdateYml.cjs), [scripts/ensureChannelUpdateYml.cjs](scripts/ensureChannelUpdateYml.cjs), dual-arch support in [scripts/verifyReleaseArtifacts.cjs](scripts/verifyReleaseArtifacts.cjs) (+ Test 21 in [tests/updater.test.ts](tests/updater.test.ts) & [tests/windowsMainUtils.test.ts](tests/windowsMainUtils.test.ts)), native macOS M1 DMG QA (`scripts/qa/qa_macos_native_dmg.cjs`), Windows CI NSIS QA (`scripts/qa/ci_verify_windows_native.cjs`), and [qa-reports/SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md](qa-reports/SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md).
- **Qualification & Validation Results (Post `406446f` + Coordinated Run `QA-FINAL-20261209T034709Z`):**
  - `npm run typecheck`: PASS (0 errors).
  - `npm test`: PASS (**`27 / 27` files, `219 / 219` tests**, `6.48s`).
  - `npm run build` & `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin arm64`): PASS (`index-BzXH8xkz.js` `486.61 kB` / `124.38 kB` gzip, `loadWaitMs: 356`, `0` exceptions).
  - **Differential (`pydicom 3.0.2 + numpy 2.5.5`):** **`1062 / 1065` (`99.72%`)** supported files passed out of `1084` total corpus files (`15` unsupported + `3` malformed fail-closed + `1` DICOMDIR + `3` known upstream malformed GDCM fixtures; `12 / 12` series PASS; `0` unexpected discrepancies).
  - **Electron DICOM UI (`qa_electron_ui.cjs`):** GPU (`ANGLE Metal M1`) **`7 / 7` PASS** (`0` dropped frames >33 ms across all studies), Software (`--disable-gpu`) **`2 / 2` PASS**, `0` exceptions.
  - **Native Installers (`2.1.1-beta.1`):** Apple Silicon M1 DMG (`SlideFlow-Studio-2.1.1-beta.1-arm64.dmg`) PASS (unsigned ad-hoc, `0` exceptions); Windows x64 CI NSIS (`SlideFlow-Studio-Setup-2.1.1-beta.1-x64.exe` on `win32 x64 10.0.26100`) PASS (ANGLE SwiftShader, Arabic/Unicode `.pptx`/`.pdf`/`.dcm`, shortcuts, recovery, Settings persistence, clean uninstall, `0` exceptions); macOS Intel x64 CI (`macos-15-intel`) PASS; `verifyReleaseArtifacts.cjs --platform=all --version=2.1.1-beta.1` PASS across all 11 release assets (`SHA256SUMS.txt`).

### [2026-12-08] QA Closure: DICOM Scalability, Audience Sync & Real-Study UI Qualification (`fix/dicom-scalability-and-audience-sync`) — Completed
- **Code Commit / Run ID / Timestamp:** `0f18cfb` / `QA-CLOSURE-20261208T200012Z` (`generatedAt: 2026-12-08T20:00:12.826Z` across [qa-reports/test-results.json](qa-reports/test-results.json) & sibling JSON/Markdown reports)
- **Completed Engineering Fixes:**
  - **Worker-Backed Eviction Restoration & Explicit Memory Caps:** Added Web Worker decode offload (`src/engine/dicom/dicomDecodeWorker.ts`, `src/engine/dicom/dicomWorkerPool.ts`) and upgraded `DicomSliceStore` (`src/engine/dicom/dicomPixelPipeline.ts`) with persistent `sliceSources` indexing, bounded `maxDecodedBytes` (`256 MiB`) + explicit `maxRawBytes` (`128 MiB` global / `64 MiB` per-doc LRU), reference-counted file-level deduplication (`inFlightByFile`), `ensureSlice`/`ensureSlices`, `subscribeSliceReady`, `@deprecated` non-truncating `exportDocumentRawBuffers()`, and source-backed lazy loading (`loadDicomStudyFromSource` in `dicomSeries.ts`). Updated `SlideCanvas.tsx`, `SlideThumbnail.tsx`, `MprViewer.tsx` (`{ ignoreMissingPixels: true }` preflight + lazy restore + unmount `releaseMprVolume`), and `useDicomClinicalState.ts`.
  - **Authorized On-Demand Audience DICOM Sync (Zero Base64 / Zero 180 MiB Truncation):** Created `src/main/dicomStudyBroker.ts`, `src/engine/dicom/audienceDicomSync.ts`, updated `src/main/syncCoordinator.ts`, `src/main/security/ipcAuthorization.ts` (strict `studio` vs `audience` channel role matrix + manifest/relay validation), `src/main/platform/launchArgs.ts` + `src/main/index.ts` (directory launch/second-instance handoff), `src/renderer/components/AudienceView.tsx`, and `src/renderer/App.tsx`.
  - **Regression Tests:** Added `9` targeted closure tests in [tests/dicomScalabilityAndAudienceSync.test.ts](tests/dicomScalabilityAndAudienceSync.test.ts).
- **Qualification & Validation Results (Single Run `QA-CLOSURE-20261208T200012Z`):**
  - `npm run typecheck`: PASS (exit `0`, `0` errors across app, Electron, and QA scripts).
  - `npm test`: PASS (**`27 / 27` test files, `214 / 214` tests**).
  - `npm run build`, `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron`, `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:dir`, and `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:win:dir`: ALL exit `0` (`package.json` & `package-lock.json` unmodified).
  - **Differential (`pydicom 3.0.2 + numpy 2.5.5`, `1,084` files incl. 540-slice eviction phantom):** `1,062` supported passed, `15` unsupported + `3` malformed fail-closed, `12 / 12` series + MPR PASS, `STS_010` Z-Lock `1.757 mm` PASS, `4` known upstream malformed conformance files documented explicitly, `0` unexpected discrepancies.
  - **Node Performance & 20-Cycle Stress (`--expose-gc`):** Peak RSS `753.39 MiB`, Peak ArrayBuffers `423.55 MiB`, 540-slice eviction restore P50=`2.174 ms` / P95=`4.283 ms` (`80 / 80` markers matched), 20-cycle open/scrub/MPR/release churn delta: heap `+0.1 MiB`, `ArrayBuffers = 0.00 MiB`, RSS `-9.97 MiB`.
  - **Electron Real-Study UI Qualification:** GPU mode (`ANGLE Metal Apple M1`) **`7 / 7` workflows PASS** & Software mode (`--disable-gpu --no-sandbox`) **`2 / 2` workflows PASS**, `0` uncaught exceptions (including full `267` CT, `540` CT eviction + Audience sync + `512 MiB` MPR cap fallback, `48` Axial MR, `24` Coronal MR, `65` LIDC CT, close/release `0 slices / 0 bytes / 0 MPR vols`, and reopen-after-close). All single-run reports live in [qa-reports/](qa-reports/).

### [2026-12-08] Full Product QA, Differential DICOM Validation & Performance Qualification (`qa/full-product-dicom-performance-qualification`) — Completed
- **Completed Work:**
  - Established external controlled DICOM corpus (`544` files across `16` groups, `40` series, `594` frames, `254.18 MB` total) from TCIA CC-BY 3.0 (`LIDC-IDRI` 65 CT, `Soft-tissue-Sarcoma` 267 CT + 48 Axial MR, `PROSTATE-DIAGNOSIS` 24 Coronal MR, `RIDER Phantom MRI` 70 MR), `uavila/dicom-test-files`, `pydicom/pydicom-data`, `malaterre/gdcmData`, and `synthetic_adversarial`, verified independently with `pydicom 3.0.2` + `numpy 2.5.5` + `python-gdcm 3.2.6`.
  - Audited `32` application features (`26` Fully Implemented, `6` Partially Implemented / hardware-gated, `0` Placeholder), executed `14` Electron CDP UI workflows (`14/14` PASS, `16` screenshots), and benchmarked startup/DICOM/MPR/15-cycle churn on Apple M1 (`8 GB` RAM).
  - **Phase 8 Fixes (`0067c59`):** Raised `MAX_MPR_VOLUME_BYTES` to `512 MiB` (enabling `267`-slice `512×512` TCIA CT MPR in `145.17 ms`), handled `RescaleType = "US"` as Unspecified per PS3.3 C.11.1.1.2, fixed blank DICOM sidebar thumbnails in `SlideThumbnail.tsx`, added DICOM/media drop batching & cross-doc `QuickSmartBoardDock` clamping in `App.tsx`, preserved fractional W/L drag (`SlideCanvas.tsx`, `MprViewer.tsx`), and capped JPEG `ImageBitmap` cache at `32` entries.
  - Authored complete qualification package under [qa-reports/](qa-reports/) (`FULL_PRODUCT_QA_REPORT.md`, `DICOM_DATASET_MANIFEST.md`, `DICOM_FEATURE_TEST_MATRIX.md`, `PERFORMANCE_BENCHMARK_REPORT.md`, `STABILITY_AND_MEMORY_REPORT.md`, `KNOWN_ISSUES_AND_LIMITATIONS.md`, `REPRODUCIBILITY_GUIDE.md`, `EXECUTION_LOG.md`, `test-results.json`, `performance-results.json`, `dataset-manifest.json`, screenshots & logs). **Engineering QA only; does not establish clinical/diagnostic readiness.**

### [2026-12-08] Clinical DICOM & MPR Reliability Hardening (`fix/clinical-dicom-reliability`) — Completed & Verified
- **Completed Work:**
  - Audited and remediated all 7 original findings (`A–G`) across the zero-dependency DICOM parser, pixel pipeline, series sorting, orthogonal MPR engine, clinical ROI/VOI units, and UI error handling while preserving `feat/windows-migration` untouched at `fb03dac`:
    - `f65450b`: Parser limits (`DICOM_LIMITS`, `safeMultiply`), strict Transfer Syntax whitelist (`describeTransferSyntax`), `Shared`/`PerFrameFunctionalGroupsSequence` (`5200,9229`/`5200,9230`) extraction, `BOT`/`EOT` encapsulated frame grouping without equal-byte guessing, `Int8Array` decoding, and truncation checks.
    - `81fe6ad`: `Float32Array` `DicomMprVolume.voxels`, removal of `SliceThickness`/`1.0mm` fallback, signed dot-product/norm/orthogonality checks, duplicate/gap/tilt rejection, general Axial/Coronal/Sagittal plane mapping, and non-CT modality units (`MR -> 'SI'`, never `'HU'`).
    - `6e21859`: Added synthetic regression suite in `tests/dicomReliabilityHardening.test.ts`.
    - `62c302d`: Resolved all Phase 5 independent audit findings (`3` High `H1–H3`, `5` Medium `M1–M5`, targeted Low `L1–L4`, and `L6` Windows `\` split): fractional VOI LUT (`computeDicomVoiLutParams`, `DicomToolbarStrip` Invert preservation), Functional Group `WindowCenter = 0` precedence + single-frame `[0]` lookup, `MIN_AXIS_ALIGNED_COMPONENT = 0.996` (~5.1°), transitive/contiguous `sortDicomSlicesInPatientSpace`, `scrubDicomMetadataBytes` `try/catch` toast in `useDicomClinicalState.ts`, 16-bit RGB rejection & RLE `highBit` shift, and non-zero `(FFFE,E0DD)` rejection. *(Follow-up message to auditor subagent hit quota `RESOURCE_EXHAUSTED (429)`; `6e21859..62c302d` verified line-by-line in Plan Mode with `0` Critical/`0` High remaining.)*
  - Authored [DICOM_RELIABILITY_AUDIT.md](DICOM_RELIABILITY_AUDIT.md), [DICOM_REGRESSION_TEST_MATRIX.md](DICOM_REGRESSION_TEST_MATRIX.md), and [DICOM_RELIABILITY_FINAL_REPORT.md](DICOM_RELIABILITY_FINAL_REPORT.md). **Engineering reliability hardening only; does not establish diagnostic readiness.**
- **Phase 6 Validation Results (on `62c302d`):**
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`26 / 26` test files passed · `204 / 204` tests passed** (`2.83s`).
  - `npm run build`: PASS (`2.45s` Vite build, `0` circular chunk or `> 500 kB` warnings).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 436`).
  - `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:dir` (`darwin arm64`): PASS (`release/mac-arm64/SlideFlow Studio.app`, `CFBundleShortVersionString = 2.1.0`, `dcm`/`dicom` registered).
  - `npm run package:win:dir`: **`NOT RUN`** (macOS `arm64` host without Wine or Windows runner).

### [2026-12-08] Phase 12 — Final Product Validation & Release — Completed & Closed
- **Completed Work:**
  - Executed fresh full-suite validation across `feat/windows-migration` at `0e3b6d8` with `0` source modifications needed after Phase 11.
  - Authored comprehensive [RELEASE_VALIDATION_REPORT.md](RELEASE_VALIDATION_REPORT.md) documenting the complete commit ledger (`1db4662..HEAD`), verified feature inventory, bundle metrics, known DICOM/signing boundaries, physical Windows/Smart Board hardware verification checklist, and reproducible local/CI build commands.
  - Closed all Phases 0–12 in `SLIDEFLOW_MASTER_ROADMAP.md` and `EXECUTION_LOG.md` without pushing to remote or publishing external releases.
- **Final Verification Results:**
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`25 / 25` test files passed · `187 / 187` tests passed** (`3.71s`).
  - `npm run build`: PASS (`vite build` `4.34s` + `tsc -p tsconfig.electron.json`; `dist/assets/index-C0mrQhUt.js` at `475.12 kB` / `120.36 kB` gzip; zero circular chunk or `> 500 kB` warnings).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `canvasCount: 6`, `nonZeroPixels: 6400`, `zoomInputVal: "3600%"`, `exceptions: []`, `loadWaitMs: 556`).

### [2026-12-08] Phase 11 — Windows & macOS Readiness — Completed, Reviewed & Checkpointed (`0e3b6d8`)
- **Completed Work:**
  - Expanded `SUPPORTED_LAUNCH_EXTENSIONS` in `src/main/platform/launchArgs.ts` to match `PRESENTATION_EXTENSIONS` (`pptx`, `ppsx`, `pptm`, `ppt`, `pdf`, `dcm`, `dicom`, `ima`, `mp4`, `m4v`, `webm`, `mov`, `mp3`, `wav`, `m4a`, `ogg`) for Windows Explorer / `second-instance` CLI handoff and macOS `open-file` events.
  - Added `.dcm` and `.dicom` (`DICOM Medical Image`, `Viewer`) entries to `build.fileAssociations` in `package.json` without altering `dependencies`, `devDependencies`, or `package-lock.json`.
  - Expanded `tests/windowsMainUtils.test.ts` (`21` tests in file) verifying Windows drive, Arabic UNC, and macOS POSIX launch paths for DICOM/media extensions, rejection of executable/script paths (`.exe`, `.bat`, `.ps1`, `.js`, `.txt`), and the 7-extension `build.fileAssociations` list alongside existing CI workflow assertions (`.github/workflows/build-installers.yml` and `release.yml`).
  - Documented Windows SmartScreen & macOS Gatekeeper signing status: local/PR `build-installers.yml` builds unsigned artifacts (`CSC_IDENTITY_AUTO_DISCOVERY: false`), whereas `.github/workflows/release.yml` signs Windows builds when `WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD` secrets are configured and signs/notarizes macOS builds when `MAC_CSC_LINK`/`APPLE_*` secrets are configured (falling back to unsigned draft builds when secrets are absent).
- **Independent Review & Verification Results:**
  - Verified `git diff --check` clean and `package-lock.json` unchanged (`0` added deps).
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`25 / 25` test files passed · `187 / 187` tests passed** (3.33s).
  - `npm run build`: PASS (2.60s, zero Rollup circular chunk or `> 500 kB` warnings).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 403`).
  - `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:dir` (`darwin arm64` unpacked dry-run): PASS (`release/mac-arm64/SlideFlow Studio.app` generated; verified `CFBundleShortVersionString = 2.1.0` and all 7 `CFBundleTypeExtensions` including `dcm` and `dicom` in `Contents/Info.plist`).

### [2026-12-08] Phase 10 — Performance & Refactoring — Completed, Reviewed & Checkpointed (`3688e83`)
- **Completed Work:**
  - Extracted domain state and resource lifecycle helpers out of `src/renderer/App.tsx` (`5409` → `5239` lines) into `src/renderer/hooks/welcomeDoc.ts` (`OpenDocSession`, `createWelcomeShowcaseDoc`), `src/renderer/hooks/useMediaPlayback.ts` (`mediaStates`, `mediaStatesRef`, `handleMediaCommand`, `applyBoardMediaCommand`), and `src/renderer/hooks/useDicomClinicalState.ts` (`dicomWindowLevel`, `dicomPrivacyMask`, `calibrationsBySlide`, `teachingCase`, `mprOpen`, `handleExportAnonymizedDicom`, `releaseDocRuntimeResources`, `releaseAllDocRuntimeResources`).
  - Configured `React.lazy` + `<React.Suspense fallback={null}>` code-splitting in `src/renderer/App.tsx` (`SmartBoardWorkspace` `14.06 kB`, `MprViewer` `9.45 kB`, `TeachingCasePanel` `6.05 kB`) and acyclic `manualChunks` in `vite.config.ts` (`icons` `50.77 kB`, `dicom` `69.35 kB`, `jszip` `97.30 kB`, `xml-zlib` `109.88 kB`, `engine-core` `112.76 kB`, `react-vendor` `223.32 kB`, `pdfjs` `334.09 kB`, `pdflib` `382.35 kB`), cutting entry `dist/assets/index-*.js` from `809.85 kB` (`221.90 kB` gzip) down to `475.12 kB` (`120.36 kB` gzip) with zero circular chunk or `> 500 kB` Vite warnings.
  - Added `tests/performanceAndLeaks.test.ts` verifying 120-slide PPTX export/parse/search latency (`< 5000ms`), `512×512` 16-bit DICOM LUT render (`< 150ms`), `256×256×20` 3D MPR volume construction + multiplanar/MIP extraction (`< 500ms`), 8-document DICOM/MPR open-close churn cleanup (`sliceCount === 0`, `rawFileCount === 0`, `totalBytes === 0`, `getMprVolumeCacheCount() === 0`), and `LRUBitmapCache` capacity eviction + prefix invalidation.
- **Independent Review & Verification Results:**
  - Verified `git diff --check` clean, `package.json` & `package-lock.json` untouched (`0` added deps), and `React.lazy` / `manualChunks` build produces zero Rollup circular chunk or `> 500 kB` warnings.
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`25 / 25` test files passed · `186 / 186` tests passed** (2.92s).
  - `npm run build`: PASS (`vite build` 2.58s + `tsc -p tsconfig.electron.json`).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 351`).

### [2026-12-08] Phase 9 — Volumetric Imaging & MPR — Completed, Reviewed & Checkpointed (`f8ce43f`)
- **Completed Work:**
  - Created `src/engine/dicom/mprVolume.ts` (`validateSeriesForMpr`, `buildMprVolumeFromSlices`, `extractMprPlaneRgba`, `mapPlaneClickToCursor`, `sampleMprCursorHu`, bounded LRU `getOrBuildMprVolume`, `releaseMprVolume`, `getMprVolumeCacheCount`).
  - Built `src/renderer/components/MprViewer.tsx` (`MprPlanePane` + 3-pane Axial/Coronal/Sagittal grid, aspect-ratio-preserving canvas layout, color-coded synchronized 3D crosshairs & reference lines, Slice/MIP/MinIP/Avg slab controls `1–30 mm`, wheel slice scroll, right-drag 16-bit W/L across all 3 planes, and clean 2D fallback notice for incompatible series).
  - Wired `MPR 3D` toggle in `DicomToolbarStrip.tsx` and `MprViewer` + `releaseMprVolume` tab-close/unload cleanup in `src/renderer/App.tsx`.
  - Created 5 spatial geometry, projection, and cache tests in `tests/mprVolumetric.test.ts`.
- **Independent Review & Verification Results:**
  - Verified `onBeforeUnload` loops `sessionsRef.current` releasing both `dicomRuntimeStore` and `releaseMprVolume`, `git diff --check` clean, and `package.json`/`package-lock.json` unchanged.
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`24 / 24` test files passed · `182 / 182` tests passed** (2.75s).
  - `npm run build`: PASS (`vite build` + `tsc -p tsconfig.electron.json`).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 335`).

### [2026-12-08] Phase 8 — Clinical Measurements, Compare & Cases — Completed, Reviewed & Checkpointed (`8458641`)
- **Completed Work:**
  - Created pure `src/shared/clinicalTools.ts` (`computeCobbAngleDeg`, `computeEllipseAreaPt2`, `computeEllipsePerimeterPt`, `computePolygonAreaPt2`, `computePolygonPerimeterPt`, `formatClinicalArea`, `computeDicomRoiStats`, `findNearestSlideByPatientZ`, `createDefaultTeachingCase`, `sanitizeTeachingCase`).
  - Extended `src/shared/documentModel.ts`, `src/shared/ipc.ts` (`SplitCompareState` `1x2`/`2x2`, `compareDocId`, `patientSpaceLock`, `extraSlideIndices`), `src/shared/teachingSession.ts` (`cobbAngle`/`roiEllipse`/`roiPolygon`, `roiStats`, per-slide `calibrationsBySlide`, `teachingCase` v1 serialization & cross-restart remapping), `src/engine/annotations/annotationEngine.ts`, and `src/engine/annotations/annotationSelection.ts`.
  - Upgraded `src/engine/renderer/slideRenderer.ts`, `src/renderer/components/SlideCanvas.tsx`, and `src/renderer/components/AnnotationToolbar.tsx` with 4-point Cobb Angle (`[0–90°]`), Ellipse ROI (drag), and Polygon ROI (click vertices / double-click or close-start) with live area (`mm²`/`cm²`/`pt²`) and exact DICOM HU statistics (`mean`, `stdDev`, `min`, `max`, `sampleCount`).
  - Built `src/renderer/components/TeachingCasePanel.tsx` and wired per-slide calibrations, Cross-Document + `2×2` Quad Compare + patient-space `Z-Lock`, and `Case` organizer + W/L snapshots into `src/renderer/components/TopBar.tsx` and `src/renderer/App.tsx`.
  - Added 5 unit and session round-trip tests in `tests/clinicalMeasurementsAndCases.test.ts`.
- **Independent Review & Verification Results:**
  - `git diff --check` clean; `package.json` & `package-lock.json` unchanged.
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`23 / 23` test files passed · `177 / 177` tests passed** (2.51s).
  - `npm run build`: PASS (`vite build` + `tsc -p tsconfig.electron.json`).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 320`).

### [2026-12-08] Phase 7 — Native 2D DICOM Foundation — Completed, Reviewed & Checkpointed (`bdc9ee0`)
- **DICOM Library ADR & Architecture:**
  - Chose a zero-dependency, strict-TypeScript DICOM Part 10 engine (`src/engine/dicom/`, `src/shared/dicomModel.ts`, `src/shared/dicomDir.ts`) keeping `package.json`/`package-lock.json` unchanged and maintaining 100% Electron `sandbox: true` + strict CSP compatibility without WASM/COOP/WebGL multi-window issues.
- **Completed Work:**
  - Created `src/shared/dicomModel.ts` (`DicomWindowLevel`, `DICOM_WINDOW_PRESETS`, `DicomSliceMeta`, `DicomSeriesSummary`, `getEffectivePixelSpacing`, `resolveDicomBurnInWarning`, `formatDicomOverlayText`) and `src/shared/dicomDir.ts` (`isDicomMagic`, `parseDicomDir` rejecting traversal/absolute/drive paths).
  - Created `src/engine/dicom/dicomParser.ts` (Implicit VR LE, Explicit VR LE/BE, RLE Lossless PackBits PS3.5 Annex G, JPEG Baseline encapsulated fragments, 12/16-bit signed sign-extension, clean unsupported warnings for JPEG 2000 / JPEG-LS, offset-preserving `scrubDicomMetadataBytes`), `src/engine/dicom/dicomPixelPipeline.ts` (`computeAutoWindowLevel`, linear VOI/Modality LUT `renderDicomSliceToRgba` with `MONOCHROME1` & `YBR_FULL`, `samplePixelValueAt`, bounded LRU `DicomSliceStore` / `dicomRuntimeStore`), and `src/engine/dicom/dicomSeries.ts` (`sortDicomSlicesInPatientSpace`, `loadDicomFilesIntoDocument`), wired into `src/engine/parser/documentLoader.ts`.
  - Hardened Main & Sync security in `src/main/security/fileCapabilities.ts` (`DICOM_EXTENSIONS`, `collectDicomFilesInDirectory` enforcing `realpathSync` containment + `DICOMDIR` + depth-4 walk + extensionless `DICM` detection + caps), `src/main/security/ipcAuthorization.ts` (`dialog:open-dicom-folder`, `dicom-window-level`, `dicom-privacy`), `src/main/syncCoordinator.ts`, `src/main/index.ts`, `src/main/preload.ts`.
  - Built `src/renderer/components/DicomToolbarStrip.tsx` and upgraded `SlideCanvas.tsx`, `TopBar.tsx`, `PresenterDashboard.tsx`, `SmartBoardWorkspace.tsx`, `AudienceView.tsx` (passive projector clean), and `App.tsx` with true 16-bit W/L rendering & drag, auto `PixelSpacing` -> `mmPerPt` calibration, default corner PHI masking + US/SC burned-in warning badge, anonymized `.dcm` export, and document close/switch cleanup.
  - Added 6 tests in `tests/dicomFoundation.test.ts` and security test #26 in `tests/ipcSecurity.test.ts`.
- **Independent Review & Verification Results:**
  - `git diff --check` clean; `package.json` & `package-lock.json` unchanged.
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`22 / 22` test files passed · `172 / 172` tests passed** (2.52s).
  - `npm run build`: PASS (`vite build` + `tsc -p tsconfig.electron.json`).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 385`).

### [2026-12-08] Phase 6 — Embedded Media & Medical Video — Completed, Reviewed & Checkpointed (`06d3153`)
- **Completed Work:**
  - Extended `src/shared/documentModel.ts` (`'media'` source format + `MediaElement.mediaAssetId`/`mimeType`/`loop`/`muted`/`autoplay`) and `src/shared/teachingSession.ts`.
  - Created pure `src/shared/mediaPlayback.ts` (`inferMediaMimeType`, `clampMediaTime`, `clampPlaybackRate`, `stepMediaFrameTime`, `computeSyncedMediaTime`, `shouldResyncMediaClock`, `applyMediaCommand`).
  - Upgraded `src/engine/parser/pptxParser.ts` (`ensureBinaryMediaAsset`, `80MB` per-asset cap, extracting `<a:videoFile>`/`<a:audioFile>`/`<p14:media>` binaries while preserving poster thumbnails and exact `rId`/raw XML round-trips) and `src/engine/parser/documentLoader.ts` (standalone video/audio file import).
  - Hardened IPC & CSP in `src/main/security/fileCapabilities.ts` (`MEDIA_EXTENSIONS`, keeping `WRITABLE_PRESENTATION_EXTENSIONS` strictly `'pptx'`), `src/main/security/ipcAuthorization.ts` (`media-src 'self' blob: data:` CSP, `dialog:open-media` studio-only role policy, `'media-command'` Audience input policy), `src/main/syncCoordinator.ts` (`cachedMediaStates` hydration + authority gating), `src/main/index.ts`, and `src/main/preload.ts` (`openMediaDialog`, `120MB` cap).
  - Built `src/renderer/components/MediaOverlayPlayer.tsx` (`MediaOverlayPlayerSurface` with `URL.createObjectURL` + `URL.revokeObjectURL` cleanup inside the `radiologyFilter` layer; `MediaOverlayTransport` with Play/Pause, Freeze, `-1f`/`+1f`, Seek, `0.25x..2x` Rate, Loop, Mute) and wired it into `SlideCanvas.tsx`, `TopBar.tsx`, `PresenterDashboard.tsx`, `SmartBoardWorkspace.tsx`, `AudienceView.tsx` (passive projector clean), and `App.tsx`.
  - Added 5 comprehensive unit/round-trip/coordinator tests in `tests/mediaPlayback.test.ts` and updated `tests/ipcSecurity.test.ts` (`dialog:open-media` + CSP `media-src` assertions).
- **Independent Review & Verification Results:**
  - Inspected `MediaOverlayPlayer.tsx`, `AudienceView.tsx`, and `SlideCanvas.tsx` diffs: verified Blob URL revocation on unmount/asset switch, `radiologyFilter` application above video frames while keeping vector annotations sharp, clean passive projector gating (`caps.canInteract`), and zero changes to `package.json`/`package-lock.json`.
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`21 / 21` test files passed · `165 / 165` tests passed** (2.36s).
  - `npm run build`: PASS (`vite build` + `tsc -p tsconfig.electron.json`).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 389`).

### [2026-12-08] Phase 5 — Smart Board Teaching Experience & Clinical Parity — Completed, Reviewed & Checkpointed (`2d35cb6`)
- **Completed Work:**
  - Created pure `src/shared/smartBoardTouch.ts` (`resolveSmartBoardPointerBehavior`, `computeReachDockPlacement`, `computeSliceScrubSteps`) supporting 5 Medical Touch modes (`navigate`, `ink`, `wl-drag`, `slice-scrub`, `touch-lock`), 4 Palm/Stylus policies (`auto`, `stylus-ink-finger-pan`, `touch-and-stylus`, `strict-stylus-only`), and 4 Reach Mode dock presets (`bottom`, `left`, `right`, `floating`), with settings persistence in `src/shared/settings.ts`.
  - Added clinical parity IPC events (`radiology-filter`, `annotations-visible`, `whiteboard-toggle`, `split-toggle`, `pins-reveal-all`) in `src/shared/ipc.ts`, `src/main/security/ipcAuthorization.ts`, `src/main/syncCoordinator.ts`, and `src/renderer/App.tsx` (respecting passive projector isolation and `operator-priority` gating).
  - Wired single-finger W/L drag, vertical Slice/Cine scrubbing + HUD, and Touch Lock / Palm-Stylus routing into `src/renderer/components/SlideCanvas.tsx`.
  - Upgraded `src/renderer/components/AudienceView.tsx` (strictly gated inside `caps.canInteract` / `caps.showFloatingDock` so passive projectors remain 100% clean) and `src/renderer/components/SmartBoardWorkspace.tsx` with lower-reach Medical Touch & Reach Dock bars and full clinical toolbar parity.
  - Created 5 comprehensive unit & coordinator tests in `tests/smartBoardExperience.test.ts`.
- **Independent Review & Verification Results:**
  - Verified Reach Bar vs bottom Floating Dock vertical clearance (`84px` offset when bottom dock is visible, `right` flip when left dock is active) and zero extra chrome on passive projectors.
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`20 / 20` test files passed · `160 / 160` tests passed** (2.58s).
  - `npm run build`: PASS (`vite build` + `tsc -p tsconfig.electron.json`).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 448`).

### [2026-12-08] Phase 4 — Shared Control Authority, Delta Sync & Per-Owner Undo — Completed, Reviewed & Checkpointed (`4a0f204`)
- **Completed Work:**
  - Extended `src/shared/ipc.ts` & `src/shared/settings.ts` with `ControlAuthorityMode` (`shared` | `operator-priority` | `board-priority`), `ControlSourceRole`, `AnnotationDeltaOp`, `applyAnnotationDeltaToMap`, `syncSeq`, `viewportOwner`, and settings validation.
  - Added per-owner undo/redo scoping (`undoForOwner`, `redoForOwner`, `canUndoForOwner`, `canRedoForOwner`) in `src/engine/annotations/annotationEngine.ts`, isolating `'operator'` vs `'board'` strokes while preserving locked layers and cross-owner redo stacks.
  - Created `src/main/syncCoordinator.ts` (`MultiDisplaySyncCoordinator`) for viewport lease arbitration (eliminating tug-of-war between Studio and Smart Board), authority gating, delta hydration snapshots (`buildHydrationSnapshot`), and display-disconnect lease release (`handleDisplayDisconnected`), and wired it into `src/main/index.ts` and `src/main/security/ipcAuthorization.ts`.
  - Wired compact `annotationDelta` sync, `controlAuthority` UI controls, and anti-echo viewport guards in `src/renderer/App.tsx`, `AudienceView.tsx`, `Dialogs.tsx`, and `PresenterDashboard.tsx`.
  - Created 4 unit/integration tests in `tests/sharedControlSync.test.ts` and expanded `tests/ipcSecurity.test.ts`.
- **Independent Review & Verification Results:**
  - Verified clean `git diff --check`, unchanged `package.json`/`package-lock.json`, and safe 1-second timer tick behavior under active board viewport leases.
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`19 / 19` test files passed · `155 / 155` tests passed** (2.74s).
  - `npm run build`: PASS (`vite build` + `tsc -p tsconfig.electron.json`).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 545`).

### [2026-12-08] Phase 3 — Unified Annotation Layers & Versioned Teaching Sessions — Completed, Reviewed & Checkpointed (`4c675a3`)
- **Completed Work:**
  - Added 5-layer annotation architecture (`Anatomy`, `Pathology`, `Teaching Notes`, `Quiz Answers`, `Live Ink`) in `src/shared/documentModel.ts` and `AnnotationStore` in `src/engine/annotations/annotationEngine.ts` with visibility filtering (`getVisibleForSlide`, `getVisibleAll`), lock enforcement across `addItem`, `eraseAlongSegment`, `eraseAtPoint`, `deleteItemsById`, `updateItemsById`, `togglePinRevealed`, `setAllPinsRevealed`, `clearSlide`, `clearLayerOnSlide`, and lock-preserving `undo`/`redo`, plus `getPersistentAll` / `loadPersistentState` separating persistent layers from `temporary: true` overlays.
  - Created `src/shared/teachingSession.ts` implementing versioned `.sfsession` schema v1 serialization, v0→v1 migration with clamping/validation, transient exclusion, and positional/ID `remapSessionAnnotationsToDocument` across restarts.
  - Added `SessionFileOpenResult`, `RecoveryEntry.sessionJson`, studio-only `'file:open-session-dialog'` handler + preload `openSessionDialog`, `.sfsession` save support in `dialog:save-file`, and `sessionJson` size validation in `src/main/index.ts`, `src/main/preload.ts`, `src/main/security/ipcAuthorization.ts`, and `src/shared/ipc.ts`.
  - Updated `src/engine/export/exportEngine.ts` (`filterExportAnnotations` + `visibleLayerIds`), `AnnotationToolbar.tsx` (compact **Layers** popover), `TopBar.tsx` (`Save Teaching Session (.sfsession)…` / `Load Teaching Session (.sfsession)…`), `SlideCanvas.tsx` (locked-layer guard callbacks), `PresenterDashboard.tsx`, `SmartBoardWorkspace.tsx`, and `App.tsx` (visible-layer sync, session save/load, annotation-aware autosave & recovery hydration).
  - Added 6 tests in `tests/teachingSession.test.ts` and expanded `tests/ipcSecurity.test.ts` for `sessionJson` and `file:open-session-dialog`.
- **Independent Review & Verification Results:**
  - Verified clean `git diff --check`, unchanged `package.json`/`package-lock.json`, and consistent selection/eraser lock behavior across `SlideCanvas.tsx` and `AnnotationStore`.
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`18 / 18` test files passed · `151 / 151` tests passed** (2.27s).
  - `npm run build`: PASS (`vite build` + `tsc -p tsconfig.electron.json`).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 414`).

### [2026-12-08] Phase 2 — PPTX Round-Trip Fidelity & Filtered Export — Completed, Reviewed & Checkpointed (`4660b13`)
- **Completed Work:**
  - Extended `src/shared/documentModel.ts` with `PptxRelEntry`, `TableCell.fontSize`/`hMerge`/`vMerge`, and `SlideModel.pptxLayoutPath`/`pptxRelEntries`; shared `buildRadiologyCssFilter` in `src/shared/ipc.ts` (reused by `SlideCanvas.tsx` and `exportEngine.ts`).
  - Hardened `src/engine/parser/pptxParser.ts` to capture full relationship entries (`parseRelEntries`), table spans/merges (`gridSpan`, `rowSpan`, `hMerge`, `vMerge`, `fontSize`), fallback `UnsupportedElement` raw XML for unparsed charts, and non-destructive `MediaElement` raw XML for `<a:videoFile>` / `<a:audioFile>`.
  - Upgraded `src/engine/serializer/pptxWriter.ts` with `reserveExactRel`, `addExternalRel`, `resolveSlideJumpTarget`, `<a:hlinkClick>` external URL & internal slide-jump serialization, table cell spans/merges/alignment/fontSize, `collectReferencedRelIds` preserving exact Chart/SmartArt/OLE/media `rId`s before layout/asset allocation, `[Content_Types].xml` diagram & preserved custom overrides, and index-accurate emitted notes part tracking.
  - Upgraded `src/engine/renderer/slideRenderer.ts` (`renderAnnotationsOverlay`) and `src/engine/export/exportEngine.ts` + `src/renderer/App.tsx` to apply active `radiologyFilter` to base slide/PDF pixels while keeping vector annotations sharp, plus synchronous grouped image preloading (`collectSlideAssetsToPreload`) preserving PDF lease microtask timing.
  - Expanded `tests/pptxRoundTrip.test.ts` to 6 comprehensive round-trip and filtered export tests.
- **Independent Review & Verification Results:**
  - Independent diff review verified `emittedPartNames` notes indexing fix, canvas cleanup in `finally` blocks, zero `rId` collisions, clean `git diff --check`, and unchanged `package.json`/`package-lock.json`.
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`17 / 17` test files passed · `145 / 145` tests passed** (2.11s).
  - `npm run build`: PASS (`vite build` + `tsc -p tsconfig.electron.json`).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 362`).

### [2026-12-08] Phase 0 (PDF Lifecycle) & Phase 1 (IPC Security) — Completed, Reviewed & Checkpointed (`0120f84`)
- **Completed Work:**
  - **Phase 0 (Prompt 01 + 01R + 02 Part A):**
    - Implemented ref-counted `PdfLease` lifecycle in `src/engine/parser/pdfParser.ts`, viewport-bounded PDF rendering + offline `standard_fonts` support (`vite.config.ts`), `SlideThumbnailService` generation/eviction guards (`src/engine/renderer/thumbnailCache.ts`), batch export lease preservation (`src/engine/export/exportEngine.ts`), and `AudiencePdfLifecycleController` (`src/engine/parser/audiencePdfController.ts`).
    - Resolved final 3 edge cases: separated `pendingLiveLoad` vs. `pendingFrozenLoad` with automatic promotion on freeze-during-load; added `frozenSnapshotRef` + `frozenSnapshotDoc` reconciliation for React StrictMode initially-frozen mounts (`AudienceView.tsx`); deprecated and deduplicated `registerPdfBundleForDoc` default-owner leases; documented `docId` / `resourceId` invariant.
    - Added 15 lifecycle tests in `tests/pdfLifecycle.test.ts` (including 4 new regression tests `12`–`15`).
  - **Phase 1 (Prompt 02 Part B + Async Polish):**
    - Created `src/main/security/fileCapabilities.ts` (`FileCapabilityManager`, 256-bit `sfcap_*` tokens, window binding, read/write separation, symlink swap detection, traversal/UNC/Arabic validation, strict sample dir confinement, Main-owned recent files).
    - Created `src/main/security/ipcAuthorization.ts` (`IpcAuthorizationGuard`, channel role matrix `studio` vs `audience` vs `any-authorized`, main-frame + URL origin verification, strict CSP builder, IPC payload validators).
    - Hardened `src/main/recoveryManager.ts`, `src/main/preload.ts`, `src/main/index.ts`, `src/shared/ipc.ts`, `src/shared/documentModel.ts`, `src/shared/settings.ts`, `src/renderer/App.tsx`, `src/renderer/components/TopBar.tsx`, and `tests/shortcutsAndFocus.test.ts`.
    - Removed `file:read-path` and `file:write-direct` everywhere; enabled `sandbox: true`, `will-navigate` origin checks, `will-attach-webview` block, and session CSP headers; converted IPC file reads (`openAuthorizedFileForWindow`, `dialog:open-image`, `file:read-authorized`, `openOrQueueFilePath`) to asynchronous `fs.promises.readFile`.
    - Created 25 security tests in `tests/ipcSecurity.test.ts`.
- **Independent Review & Verification Results:**
  - `grep -n "ipcMain\.\|handleAuthorized\|onAuthorized" src/main/index.ts`: verified every handler and listener enforces `ipcGuard.authorizeEvent`.
  - `grep -rn "file:read-path\|file:write-direct\|readFileByPath\|writeFileDirect" src/ tests/`: `NONE_FOUND`; `safeFileWrite.ts` and `package.json`/`package-lock.json` untouched.
  - `npm run typecheck`: PASS (`0` errors).
  - `npm test`: **`17 / 17` test files passed · `141 / 141` tests passed** (2.12s).
  - `npm run build`: PASS (`vite build` + `tsc -p tsconfig.electron.json`).
  - `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` (`darwin`): PASS (`loadedSampleTitle: true`, `hasPresenter: true`, `hasAudienceWindow: true`, `exceptions: []`, `loadWaitMs: 445`).
  - Temporary Electron PDF Worker + CSP check (`WorkerCspTest.pdf`): PASS (`loaded: true`, `nonZero: 3200`, `errors: []`).

---

## Platform Verification Matrix

| Target / Environment | Status | Notes |
| --- | --- | --- |
| macOS (`darwin`) Dev, Smoke & Unpacked Package | Verified (`smoke:electron` + `package:dir` + Vitest + Vite build) | All 25 test suites (`187` tests, `3.71s`), Vite build (`4.34s`, `0` warnings), & Electron CI smoke (`556ms`, `exceptions: []`) pass; `package:dir` verified `Info.plist` document types (`pptx`–`pdf`, `dcm`, `dicom`) at `v2.1.0`. |
| Windows Drive / UNC / Lock Retries | Automated Simulation Only | Covered by `tests/ipcSecurity.test.ts` & `tests/windowsMainUtils.test.ts` mock `fsOps` on macOS host. |
| Physical Windows 10/11 + Smart Board | Not Yet Verified on Hardware | Requires real Windows machine + Samsung/IR interactive board; deferred to Hardware Verification Checklist. |
| Code Signing / SmartScreen / Gatekeeper | Status Documented (Unsigned Locally) | `release.yml` signs/notarizes when `WIN_CSC_LINK`/`MAC_CSC_LINK`/`APPLE_*` secrets exist; local & secretless CI runs produce unsigned artifacts (Windows SmartScreen / macOS Gatekeeper prompt expected without certs). |

---

## Exact Next Action
1. Review and merge open PR #2 (`fix/smartboard-freeze-and-performance` -> `feat/windows-migration`) first, followed by stacked PR #3 (`feat/multipane-independence-and-medical-cine` -> `fix/smartboard-freeze-and-performance`), and run on-site venue verification using `Run-SlideFlow-SmartBoard-Diagnostics.bat` and [qa-reports/SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md](qa-reports/SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md) on physical Windows + Smart Board hardware.
