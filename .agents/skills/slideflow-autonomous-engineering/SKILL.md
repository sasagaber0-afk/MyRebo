---
name: slideflow-autonomous-engineering
description: >-
  Permanent project engineering guide and autonomous execution standard for SlideFlow Studio.
  Use whenever implementing features, fixing bugs, auditing code, refactoring modules,
  hardening Electron IPC/security, working on PDF/PPTX/DICOM/video pipelines, debugging
  multi-display Smart Board/Operator/Audience sync, or updating the Master Roadmap and Execution Log.
---

# SlideFlow Studio — Autonomous Engineering Skill

This skill governs **HOW** engineering work is executed in SlideFlow Studio.
It pairs with:
- **[SLIDEFLOW_MASTER_ROADMAP.md](../../../SLIDEFLOW_MASTER_ROADMAP.md)** — **WHAT** to build, verified inventory, dependencies, and acceptance gates.
- **[EXECUTION_LOG.md](../../../EXECUTION_LOG.md)** — **WHAT HAPPENED**, actual commits, test counts, measurements, blockers, and next actions.

Wait on user input ONLY for external blockers (missing signing credentials, unavailable physical Windows/Smart Board hardware, irreversible destructive ops, or paid/privileged external steps). Execute normal phases autonomously.

---

## 1. Execution Cycle (Every Phase)

Follow strictly:
**READ → PLAN → IMPLEMENT → TEST → INDEPENDENT REVIEW → FIX → RE-TEST → DOCUMENT → COMMIT → NEXT PHASE**

1. Read this skill, `SLIDEFLOW_MASTER_ROADMAP.md`, `EXECUTION_LOG.md`, and verify `git status` + target files.
2. Define concrete acceptance criteria for the phase before editing.
3. Implement incrementally without breaking existing workflows.
4. Add focused unit/integration/security/lifecycle tests; never weaken tests to make them pass.
5. Run required validation (`npm run typecheck`, `npm test`, `npm run build`, and `SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron` at phase completion).
6. Stop coding and perform a separate read-only review pass of `git diff` checking ownership, races, leaks, security, and regression impact.
7. Fix any review findings and re-run verification.
8. Update `SLIDEFLOW_MASTER_ROADMAP.md` and `EXECUTION_LOG.md`.
9. Commit locally with a clean descriptive message (`git reset --hard`, force-push, and unapproved remote pushes are forbidden).

---

## 2. Architecture Boundaries

Keep layers decoupled so UI does not absorb business logic:
- `src/main/` — Electron lifecycle, `BrowserWindow` creation, OS dialogs, `DisplayManager`, `StorageAndRecoveryManager`, `UpdateManager`, `FileCapabilityManager`, `IpcAuthorizationGuard`, `safeFileWrite`, platform adapters.
- `src/shared/` — Cross-process types & pure validation helpers (`documentModel`, `ipc`, `settings`, `shortcuts`, `controlsModes`, `platform`, `updater`). Zero Node or DOM imports.
- `src/engine/` — Platform-neutral document parsers/serializers, PDF/DICOM/media pipelines, `SlideRenderer`, `zoomEngine`, `annotationEngine`, `gestureEngine`, `thumbnailCache`. Keep DICOM viewports cleanly separated from general slide rendering; extract focused hooks/controllers/services instead of growing `src/renderer/App.tsx`.
- `src/renderer/` — React 19 UI components (`App`, `SlideCanvas`, `AudienceView`, `PresenterDashboard`, `SmartBoardWorkspace`, `QuickSmartBoardDock`, `TopBar`, `RightInspector`, etc.).
- `tests/` — Vitest regression, round-trip, lifecycle, security, and performance tests.

---

## 3. Existing Functionality Preservation

Never drop, simplify, or silently disable working capabilities:
1. Map call sites and data flow before altering shared contracts.
2. Preserve `.pptx`, `.ppsx`, `.pptm`, `.ppt`, `.pdf`, Reading/Presenter/Smart Board/Edit modes, Audience View, Camera Bookmarks, Split Compare, Whiteboard, Annotations, Export (PDF/Handout/PNG/JPEG), Controls & Modes presets, and Auto-Updater.
3. Preserve original `.xml`, relationships, transitions, and animations via `protectedUnsupported` + `pptxRawXml` when exact editing support is unavailable.

---

## 4. Electron Security & Data Safety Rules

- Keep `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, `allowRunningInsecureContent: false` on ALL `BrowserWindow`s.
- Keep `src/main/preload.ts` free of Node core runtime imports (`fs`, `path`, `child_process`) and free of raw `ipcRenderer`.
- Never reintroduce arbitrary path IPCs (`file:read-path`, `file:write-direct`); authorize file reads/writes exclusively via opaque capability tokens in `FileCapabilityManager` (Main-bound to window `webContents.id`, verified with `realpathSync` / symlink checks).
- Enforce `IpcAuthorizationGuard` on every `ipcMain.handle` and `ipcMain.on` (verify non-destroyed sender, main frame, trusted URL origin, role policy `studio` vs `audience`, and payload schemas).
- Keep `FileCapabilityManager` strictly separate from `pdfParser.ts` / DICOM runtime resource leases.
- Keep `src/main/platform/safeFileWrite.ts` (`safeWriteFileAtomic`) intact for all file writes; never leave temp files or overwrite originals silently on lock/failure.
- Never log patient identifiers or store unnecessary PII in logs or recovery snapshots; distinguish hiding UI overlays vs metadata stripping vs burned-in pixel masking.

---

## 5. PDF, DICOM, Media & Canvas Resource Lifecycle

- Acquire explicit `PdfLease` handles (`registerPdfBundleWithLease`, `acquirePdfLease`) for every active consumer (`owner:default`, `live-audience-doc`, `audience-live`, `audience-frozen`, `export`, `export-batch`, `thumbnail`) and release deterministically in cleanups/`finally`.
- Preserve React `<StrictMode>` compatibility: component unmount releases component leases (`releaseOwnedResources`); global `force: true` cleanup triggers only on real renderer shutdown (`beforeunload`).
- Keep `ImagePyramidCache`, `SlideThumbnailService`, and future DICOM texture/slice caches strictly bounded; zero offscreen canvas dimensions (`width = 0; height = 0`) in `finally`; revoke `URL.createObjectURL(...)` after decode.
- Move heavy parsing, 16-bit/HU windowing, and volume slicing off the UI thread (Workers / WebGL) without stalling 60fps ink or pan/zoom.

---

## 6. Multi-Display Sync, Control Authority & Touch/Stylus

- Separate persistent teaching annotations (`AnnotationStore` + named layers) from lightweight transient presentation overlays (laser trail, temporary spotlight).
- Route shared Studio / Operator / Smart Board actions through explicit Main-process authority (`Shared Control`, `Operator Priority`, `Board Priority`) with clear source identity and per-owner undo scoping rather than conflicting full-slide overwrites.
- Keep passive projector `AudienceView` clean; restrict interactive tools to displays marked in `interactiveDisplayIds`.
- Avoid copying large binary/video buffers repeatedly over IPC; synchronize playback timestamps rather than assuming independent decoders stay aligned.
- Report touch/stylus/IR board capabilities honestly (never claim active Windows Ink pen hardware features are universal across passive IR boards).

---

## 7. Cross-Platform, Dependencies & Resource Efficiency

- Maintain first-class Windows 10/11 x64 support (drive letters, UNC paths, Unicode/Arabic paths, mixed-DPI scaling, Windows lock retries, NSIS/updater) AND preserve macOS support (`x64`/supported architectures, native shortcuts, retina scaling, DMG/ZIP packaging).
- Before adding a package: document need, maintenance health, license, security, bundle size, Electron/Worker/WebGL fit, and update `package-lock.json` cleanly via local install only.
- Resource Efficiency: follow configured Planner/Executor orchestration; avoid speculative parallel subagents; run focused checks during edits and full validation (`typecheck`, `test`, `build`, `smoke:electron`) at phase gates; never falsify test results or confuse simulated tests with physical hardware verification.
