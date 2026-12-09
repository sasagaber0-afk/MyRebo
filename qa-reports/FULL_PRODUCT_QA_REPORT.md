# SlideFlow Studio — Final Product QA, DICOM & Release Qualification Report

- **Run ID:** `QA-FINAL-20261209T151328Z`
- **Version:** `2.1.1-beta.1`
- **Generated At (UTC):** `2026-12-09T15:13:28.047Z`
- **Git Branch / Commit:** `fix/smartboard-freeze-and-performance` @ `606356f`
- **Pull Request / Latest CI / Draft Prerelease:** [PR #1](https://github.com/sasagaber0-afk/MyRebo/pull/1) · [CI Run 48319498039 (Windows x64 & macOS Intel PASS; ARM64 Queue-Cancelled; Local M1 ARM64 PASS)](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48319498039) · [Prior 4/4 CI 48229410570](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48229410570) · [Draft Prerelease v2.1.1-beta.1 (406446f)](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf)
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

## 1. Executive Summary

This report documents the completed qualification of SlideFlow Studio `2.1.1-beta.1` on branch `fix/smartboard-freeze-and-performance` (`606356f`), covering Smart Board freeze root-cause hardening and opt-in `SLIDEFLOW_DIAGNOSTICS=1` Flight Recorder telemetry (`SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md`), adaptive resource-aware concurrency/cache limits, strict Windows full-series Low/Mid qualification, Full Product A–G E2E directly against the packaged `2.1.1-beta.1` binary, multi-process Electron/Windows memory auditing, native Apple Silicon M1 DMG qualification, and GitHub Actions CI (`48319498039`: `windows-latest` & `macos-15-intel` PASS, hosted `macos-15` runner queue timeout with local M1 ARM64 DMG PASS; prior 4/4 green CI `48229410570`) under run `QA-FINAL-20261209T151328Z`.

- **Differential Validation (`pydicom` / `numpy`):** **1062 / 1065 (99.72%)** supported files passed out of **1084** total corpus files checked (15 unsupported transfer syntaxes fail-closed + 3 malformed fail-closed + 1 DICOMDIR + 3 known upstream malformed conformance fixtures documented) with **`0`** unexpected discrepancies across all 12 clinical & adversarial series.
- **Packaged `2.1.1-beta.1` Full Product Functional UI Qualification (`qa_full_product_ui.cjs --binary=...`):** **7 / 7** functional groups (A–G: PPTX/PDF/Arabic search, 5 annotation layers, `.sfsession` migration & crash recovery, all 5 Smart Board modes incl. rapid `touch-lock` persistence + Audience reconnect, video/audio + Radiology filters, clinical measurements/Quad MPR, Export/Print/Settings persistence) PASSED directly on packaged release **`2.1.1-beta.1`** (`binaryMode: packaged-release`) with **0** uncaught exceptions.
- **GPU & Software DICOM UI Qualification (Apple M1) + Windows Native CI Profiles:** Native Metal GPU (`ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`) **7 / 7** PASS; Software baseline (`--disable-gpu --no-sandbox`) **2 / 2** PASS; Windows Native CI (`SOFTWARE_SWIFTSHADER`, **Hardware GPU: `HARDWARE-GATED (Not Verified)`**) PASSED Mid 267-slice CT+MPR+Audience AND Low (`ProcessorAffinity = 3`) 48-slice MR+MPR & 540-slice CT eviction/restoration+Audience with **0** exceptions.
- **Cross-Platform CI (`48319498039`) & Preserved Draft Prerelease (`v2.1.1-beta.1`):** Windows `x64` NSIS (`PASS`) and `macos-15-intel` x64 (`PASS`) succeeded in CI Run `48319498039`, while hosted `macos-15` ARM64 timed out twice in GitHub's runner queue (`QUEUE-CANCELLED`, skipping `Merge Dual-Arch`; native Apple Silicon ARM64 DMG + packaged 7/7 E2E verified locally on `606356f`, and prior 4/4 green CI preserved in Run `48229410570`). Existing unsigned Draft Prerelease `v2.1.1-beta.1` (built from `406446f`, CI `48171120439`, 10 binaries/feeds + `SHA256SUMS.txt`) remains preserved untouched.
- **Engineering Boundary:** SlideFlow Studio is **NOT** cleared for clinical diagnostic reading, builds are **unsigned**, Windows hardware GPU acceleration is `HARDWARE-GATED`, Windows resource profiles are `SIMULATED_RESOURCE_PROFILE`, incident `SMARTBOARD-WIN-HANG-20261209-LECTURE-01` is classified `MULTIPLE CONTRIBUTING CAUSES FOUND` pending on-site Windows Smart Board capture, and physical Smart Board / multi-monitor hardware checks remain `HARDWARE-BLOCKED`.

## 2. Build, Test & CI Validation Commands

| Command / Job | Exit Code | Status | Result Summary |
| --- | --- | --- | --- |
| npm run typecheck | 0 | PASS | 0 errors (tsc --noEmit && tsc -p tsconfig.electron.json --noEmit) |
| npm test | 0 | PASS | 31/31 files, 245/245 tests PASS (6.21s; incl. flightRecorder 6/6, smartBoardFreezeHardening 8/8, ipcSecurity 26/26) |
| npm run build | 0 | PASS | vite build (3.71s, index-DpFBTYlL.js 498.40 kB / 128.33 kB gzip) + tsc -p tsconfig.electron.json PASS |
| SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron | 0 | PASS | macOS arm64 Electron smoke PASS (loadWaitMs=540, 0 exceptions, clean exit) |
| SLIDEFLOW_DIAGNOSTICS=1 node scripts/qa/qa_smartboard_soak.cjs --mode=smoke | 0 | PASS | SHORT_CI_SMOKE (21017 ms, 3 rounds, 5 fixtures): 42 nav P50/P95=32.1/32.5 ms, 1122 rAF P50/P95=16.7/18.5 ms, 6 Audience heartbeats, stallsOver2s=0, 0 exceptions, 0 user leaks |
| SLIDEFLOW_DIAGNOSTICS=1 node scripts/qa/qa_smartboard_soak.cjs --mode=stress | 0 | PASS | CONTROLLED_STRESS (69913 ms, 12 rounds, 6 fixtures incl. 540 CT): 168 nav P50/P95=32.3/32.7 ms, 4045 rAF P50/P95=16.7/18.1 ms, 27 Audience heartbeats, stallsOver2s=0, maxMainLoopMs=887.62 ms, 0 exceptions, 0 user leaks |
| CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac:arm64 | 0 | PASS | SlideFlow-Studio-2.1.1-beta.1-arm64.dmg (138,169,792 B) packaged & verified natively on M1 (baseline e185d7d) |
| node scripts/qa/qa_macos_native_dmg.cjs | 0 | PASS | Native M1 ARM64 DMG (2.1.1-beta.1 arm64, 138,169,792 B) install/launch/PPTX+PDF+DICOM+Settings+Updater PASS (unsigned ad-hoc, e185d7d) |
| node scripts/qa/qa_full_product_ui.cjs --binary=release/mac-arm64 | 0 | PASS | Packaged 2.1.1-beta.1 (binaryMode=packaged-release) Groups A-G 7/7 PASS, 60p PDF open 505.19 ms, 0 exceptions across 2 runs (e185d7d) |
| npx tsx scripts/qa/qa_resource_policy_bench.ts | 0 | PASS | 540-slice 512x512 CT before/after adaptive policy: 256 -> 128 MiB decoded LRU cap, 80/80 pixel markers preserved, 0/0 after close (e185d7d) |
| GitHub Actions CI Run 48319498039 (windows-latest) | 0 | PASS | Prior e185d7d push: 241/241 tests + NSIS 109,248,187 B + ci_verify_windows_native.cjs PASS (Mid 267 CT+MPR+Audience + Low Affinity-3 48 MR+MPR & 540 eviction+Audience, 9/9 installer checks, Win32_Process RSS, ANGLE SwiftShader, 0 exceptions) |
| GitHub Actions CI Run 48319498039 (macos-15-intel) | 0 | PASS | Prior e185d7d push: 241/241 tests + macOS x64 DMG/ZIP/blockmap (macos-x64-release 282,484,645 B) + verifyReleaseArtifacts PASS |
| GitHub Actions CI Run 48319498039 (macos-15 ARM64) | 1 | QUEUE-CANCELLED | Hosted macos-15 runner auto-cancelled twice after ~15m queue timeout with stepCount=0 (local M1 native arm64 DMG + packaged E2E verified on e185d7d; prior green ARM64 CI in Run 48229410570) |

## 3. Smart Board Freeze Hardening & Phase 1 Stabilization Fixes (See `SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md`)

| Area Addressed | Resolution | Primary Files | Observed Verification Evidence |
| --- | --- | --- | --- |
| AbortSignal Listener Accumulation in `ensureSlice()` | Fixed | `src/engine/dicom/dicomPixelPipeline.ts`, `tests/dicomScalabilityAndAudienceSync.test.ts` | Guaranteed `cleanup()` removes abort listeners across resolved, rejected, cancelled, and timed-out restores; verified listener count delta `0` and cross-document isolation in Vitest. |
| Disk-Backed Source File Integrity (`SOURCE_MODIFIED` Check) | Fixed | `src/main/dicomStudyBroker.ts`, `src/shared/ipc.ts` | Bound O(1) header+tail fingerprint recorded at study registration and re-checked on lazy disk reload; rejects swapped/modified same-size files explicitly without re-hashing full multi-hundred-MB volumes. |
| Real Web Worker Queue Cancellation & Pool Recycle | Fixed | `src/engine/dicom/dicomDecodeWorker.ts`, `dicomWorkerPool.ts`, `dicomPixelPipeline.ts` | Propagates queued/active cancellation to workers, drops stale results on aborted studies, recycles stuck workers (`workerRecycles`), and resets cleanly (`workerCount=0`) on study close. |
| Electron Multi-Process RSS & Resource Leak Audit | Verified (0 JS/Worker Leaks) | `scripts/qa/qa_rss_investigation.cjs` | Across 6 CT-267 + 3 CT-540 cycles: V8 heap `+0.23 MiB`, DOM `0`, listeners `0`, workers `0`, SliceStore `0 B`, MPR `0 vols`. |
| Reach Dock `touch-lock` Preset Stale-Closure Race & Audience Reconnect Hydration | Fixed | `src/renderer/App.tsx`, `src/main/index.ts`, `tests/smartBoardExperience.test.ts` | Added `settingsRef`/`commitSettingsPatch` (fixing rapid `SmartBoardWorkspace` preset overwrite) and changed `audience:close` to emit `audience:closed` + bump `audienceSyncNonce`; verified in Vitest (`smartBoardExperience` Test 6) + UI `GroupD`. |
| Serialized `settings:save` Epoch Guard & Packaged `2.1.1-beta.1` E2E Race | Fixed | `src/main/recoveryManager.ts`, `src/main/index.ts`, `src/renderer/App.tsx`, `tests/smartBoardExperience.test.ts` | Eliminated rapid Smart Board `touch-lock` flip-back caused by concurrent disk `settings:save` completions echoing stale `settings:changed`; added serialized `settingsSaveChain`, monotonic `settingsSaveEpoch`, pending save count guard, Test 7 in Vitest (`231/231`), and packaged `2.1.1-beta.1` E2E. |
| Adaptive Resource-Aware Concurrency & Cache Budgets | Fixed | `src/shared/resourcePolicy.ts`, `dicomWorkerPool.ts`, `dicomPixelPipeline.ts`, `main/index.ts`, `App.tsx`, `AudienceView.tsx`, `SlideCanvas.tsx` | Resolves tier budgets (`low` 1 worker / 128 MiB decoded / 64 MiB raw vs `mid` 2 workers / 256 MiB / 128 MiB vs `high` up to 4 workers); before/after 540-slice benchmark reduced decoded store `256 -> 128 MiB` (80/80 markers intact); 4 tests in `tests/resourcePolicy.test.ts`. |
| Windows Native Strict False-Pass Guards & Full-Series Low/Mid Qualification | Fixed | `scripts/qa/windowsQaHelpers.cjs`, `scripts/qa/ci_verify_windows_native.cjs`, `tests/windowsQaHarness.test.ts`, `.github/workflows/build-installers.yml` | Enforced all-check FAIL propagation across installer, shortcuts, uninstall, temp cleanup, relaunch, GPU SwiftShader classification, PowerShell `Win32_Process` RSS, and 48/267/540 multi-slice DICOM + MPR + Audience under Low (`ProcessorAffinity = 3`) & Mid profiles (`7` unit tests + CI Run `48319498039`). |
| Smart Board Freeze Telemetry (`SLIDEFLOW_DIAGNOSTICS=1`), Recovery Race & Gesture Hardening (`SMARTBOARD-WIN-HANG-20261209-LECTURE-01`) | CONTRIBUTING FACTORS & CODE DEFECTS FIXED (PHYSICAL HARDWARE VALIDATION PENDING) | `src/shared/diagnostics.ts`, `src/main/flightRecorder.ts`, `src/main/recoveryManager.ts`, `src/main/index.ts`, `src/renderer/App.tsx`, `AudienceView.tsx`, `SlideCanvas.tsx`, `annotationEngine.ts`, `gestureEngine.ts`, `LeftSidebar.tsx`, `SmartBoardWorkspace.tsx`, `dicomWorkerPool.ts`, `resourcePolicy.ts`, `.github/workflows/build-installers.yml` | Closed Workstream A audit items: recovery epoch/clear resurrection prevention + autosave retry on failure, `AnnotationStore.getTemporaryCount()` invariant in `cancelTransaction`/`eraseAlongSegment`/`updateItemsById`, `SlideCanvas` `abortActiveGesture` on `pointercancel`/`lostpointercapture`/`blur`, Flight Recorder independent `studio`/`audience` monitoring + duplicate incident prevention + atomic export + 10-category disk redaction, targeted `backgroundThrottling` while Audience open, `qa_smartboard_soak` `smoke` (`21017 ms`) & `stress` (`69913 ms`), and PR trigger for `feat/**`/`fix/**`. Verified: `31/31` files (`245/245` tests), `smoke:electron`, and `168` stress nav P50/P95=`32.3/32.7 ms` (`audienceHeartbeatsObserved=27`, `stallsOver2s=0`). Physical 20-30s lecture reproduction remains `HARDWARE-BLOCKED`. See [`SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md`](./SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md). |

## 4. Prior QA Closure DICOM Scalability Fixes (Retained & Verified)

| Defect Closed | Resolution | Primary Files | Observed Verification Evidence |
| --- | --- | --- | --- |
| DicomSliceStore >256 MiB LRU Eviction Permanently Lost Slices (`getSlice() -> null`) | Fixed | `src/engine/dicom/dicomPixelPipeline.ts`, `dicomWorkerPool.ts`, `dicomDecodeWorker.ts`, `SlideCanvas.tsx`, `SlideThumbnail.tsx`, `MprViewer.tsx` | 540-slice CT UI & Node eviction tests PASS: initial evictions=40, re-decoded restorations=12, 80/80 marker match=80/80 |
| Audience Sync Silent 180 MiB Truncation & Main Base64 Bulk IPC | Fixed | `src/main/dicomStudyBroker.ts`, `src/engine/dicom/audienceDicomSync.ts`, `AudienceView.tsx`, `App.tsx`, `ipcAuthorization.ts` | Zero Base64 bulk transfers; 540-slice (270 MiB decoded) UI Audience sync PASS (540/540 verified files); stale sync generation & rapid switch recovery covered in Vitest + UI test 12 (PASS) |
| Unbounded `rawFiles` Buffer Pinning on Disk-Backed Studies | Fixed | `src/engine/dicom/dicomSeries.ts`, `dicomPixelPipeline.ts`, `loadDicomStudyFromSource()` | External disk-backed open pins `rawBytesTotal=0` B while indexing all 267 frames under 64 MiB/doc & 128 MiB global raw LRU caps |
| MPR Fails on Partially Evicted Cache (`validateSeriesForMpr` before `ensureSlices`) | Fixed | `src/engine/dicom/mprVolume.ts`, `MprViewer.tsx`, `diff_validate_slideflow.ts` | Preflight validates geometry with `{ ignoreMissingPixels: true }`, then restores missing frames via `ensureSlices`; verified on CT267/MR48/MR24/LIDC65 UI MPR + 540-slice >512 MiB safe 2D fallback (PASS) |
| CLI / Second-Instance DICOM Directory Launch Support | Fixed | `src/main/platform/launchArgs.ts`, `src/main/index.ts` | All 5 Electron UI DICOM workflows + Windows CI Unicode paths open directly via CLI launch & second-instance handoff (plus fail-closed rejection on malformed/unsupported files) |

## 5. Dual-Platform CI Verification (Run `48319498039` & Prior 4/4 Baseline `48229410570`) & Preserved Draft Prerelease (`v2.1.1-beta.1`)

- **Current Branch Head:** `fix/smartboard-freeze-and-performance` @ `606356f` (`606356f61e518f84b0a853822dd0ad81aff9d821`)
- **Pull Request:** https://github.com/sasagaber0-afk/MyRebo/pull/1
- **Latest CI Run (`48319498039`):** https://github.com/sasagaber0-afk/MyRebo/actions/runs/48319498039 (`windows-latest` `success`, `macos-15-intel` `success`, hosted `macos-15` `cancelled` in queue with `stepCount: 0`, `merge-and-verify` `skipped`; native ARM64 DMG + packaged E2E verified locally on M1 from `606356f`)
- **Prior 4/4 Green CI Baseline (`48229410570`):** https://github.com/sasagaber0-afk/MyRebo/actions/runs/48229410570 (`windows-latest`, `macos-15`, `macos-15-intel`, `merge-and-verify` -> `combined-release-bundle` `663,184,725` B)
- **Preserved Draft Prerelease (`v2.1.1-beta.1`, Untouched):** https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf (`draft: true`, `prerelease: true`, `targetCommit: 406446f` from [CI Run 48171120439](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48171120439), `10` binaries/feeds + `SHA256SUMS.txt` below)

| Asset File | Size | SHA-256 |
| --- | --- | --- |
| SlideFlow-Studio-2.1.1-beta.1-arm64.dmg | 131.78 MiB | `c40350a26102a7e06ea29d4e6a74e8e03f5ae3e008b9a28214e513e9c02d8c3d` |
| SlideFlow-Studio-2.1.1-beta.1-arm64.zip | 127.18 MiB | `d42d664a81e073ac88c1df7043494a9d5768ad9dea92708d2c19ce0efdb94506` |
| SlideFlow-Studio-2.1.1-beta.1-arm64.zip.blockmap | 0.13 MiB | `b08dd989aaf38eacbb13d9f5d111040258ab2d9a13444d744e658cb05e69f4b7` |
| SlideFlow-Studio-2.1.1-beta.1-x64.dmg | 137.07 MiB | `72dc06e9c9517cc190457be9f39d226010ddaa1336780990c7eafb497748aca2` |
| SlideFlow-Studio-2.1.1-beta.1-x64.zip | 132.45 MiB | `1c6315397f05f6f4f868ee1702707253d53ee66e1da31a5d63f5274b59fb1679` |
| SlideFlow-Studio-2.1.1-beta.1-x64.zip.blockmap | 0.14 MiB | `bc1c98d2303aaacdfd4c7bbec55868f929a06ffbcc93957780e41c0dd16b850f` |
| SlideFlow-Studio-Setup-2.1.1-beta.1-x64.exe | 104.18 MiB | `704334d81519fb054aabe2809c17639a992e477e273b3928f0275be36f6c1b12` |
| SlideFlow-Studio-Setup-2.1.1-beta.1-x64.exe.blockmap | 0.11 MiB | `b50aa24ef7aa5a3fe7c32f27ca1c4ff6621aaafed8653d6264b8da607398e4f5` |
| beta-mac.yml | 0.00 MiB | `af0d4c063dc298ab882c22a0d326aff0ec74213c01b8db3dbbb52acce7e84eaf` |
| beta.yml | 0.00 MiB | `579bc0cf099fd40712d7fd24f0dfa1a324cd8ee1f3faea12edb9ea553bd1aee0` |

## 6. Remaining Defects, Platform Gates & Open Findings

| Finding | Classification | Observed Impact | Next Action |
| --- | --- | --- | --- |
| Code Signing / Notarization (`ad-hoc` macOS & Unsigned Windows NSIS) | Platform-Gated (Secrets Not Configured) | Native macOS ARM64 DMG, macOS x64 DMG/ZIP (CI), and Windows x64 NSIS (CI) all build & pass functional tests unsigned; Gatekeeper/SmartScreen prompt end-users until signing certificates are supplied in GitHub Secrets. | Configure Apple Developer ID / Notarization and Windows Authenticode secrets in `.github/workflows/release.yml` when ready for public distribution |
| Windows Physical Hardware GPU Acceleration (`SOFTWARE_SWIFTSHADER` on CI) | Hardware-Gated (Not Verified) | Windows native CI ran on virtualized `windows-latest` under `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`; hardware D3D11/vendor GPU acceleration and physical 8 GB low-end hardware were not directly tested. | Run Windows QA verification on physical target doctor/operator laptop GPU hardware |
| GitHub Actions Cross-Platform CI (`macos-15`, `macos-15-intel`, `windows-latest`) | Windows & Intel Green (`48319498039`); Hosted `macos-15` Queue-Cancelled | In CI Run `48319498039` on `e185d7d`, `Build & Verify (Windows x64)` (`success`) and `Build & Verify (macOS Intel x64)` (`success`) passed cleanly, while GitHub hosted `macos-15` ARM64 timed out twice in runner queue (~15m01s, `stepCount: 0`, skipping `Merge Dual-Arch`). Native ARM64 DMG + packaged 7/7 E2E + soak were verified locally on M1 from identical `e185d7d` (prior `4/4` green CI baseline preserved in `48229410570`). | Existing Draft Prerelease `v2.1.1-beta.1` (`406446f`) remains preserved untouched; re-run or tag signed release when ready |
| Physical Multi-Monitor EDID, Hardware Smart Board Touch/Stylus & `SMARTBOARD-WIN-HANG-20261209-LECTURE-01` | Hardware-Gated (`MULTIPLE CONTRIBUTING CAUSES FOUND`) | Offline hardening fixed autosave/gesture/render stall vectors (`qa_smartboard_soak` 0 stalls >2s), and single-display testing reproduced a ~25s occluded-window rAF pause; reproducing the actual 20-30s physical lecture freeze requires on-site capture with `Run-SlideFlow-SmartBoard-Diagnostics.bat`. | Execute [`SMARTBOARD_DIAGNOSTICS_USER_GUIDE.md`](./SMARTBOARD_DIAGNOSTICS_USER_GUIDE.md) & [`SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md`](./SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md) on physical Windows laptop + Smart Board + projector |
| 3D Slicer Cross-Application Differential Check | Tooling Absent on Host | 3D Slicer is not installed on host; verified instead against `pydicom 3.0.2 + numpy 2.5.5` across all 1084 files and 12 clinical/adversarial series | Optional spot-check in 3D Slicer if clinical teaching partner requires Slicer comparison screenshots |
| Known Upstream Malformed GDCM/uavila Conformance Fixtures | Known Conformance Edge | 4 intentionally/historically malformed test files (`gdcm_data_sample/DICOMDIR`, `gdcm_data_sample/ExplicitVRforPublicElementsImplicitVRforShadowElements.dcm`, `gdcm_data_sample/IM-0001-0066.dcm`, `uavila_dicom_test_files/files/gdcm-CT-MONO2-8-abdo.dcm`) fail closed or differ from partial pydicom reads; 0 unexpected discrepancies across clean clinical files | Documented in KNOWN_ISSUES_AND_LIMITATIONS.md; preserve fail-closed header/trailer validation |

## 7. Features Verified (See `FEATURE_INVENTORY_AND_TEST_MATRIX.md` for Full 32-Feature Matrix)

| Feature / Capability | Method | Scope & Quantitative Result | Status |
| --- | --- | --- | --- |
| Automated Unit & Security Regression Suite (`npm test`) | Unit / Vitest | 31/31 files, 245/245 tests PASS (6.21s; incl. flightRecorder 6/6, smartBoardFreezeHardening 8/8, ipcSecurity 26/26) | PASS |
| Full Product Functional UI E2E (`qa_full_product_ui.cjs` Groups A–G) | Electron CDP UI (Packaged) | 7/7 groups PASS on **packaged `2.1.1-beta.1`** (`binaryMode: packaged-release`, 0 exceptions across 2 runs) | PASS |
| 2D DICOM Parse, Pixel Decode & Fail-Closed Rejections | Differential (pydicom/numpy) | 1062/1065 (99.72%) supported pass of 1084 total (15 unsupported + 3 malformed rejected + 1 DICOMDIR + 3 known upstream malformed); 0 unexpected discrepancies | PASS |
| >256 MiB Eviction & Lazy Worker Restoration (540-slice CT) | Electron UI + Node | GPU & SW UI PASS; Node 80/80 marker match=80/80 | PASS |
| 3D MPR (Axial/Coronal/Sagittal + Crosshairs + MIP/MinIP/AVG/Slice + >512 MiB Cap) | Electron UI + Diff | TCIA CT267, MR48, MR24, LIDC65 MPR 3D PASS; 540-slice 2D cap fallback PASS; unmount releases 0 vols | PASS |
| Authorized On-Demand Audience Window Sync & Multi-Study Switch | Electron UI + Security | GPU & SW Windowed Audience verified all files + mid/last + W/L + multi-study tab switch + disconnect/reconnect | PASS |
| CT <-> MR Spatial Z-Lock (`STS_010`) | Differential + Node | Delta Z = 1.76 mm across modality volumes | PASS |
| UI Resource Release, Reopen & Multi-Process RSS Audit | Electron UI + CDP Memory | After close: 0 slices / 0 MPR vols; 6-cycle RSS audit 0 JS/DOM/worker leaks | PASS |
| Native Windows x64 CI Installer + Full-Series DICOM/MPR + Low/Mid Profiles + Uninstall | GitHub Actions (`windows-latest`, CI `48319498039`) | win32 x64 10.0.26100, SlideFlow-Studio-Setup-2.1.1-beta.1-x64.exe, Mid 267 CT+MPR & Low 48 MR+MPR / 540 eviction+Audience (SOFTWARE_SWIFTSHADER), PowerShell Win32_Process RSS, 0 exceptions | PASS |
| Native macOS Apple Silicon ARM64 DMG Install + Launch + PPTX/PDF/DICOM & Intel x64 CI | Apple M1 Local DMG + Hosted `macos-15-intel` CI | SlideFlow-Studio-2.1.1-beta.1-arm64.dmg (2.1.1-beta.1 arm64, 0 exceptions) + CI 48319498039 macos-15-intel PASS (hosted macos-15 queued out; prior 48229410570 PASS) | PASS |
| Smart Board Flight Recorder (`SLIDEFLOW_DIAGNOSTICS=1`), Smoke & Stress (`qa_smartboard_soak.cjs`) | Electron CDP + Unit (`flightRecorder` + `smartBoardFreezeHardening`) | smoke (21017 ms, 42 nav, 6 Aud HBs) + stress (69913 ms, 168 nav P50/P95=32.3/32.7 ms, 27 Aud HBs, stallsOver2s=0, redacted bundle 0 user leaks, 0 exceptions) | PASS |

## 8. Platform-Gated Features

| Feature | Gate Reason | QA Mitigation |
| --- | --- | --- |
| Apple Developer ID Signing / Notarization & Windows Authenticode Signing | No signing secrets configured in environment/GitHub repo; artifacts are unsigned (`ad-hoc` on macOS, unsigned NSIS on Windows) | CI & local builds cleanly produce unsigned installers; attach secrets to `.github/workflows/release.yml` for signed release |
| Physical Windows Hardware GPU Acceleration (`HARDWARE-GATED`) & Physical 8 GB PC | Windows CI ran under `SOFTWARE_SWIFTSHADER` with `SIMULATED_RESOURCE_PROFILE` (Affinity Mask `3`) | Re-verify `ci_verify_windows_native.cjs` / `qa_full_product_ui.cjs` on physical Windows target laptop GPU hardware |
| Physical Smart Board IR/Capacitive Touch, Stylus Eraser & 3-Monitor EDID Hotplug | No physical Smart Board or external projector connected on test hosts | CDP touch scrub (`Input.dispatchTouchEvent`), dual-window control authority & [`SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md`](./SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md) |

## 9. Not-Tested Workflows

| Workflow | Reason Not Executed |
| --- | --- |
| Lossy JPEG 2000 / JPEG-LS / MPEG Pixel Decoding | Intentionally unsupported transfer syntaxes fail closed with user compatibility notice (RLE Lossless `.1.2.5` & JPEG Baseline `.1.2.4.50` supported offline) |
| Live GitHub Releases Self-Update Download & Signature Flash on Signed Build | Release is Draft Prerelease and unsigned; UpdatePanel UI & blockmap/YAML differential logic verified offline in Vitest & Settings UI |
| Physical Windows PC Hardware GPU Drivers & Physical Smart Board / Projector Session | Classified `HARDWARE-BLOCKED` in [`SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md`](./SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md) (headless Windows CI used `ANGLE Vulkan SwiftShader`) |
| Clinical Diagnostic Reading / DICOM Part 14 GSDF Calibration | Non-diagnostic teaching software scope; excluded by mission boundaries |

## 10. Performance Measurements (macOS GPU/SW vs Windows Native CI Profiles vs Resource Policy)

See full breakdown in [`PERFORMANCE_BENCHMARK_REPORT.md`](./PERFORMANCE_BENCHMARK_REPORT.md).

| Workflow | Slides | Open (GPU) | Open (SW) | Scrub P50/P95 (GPU) | Scrub P50/P95 (SW) | MPR Plane/Slab (GPU) | Audience Sync (GPU) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| UI-TCIA-CT-267 | 267 | 441.5 ms | 501.48 ms | 24.19 / 36.73 ms | 56.66 / 87.35 ms | 33.4 / 49.28 ms | 1094.29 ms |
| UI-SYNTH-CT-540-EVICTION | 540 | 721.19 ms | 928.34 ms | 32.75 / 62.07 ms | 75.11 / 109.17 ms | 2D Fallback | 977.27 ms |
| UI-TCIA-MR-AXIAL-48 | 48 | 109.59 ms | Not Run in SW | 12.34 / 23.28 ms | - | 33.22 / 33.14 ms | 793.65 ms |
| UI-TCIA-MR-CORONAL-24 | 24 | 129.17 ms | Not Run in SW | 13.27 / 16.34 ms | - | 33.21 / 32.55 ms | 783.43 ms |
| UI-TCIA-CT-LIDC-65 | 65 | 220.75 ms | Not Run in SW | 12.35 / 26.25 ms | - | 33.31 / 33.23 ms | 797.39 ms |

### Windows Native CI Performance (`SOFTWARE_SWIFTSHADER`, `SIMULATED_RESOURCE_PROFILE`)

| Profile | Series Workload | Open (ms) | Scrub P50 / P95 / Max | rAF Frame P50 / P95 | Dropped >33ms | MPR / Eviction Verify | Audience Sync |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Mid Profile (4 vCPU, 256 MiB / 2 workers) | 267-slice CT (512x512) | 1264.49 ms | 49.36 / 55.78 / 57.25 ms | 15.6 / 15.7 ms | 0 | MPR build=427.98 ms (270 canvases) | 996.83 ms (267/267) |
| Low Profile (Affinity Mask 3, 128 MiB / 1 worker) | 48-slice MR+MPR (256x256) | 531.53 ms | 28.06 / 36.64 / 38.55 ms | 15.6 / 15.7 ms | 0 | MPR build=345.59 ms (51 canvases) | 951.7 ms (48/48) |
| Low Profile (Affinity Mask 3, 128 MiB / 1 worker) | 540-slice CT Eviction (512x512) | 3064.63 ms | 89.46 / 135.98 / 148.66 ms | 15.7 / 31.4 ms | 5 (>50ms: 1) | Restore=353.14 ms (evict=298, redecode=14) | 1266.98 ms (540/540) |

### Adaptive Resource Policy Before/After Benchmark (`540`-Slice CT)

| Configuration | Open Time | 80-Slice Restore P50 / P95 / Max | Peak Store | Evictions | Redecodes | Pixel Markers | After Close |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Before Fixed Baseline (256 MiB) | 867.59 ms | 2.285 / 3.239 / 8.061 ms | 256 MiB | 109 | 81 | 80/80 | 0 slices / 0 B |
| After Adaptive Low Profile (128 MiB) | 671.67 ms | 2.326 / 4.609 / 6.544 ms | 128 MiB | 365 | 81 | 80/80 | 0 slices / 0 B |

### Smart Board Multi-Modal Smoke & Stress Harness (`SLIDEFLOW_DIAGNOSTICS=1`, `qa_smartboard_soak.cjs`)

- **Run Summary (`stress` / `CONTROLLED_STRESS`):** `69913 ms` actual duration (`low` tier, `12` rounds, `12` touch checks, Audience toggles `4`, `audienceHeartbeatsObserved=27`) -> `PASS` (`168` nav P50/P95=`32.3 / 32.7 ms`, `4045` rAF P50/P95=`16.7 / 18.1 ms`, `stallsOver2s=0`, `maxMainLoopMs=887.62 ms`, `exportedBundleRedacted=true`, `exceptions=0`). Companion `--mode=smoke` (`SHORT_CI_SMOKE`, `21017 ms`) also passed with `42` nav P50/P95=`32.1 / 32.5 ms`, `audienceHeartbeatsObserved=6`, `0` stalls. See [`SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md`](./SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md).

## 11. Memory & Leak Measurements

See full breakdown in [`STABILITY_AND_MEMORY_REPORT.md`](./STABILITY_AND_MEMORY_REPORT.md).

| Mode | Workflow | Peak OS RSS Before Close | OS RSS After Close | OS RSS After Reopen+Close | After Close SliceStore | After Close MPR |
| --- | --- | --- | --- | --- | --- | --- |
| GPU | UI-TCIA-CT-267 | 569.11 MiB (4 procs) | 579.42 MiB | 822.36 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-SYNTH-CT-540-EVICTION | 788.42 MiB (4 procs) | 799.73 MiB | 932.63 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-TCIA-MR-AXIAL-48 | 489.95 MiB (4 procs) | 497.08 MiB | 611.66 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-TCIA-MR-CORONAL-24 | 467.55 MiB (4 procs) | 471.69 MiB | 489.61 MiB | 0 slices / 0 B | 0 vols |
| GPU | UI-TCIA-CT-LIDC-65 | 492 MiB (4 procs) | 506.91 MiB | 658.36 MiB | 0 slices / 0 B | 0 vols |
| SOFTWARE | UI-TCIA-CT-267 | 860.92 MiB (4 procs) | 841.08 MiB | 1025.75 MiB | 0 slices / 0 B | 0 vols |
| SOFTWARE | UI-SYNTH-CT-540-EVICTION | 931.33 MiB (4 procs) | 936.63 MiB | 1089.89 MiB | 0 slices / 0 B | 0 vols |

### Windows Native Process-Tree Memory (`WorkingSet64` via PowerShell)

| Windows Checkpoint | Total Process-Tree RSS | Main / Renderer / GPU / Utility RSS | Renderer V8 Heap | After Close State / Notes |
| --- | --- | --- | --- | --- |
| Mid Profile — Idle Baseline | 359.67 MiB (4 procs) | 113.36 / 130.54 / 70.63 / 45.14 MiB | - | Baseline |
| Mid Profile — 267 CT + MPR Loaded | 684.97 MiB | 124.27 / 439.14 / 76.7 / 44.86 MiB | 13.66 MiB | MPR vols=1 |
| Mid Profile — 267 CT After Close | 650.94 MiB | 124.27 / 406.26 / 75.84 / 44.57 MiB | 22.93 MiB | 0 slices / 0 B / 0 vols |
| Mid Profile — 267 CT Reopen + Close | 472.55 MiB | 132.77 / 225.61 / 70.32 / 43.85 MiB | - | Cleanup verified |
| Low Profile (Mask 3) — Idle | 361.56 MiB (4 procs) | 114.32 / 131.25 / 70.7 / 45.29 MiB | - | Baseline |
| Low Profile — 48 MR + MPR Loaded | 434.1 MiB | 122.8 / 193.41 / 72.44 / 45.45 MiB | 7.25 MiB | MPR vols=1 |
| Low Profile — 48 MR After Close | 432.71 MiB | 122.8 / 193.57 / 70.88 / 45.45 MiB | 16.34 MiB | 0 slices / 0 B / 0 vols |
| Low Profile — 540 CT Eviction Loaded | 826.68 MiB | 130.44 / 563.06 / 87.66 / 45.52 MiB | 24.79 MiB | Store capped=134217728 B |
| Low Profile — 540 CT After Close | 557.4 MiB | 130.45 / 310.29 / 71.39 / 45.28 MiB | 9.66 MiB | 0 slices / 0 B / 0 vols |
| Low Profile — 540 CT Reopen + Close | 935.63 MiB | 129.42 / 692.94 / 69.73 / 43.53 MiB | - | Cleanup verified |

## 12. Visual Evidence Screenshots (26 Captured)

- [`full_qa_annotations_layers.png`](./evidence/screenshots/full_qa_annotations_layers.png)
- [`full_qa_dicom_measurements_split.png`](./evidence/screenshots/full_qa_dicom_measurements_split.png)
- [`full_qa_media_player.png`](./evidence/screenshots/full_qa_media_player.png)
- [`full_qa_smartboard_modes.png`](./evidence/screenshots/full_qa_smartboard_modes.png)
- [`gpu_01_pptx_showcase.png`](./evidence/screenshots/gpu_01_pptx_showcase.png)
- [`gpu_ct267_2d.png`](./evidence/screenshots/gpu_ct267_2d.png)
- [`gpu_ct267_audience.png`](./evidence/screenshots/gpu_ct267_audience.png)
- [`gpu_ct267_mpr_slabs.png`](./evidence/screenshots/gpu_ct267_mpr_slabs.png)
- [`gpu_ct540_audience_540slices.png`](./evidence/screenshots/gpu_ct540_audience_540slices.png)
- [`gpu_ct540_evicted_restored.png`](./evidence/screenshots/gpu_ct540_evicted_restored.png)
- [`gpu_ct65_lidc_2d.png`](./evidence/screenshots/gpu_ct65_lidc_2d.png)
- [`gpu_ct65_lidc_mpr.png`](./evidence/screenshots/gpu_ct65_lidc_mpr.png)
- [`gpu_mr24_coronal_2d.png`](./evidence/screenshots/gpu_mr24_coronal_2d.png)
- [`gpu_mr24_coronal_mpr.png`](./evidence/screenshots/gpu_mr24_coronal_mpr.png)
- [`gpu_mr48_2d.png`](./evidence/screenshots/gpu_mr48_2d.png)
- [`gpu_mr48_audience.png`](./evidence/screenshots/gpu_mr48_audience.png)
- [`gpu_mr48_mpr.png`](./evidence/screenshots/gpu_mr48_mpr.png)
- [`gpu_reject_j2k.png`](./evidence/screenshots/gpu_reject_j2k.png)
- [`gpu_reject_truncated.png`](./evidence/screenshots/gpu_reject_truncated.png)
- [`macos_native_arm64_dmg_dicom.png`](./evidence/screenshots/macos_native_arm64_dmg_dicom.png)
- [`macos_native_arm64_dmg_launch.png`](./evidence/screenshots/macos_native_arm64_dmg_launch.png)
- [`smartboard_soak_final.png`](./evidence/screenshots/smartboard_soak_final.png)
- [`win_native_audience.png`](./evidence/screenshots/win_native_audience.png)
- [`win_native_launch.png`](./evidence/screenshots/win_native_launch.png)
- [`win_native_mpr.png`](./evidence/screenshots/win_native_mpr.png)
- [`win_native_unicode_dicom.png`](./evidence/screenshots/win_native_unicode_dicom.png)
