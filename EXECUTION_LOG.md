# SlideFlow Studio — Engineering Execution Log

- **Current Branch:** `feat/windows-migration`
- **Starting Baseline Commit:** `1db4662` (`feat(controls): add Pro Mouse, Smart Board suite, Split View upgrades and release v2.1.0`)
- **Engineering Governance Commit:** `ac0de07` (`docs(engineering): add autonomous skill, master roadmap, and execution log`)
- **Current Phase:** Phase 0 (commit `0120f84`), Phase 1 (commit `0120f84`), and Phase 2 (PPTX Round-Trip & Filtered Export Fidelity) Complete → Executing Phase 3 (Unified Annotations & Persistent Teaching Sessions)
- **Active Blockers:** None for development; physical Windows Smart Board hardware & code-signing credentials are unavailable on this macOS host (tracked explicitly for Phase 11/12 checklists).

---

## Dependency Decisions

| Package | Version | Decision | Reasoning |
| --- | --- | --- | --- |
| Existing stack | See `package.json` | Kept unchanged (`0` added deps in Phases 0–1) | Existing `pdfjs-dist`, `pdf-lib`, `jszip`, `@xmldom/xmldom`, Node `crypto`/`fs`/`path` cover Phases 0–2 completely. Future DICOM library ADR will be recorded before Phase 7. |

---

## Milestone History

### [2026-12-08] Phase 2 — PPTX Round-Trip Fidelity & Filtered Export — Completed, Reviewed & Checkpointed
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
| macOS (`darwin`) Dev & Smoke | Verified (`smoke:electron` + Vitest + Vite build) | All 17 test suites & Electron CI smoke pass with `sandbox: true` and CSP. |
| Windows Drive / UNC / Lock Retries | Automated Simulation Only | Covered by `tests/ipcSecurity.test.ts` & `tests/windowsMainUtils.test.ts` mock `fsOps` on macOS host. |
| Physical Windows 10/11 + Smart Board | Not Yet Verified on Hardware | Requires real Windows machine + Samsung/IR interactive board; deferred to Hardware Verification Checklist. |
| Code Signing / Installer Execution | Not Yet Run Locally | `.github/workflows/build-installers.yml` & `release.yml` exist; local host lacks Windows NSIS runtime & signing keys. |

---

## Exact Next Action
1. Execute Phase 3 (Unified Annotations, Persistent Layers & Versioned `.sfsession` Teaching Sessions) and validate layer locks, migration, remapping, recovery, and export parity tests.
