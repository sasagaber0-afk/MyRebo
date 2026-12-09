# SlideFlow Studio — Final Product QA, DICOM & Release Qualification Report

- **Run ID:** `QA-FINAL-20261209T044512Z`
- **Version:** `2.1.1-beta.1`
- **Generated At (UTC):** `2026-12-09T04:45:12.439Z`
- **Git Branch / Commit:** `qa/windows-performance-and-release-closure` @ `58e8bb8`
- **Pull Request / Latest CI / Draft Prerelease:** [PR #1](https://github.com/sasagaber0-afk/MyRebo/pull/1) · [CI Run 48229410570 (4/4 Green)](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48229410570) · [Draft Prerelease v2.1.1-beta.1 (406446f)](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf)
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

## 1. Executive Summary

This report documents the completed qualification of SlideFlow Studio `2.1.1-beta.1` on branch `qa/windows-performance-and-release-closure` (`58e8bb8`), covering adaptive resource-aware concurrency/cache limits, strict Windows full-series Low/Mid qualification, Full Product A–G E2E directly against the packaged `2.1.1-beta.1` binary, multi-process Electron/Windows memory auditing, native Apple Silicon M1 DMG qualification, and 4/4 green GitHub Actions cross-platform CI (`windows-latest`, `macos-15`, `macos-15-intel`, `merge-and-verify`) under run `QA-FINAL-20261209T044512Z`.

- **Differential Validation (`pydicom` / `numpy`):** **1062 / 1065 (99.72%)** supported files passed out of **1084** total corpus files checked (15 unsupported transfer syntaxes fail-closed + 3 malformed fail-closed + 1 DICOMDIR + 3 known upstream malformed conformance fixtures documented) with **`0`** unexpected discrepancies across all 12 clinical & adversarial series.
- **Packaged `2.1.1-beta.1` Full Product Functional UI Qualification (`qa_full_product_ui.cjs --binary=...`):** **7 / 7** functional groups (A–G: PPTX/PDF/Arabic search, 5 annotation layers, `.sfsession` migration & crash recovery, all 5 Smart Board modes incl. rapid `touch-lock` persistence + Audience reconnect, video/audio + Radiology filters, clinical measurements/Quad MPR, Export/Print/Settings persistence) PASSED directly on packaged release **`2.1.1-beta.1`** (`binaryMode: packaged-release`) with **0** uncaught exceptions.
- **GPU & Software DICOM UI Qualification (Apple M1) + Windows Native CI Profiles:** Native Metal GPU (`ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`) **7 / 7** PASS; Software baseline (`--disable-gpu --no-sandbox`) **2 / 2** PASS; Windows Native CI (`SOFTWARE_SWIFTSHADER`, **Hardware GPU: `HARDWARE-GATED (Not Verified)`**) PASSED Mid 267-slice CT+MPR+Audience AND Low (`ProcessorAffinity = 3`) 48-slice MR+MPR & 540-slice CT eviction/restoration+Audience with **0** exceptions.
- **Cross-Platform CI (`48229410570`, 4/4 Green) & Preserved Draft Prerelease (`v2.1.1-beta.1`):** Windows `x64` NSIS (`PASS`), hosted `macos-15` ARM64 (`PASS`), `macos-15-intel` x64 (`PASS`), and `Merge Dual-Arch` (`PASS`, `combined-release-bundle` `663,184,725` B) all succeeded in CI Run `48229410570`. Existing unsigned Draft Prerelease `v2.1.1-beta.1` (built from `406446f`, CI `48171120439`, 10 binaries/feeds + `SHA256SUMS.txt`) remains preserved untouched.
- **Engineering Boundary:** SlideFlow Studio is **NOT** cleared for clinical diagnostic reading, builds are **unsigned**, Windows hardware GPU acceleration is `HARDWARE-GATED`, Windows resource profiles are `SIMULATED_RESOURCE_PROFILE`, and physical Smart Board / multi-monitor hardware checks remain `HARDWARE-BLOCKED`.

## 2. Build, Test & CI Validation Commands

| Command / Job | Exit Code | Status | Result Summary |
| --- | --- | --- | --- |
| npm run typecheck | 0 | PASS | 0 errors (tsc --noEmit && tsc -p tsconfig.electron.json --noEmit) on 58e8bb8 |
| npm test | 0 | PASS | 29/29 files, 231/231 tests PASS (5.92s) on 58e8bb8 |
| CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac:arm64 | 0 | PASS | vite build + tsc electron + SlideFlow-Studio-2.1.1-beta.1-arm64.dmg (138,167,234 B) PASS on M1 (58e8bb8) |
| SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron | 0 | PASS | macOS arm64 Electron smoke PASS (loadWaitMs=477, 0 exceptions) on 58e8bb8 |
| node scripts/qa/qa_macos_native_dmg.cjs | 0 | PASS | Native M1 ARM64 DMG (2.1.1-beta.1 arm64) install/launch/PPTX+PDF+DICOM+Settings+Updater PASS (unsigned ad-hoc, 0 exceptions) |
| node scripts/qa/qa_full_product_ui.cjs --binary=release/mac-arm64 | 0 | PASS | Packaged 2.1.1-beta.1 (binaryMode=packaged-release) Groups A-G 7/7 PASS, 0 exceptions across 2 runs |
| npx tsx scripts/qa/qa_resource_policy_bench.ts | 0 | PASS | 540-slice 512x512 CT before/after adaptive policy: 256 -> 128 MiB decoded LRU cap, 80/80 pixel markers preserved |
| GitHub Actions CI Run 48229410570 (windows-latest) | 0 | PASS | 231/231 tests + NSIS EXE + ci_verify_windows_native.cjs (Mid 267 CT + Low 48 MPR + Low 540 eviction + Audience + Shortcuts + Uninstall + Win32_Process memory, ANGLE SwiftShader, 0 exceptions) |
| GitHub Actions CI Run 48229410570 (macos-15 ARM64) | 0 | PASS | 231/231 tests + macOS arm64 DMG/ZIP/blockmap + verifyReleaseArtifacts PASS on hosted macos-15 |
| GitHub Actions CI Run 48229410570 (macos-15-intel) | 0 | PASS | 231/231 tests (3-attempt npm ci retry) + macOS x64 DMG/ZIP/blockmap + verifyReleaseArtifacts PASS on macos-15-intel |
| GitHub Actions CI Run 48229410570 (Merge Dual-Arch) | 0 | PASS | Merged beta-mac.yml + SHA256SUMS + combined-release-bundle (663,184,725 B) PASS |

## 3. Phase 1 Final Stabilization Fixes & Leak Audit

| Area Addressed | Resolution | Primary Files | Observed Verification Evidence |
| --- | --- | --- | --- |
| AbortSignal Listener Accumulation in `ensureSlice()` | Fixed | `src/engine/dicom/dicomPixelPipeline.ts`, `tests/dicomScalabilityAndAudienceSync.test.ts` | Guaranteed `cleanup()` removes abort listeners across resolved, rejected, cancelled, and timed-out restores; verified listener count delta `0` and cross-document isolation in Vitest. |
| Disk-Backed Source File Integrity (`SOURCE_MODIFIED` Check) | Fixed | `src/main/dicomStudyBroker.ts`, `src/shared/ipc.ts` | Bound O(1) header+tail fingerprint recorded at study registration and re-checked on lazy disk reload; rejects swapped/modified same-size files explicitly without re-hashing full multi-hundred-MB volumes. |
| Real Web Worker Queue Cancellation & Pool Recycle | Fixed | `src/engine/dicom/dicomDecodeWorker.ts`, `dicomWorkerPool.ts`, `dicomPixelPipeline.ts` | Propagates queued/active cancellation to workers, drops stale results on aborted studies, recycles stuck workers (`workerRecycles`), and resets cleanly (`workerCount=0`) on study close. |
| Electron Multi-Process RSS & Resource Leak Audit | Verified (0 JS/Worker Leaks) | `scripts/qa/qa_rss_investigation.cjs` | Across 6 CT-267 + 3 CT-540 cycles: V8 heap `+0.23 MiB`, DOM `0`, listeners `0`, workers `0`, SliceStore `0 B`, MPR `0 vols`. |
| Reach Dock `touch-lock` Preset Stale-Closure Race & Audience Reconnect Hydration | Fixed | `src/renderer/App.tsx`, `src/main/index.ts`, `tests/smartBoardExperience.test.ts` | Added `settingsRef`/`commitSettingsPatch` (fixing rapid `SmartBoardWorkspace` preset overwrite) and changed `audience:close` to emit `audience:closed` + bump `audienceSyncNonce`; verified in Vitest (`smartBoardExperience` Test 6) + UI `GroupD`. |
| Serialized `settings:save` Epoch Guard & Packaged `2.1.1-beta.1` E2E Race | Fixed | `src/main/recoveryManager.ts`, `src/main/index.ts`, `src/renderer/App.tsx`, `tests/smartBoardExperience.test.ts` | Eliminated rapid Smart Board `touch-lock` flip-back caused by concurrent disk `settings:save` completions echoing stale `settings:changed`; added serialized `settingsSaveChain`, monotonic `settingsSaveEpoch`, pending save count guard, Test 7 in Vitest (`231/231`), and packaged `2.1.1-beta.1` E2E. |
| Adaptive Resource-Aware Concurrency & Cache Budgets | Fixed | `src/shared/resourcePolicy.ts`, `dicomWorkerPool.ts`, `dicomPixelPipeline.ts`, `main/index.ts`, `App.tsx`, `AudienceView.tsx`, `SlideCanvas.tsx` | Resolves tier budgets (`low` 1 worker / 128 MiB decoded / 64 MiB raw vs `mid` 2 workers / 256 MiB / 128 MiB vs `high` up to 4 workers); before/after 540-slice benchmark reduced decoded store `256 -> 128 MiB` (80/80 markers intact); 4 tests in `tests/resourcePolicy.test.ts`. |
| Windows Native Strict False-Pass Guards & Full-Series Low/Mid Qualification | Fixed | `scripts/qa/windowsQaHelpers.cjs`, `scripts/qa/ci_verify_windows_native.cjs`, `tests/windowsQaHarness.test.ts`, `.github/workflows/build-installers.yml` | Enforced all-check FAIL propagation across installer, shortcuts, uninstall, temp cleanup, relaunch, GPU SwiftShader classification, PowerShell `Win32_Process` RSS, and 48/267/540 multi-slice DICOM + MPR + Audience under Low (`ProcessorAffinity = 3`) & Mid profiles (`7` unit tests + CI Run `48229410570`). |

## 4. Prior QA Closure DICOM Scalability Fixes (Retained & Verified)

| Defect Closed | Resolution | Primary Files | Observed Verification Evidence |
| --- | --- | --- | --- |
| DicomSliceStore >256 MiB LRU Eviction Permanently Lost Slices (`getSlice() -> null`) | Fixed | `src/engine/dicom/dicomPixelPipeline.ts`, `dicomWorkerPool.ts`, `dicomDecodeWorker.ts`, `SlideCanvas.tsx`, `SlideThumbnail.tsx`, `MprViewer.tsx` | 540-slice CT UI & Node eviction tests PASS: initial evictions=40, re-decoded restorations=12, 80/80 marker match=80/80 |
| Audience Sync Silent 180 MiB Truncation & Main Base64 Bulk IPC | Fixed | `src/main/dicomStudyBroker.ts`, `src/engine/dicom/audienceDicomSync.ts`, `AudienceView.tsx`, `App.tsx`, `ipcAuthorization.ts` | Zero Base64 bulk transfers; 540-slice (270 MiB decoded) UI Audience sync PASS (540/540 verified files); stale sync generation & rapid switch recovery covered in Vitest + UI test 12 (PASS) |
| Unbounded `rawFiles` Buffer Pinning on Disk-Backed Studies | Fixed | `src/engine/dicom/dicomSeries.ts`, `dicomPixelPipeline.ts`, `loadDicomStudyFromSource()` | External disk-backed open pins `rawBytesTotal=0` B while indexing all 267 frames under 64 MiB/doc & 128 MiB global raw LRU caps |
| MPR Fails on Partially Evicted Cache (`validateSeriesForMpr` before `ensureSlices`) | Fixed | `src/engine/dicom/mprVolume.ts`, `MprViewer.tsx`, `diff_validate_slideflow.ts` | Preflight validates geometry with `{ ignoreMissingPixels: true }`, then restores missing frames via `ensureSlices`; verified on CT267/MR48/MR24/LIDC65 UI MPR + 540-slice >512 MiB safe 2D fallback (PASS) |
| CLI / Second-Instance DICOM Directory Launch Support | Fixed | `src/main/platform/launchArgs.ts`, `src/main/index.ts` | All 5 Electron UI DICOM workflows + Windows CI Unicode paths open directly via CLI launch & second-instance handoff (plus fail-closed rejection on malformed/unsupported files) |

## 5. Dual-Platform CI Verification (Run `48229410570`) & Preserved Draft Prerelease (`v2.1.1-beta.1`)

- **Current Branch Head:** `qa/windows-performance-and-release-closure` @ `58e8bb8` (`58e8bb82515dabcd7238187a212510cec047015c`)
- **Pull Request:** https://github.com/sasagaber0-afk/MyRebo/pull/1
- **Latest Cross-Platform CI Run (4/4 Green):** https://github.com/sasagaber0-afk/MyRebo/actions/runs/48229410570 (`windows-latest`, `macos-15` ARM64, `macos-15-intel` x64, and `merge-and-verify` -> `combined-release-bundle` `663,184,725` B)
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
| GitHub Actions Cross-Platform CI (`macos-15`, `macos-15-intel`, `windows-latest`) | Resolved (`4/4` Green in Run `48229410570`) | Added 3-attempt `npm ci` retry and re-ran full workflow matrix: Windows x64 (`PASS`), macOS ARM64 (`PASS`), macOS Intel x64 (`PASS`), and Merge Dual-Arch (`combined-release-bundle` `663,184,725` B `PASS`). | Existing Draft Prerelease `v2.1.1-beta.1` (from `406446f`) remains preserved untouched; promote or publish updated assets only when signed release is ready |
| Physical Multi-Monitor EDID & Hardware Smart Board Touch/Stylus | Hardware-Gated | Single-display MacBook Air & headless Windows CI runner (`ANGLE SwiftShader`); Touch Scrub tested via CDP `Input.dispatchTouchEvent` and Windowed Audience via dual BrowserWindows. | Execute [`SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md`](./SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md) on physical Windows laptop + Smart Board + projector |
| 3D Slicer Cross-Application Differential Check | Tooling Absent on Host | 3D Slicer is not installed on host; verified instead against `pydicom 3.0.2 + numpy 2.5.5` across all 1084 files and 12 clinical/adversarial series | Optional spot-check in 3D Slicer if clinical teaching partner requires Slicer comparison screenshots |
| Known Upstream Malformed GDCM/uavila Conformance Fixtures | Known Conformance Edge | 4 intentionally/historically malformed test files (`gdcm_data_sample/DICOMDIR`, `gdcm_data_sample/ExplicitVRforPublicElementsImplicitVRforShadowElements.dcm`, `gdcm_data_sample/IM-0001-0066.dcm`, `uavila_dicom_test_files/files/gdcm-CT-MONO2-8-abdo.dcm`) fail closed or differ from partial pydicom reads; 0 unexpected discrepancies across clean clinical files | Documented in KNOWN_ISSUES_AND_LIMITATIONS.md; preserve fail-closed header/trailer validation |

## 7. Features Verified (See `FEATURE_INVENTORY_AND_TEST_MATRIX.md` for Full 32-Feature Matrix)

| Feature / Capability | Method | Scope & Quantitative Result | Status |
| --- | --- | --- | --- |
| Automated Unit & Security Regression Suite (`npm test`) | Unit / Vitest | 29/29 files, 231/231 tests PASS (5.92s) on 58e8bb8 | PASS |
| Full Product Functional UI E2E (`qa_full_product_ui.cjs` Groups A–G) | Electron CDP UI (Packaged) | 7/7 groups PASS on **packaged `2.1.1-beta.1`** (`binaryMode: packaged-release`, 0 exceptions across 2 runs) | PASS |
| 2D DICOM Parse, Pixel Decode & Fail-Closed Rejections | Differential (pydicom/numpy) | 1062/1065 (99.72%) supported pass of 1084 total (15 unsupported + 3 malformed rejected + 1 DICOMDIR + 3 known upstream malformed); 0 unexpected discrepancies | PASS |
| >256 MiB Eviction & Lazy Worker Restoration (540-slice CT) | Electron UI + Node | GPU & SW UI PASS; Node 80/80 marker match=80/80 | PASS |
| 3D MPR (Axial/Coronal/Sagittal + Crosshairs + MIP/MinIP/AVG/Slice + >512 MiB Cap) | Electron UI + Diff | TCIA CT267, MR48, MR24, LIDC65 MPR 3D PASS; 540-slice 2D cap fallback PASS; unmount releases 0 vols | PASS |
| Authorized On-Demand Audience Window Sync & Multi-Study Switch | Electron UI + Security | GPU & SW Windowed Audience verified all files + mid/last + W/L + multi-study tab switch + disconnect/reconnect | PASS |
| CT <-> MR Spatial Z-Lock (`STS_010`) | Differential + Node | Delta Z = 1.76 mm across modality volumes | PASS |
| UI Resource Release, Reopen & Multi-Process RSS Audit | Electron UI + CDP Memory | After close: 0 slices / 0 MPR vols; 6-cycle RSS audit 0 JS/DOM/worker leaks | PASS |
| Native Windows x64 CI Installer + Full-Series DICOM/MPR + Low/Mid Profiles + Uninstall | GitHub Actions (`windows-latest`, CI `48229410570`) | win32 x64 10.0.26100, SlideFlow-Studio-Setup-2.1.1-beta.1-x64.exe, Mid 267 CT+MPR & Low 48 MR+MPR / 540 eviction+Audience (SOFTWARE_SWIFTSHADER), PowerShell Win32_Process RSS, 0 exceptions | PASS |
| Native macOS Apple Silicon ARM64 DMG Install + Launch + PPTX/PDF/DICOM | Apple M1 Local DMG + Hosted `macos-15` CI | SlideFlow-Studio-2.1.1-beta.1-arm64.dmg (2.1.1-beta.1 arm64, 0 exceptions) + CI 48229410570 macos-15 & macos-15-intel PASS | PASS |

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
| Mid Profile (4 vCPU, 256 MiB / 2 workers) | 267-slice CT (512x512) | 959.91 ms | 34.47 / 45.28 / 51.3 ms | 15.6 / 15.7 ms | 0 | MPR build=387.35 ms (270 canvases) | 904.37 ms (267/267) |
| Low Profile (Affinity Mask 3, 128 MiB / 1 worker) | 48-slice MR+MPR (256x256) | 387.44 ms | 23.86 / 41.48 / 54.77 ms | 15.6 / 15.7 ms | 0 | MPR build=333.41 ms (51 canvases) | 874.12 ms (48/48) |
| Low Profile (Affinity Mask 3, 128 MiB / 1 worker) | 540-slice CT Eviction (512x512) | 2374.5 ms | 70.55 / 116.05 / 132.1 ms | 15.6 / 31.3 ms | 4 (>50ms: 2) | Restore=254.61 ms (evict=300, redecode=16) | 1090.56 ms (540/540) |

### Adaptive Resource Policy Before/After Benchmark (`540`-Slice CT)

| Configuration | Open Time | 80-Slice Restore P50 / P95 / Max | Peak Store | Evictions | Redecodes | Pixel Markers | After Close |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Before Fixed Baseline (256 MiB) | 1064.26 ms | 2.83 / 4.324 / 10.41 ms | 256 MiB | 109 | 81 | 80/80 | 0 slices / 0 B |
| After Adaptive Low Profile (128 MiB) | 934.1 ms | 2.674 / 4.15 / 11.135 ms | 128 MiB | 365 | 81 | 80/80 | 0 slices / 0 B |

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
| Mid Profile — Idle Baseline | 364.76 MiB (4 procs) | 113.43 / 130.94 / 74.05 / 46.33 MiB | - | Baseline |
| Mid Profile — 267 CT + MPR Loaded | 683 MiB | 125.03 / 431.32 / 79.84 / 46.81 MiB | 13.62 MiB | MPR vols=1 |
| Mid Profile — 267 CT After Close | 643.73 MiB | 125.04 / 396.14 / 75.75 / 46.8 MiB | 22.68 MiB | 0 slices / 0 B / 0 vols |
| Mid Profile — 267 CT Reopen + Close | 697.8 MiB | 159.09 / 417.27 / 74.86 / 46.59 MiB | - | Cleanup verified |
| Low Profile (Mask 3) — Idle | 362.43 MiB (4 procs) | 113.93 / 132.77 / 70.27 / 45.45 MiB | - | Baseline |
| Low Profile — 48 MR + MPR Loaded | 444.67 MiB | 119.98 / 204.81 / 74.25 / 45.62 MiB | 6.81 MiB | MPR vols=1 |
| Low Profile — 48 MR After Close | 431.88 MiB | 119.98 / 195.98 / 70.3 / 45.62 MiB | 15.58 MiB | 0 slices / 0 B / 0 vols |
| Low Profile — 540 CT Eviction Loaded | 798.85 MiB | 129.48 / 555.16 / 68.57 / 45.64 MiB | 16.02 MiB | Store capped=134217728 B |
| Low Profile — 540 CT After Close | 556.52 MiB | 129.48 / 311.83 / 69.57 / 45.64 MiB | 9.63 MiB | 0 slices / 0 B / 0 vols |
| Low Profile — 540 CT Reopen + Close | 935.95 MiB | 142.49 / 679.2 / 69.11 / 45.14 MiB | - | Cleanup verified |

## 12. Visual Evidence Screenshots (25 Captured)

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
- [`win_native_audience.png`](./evidence/screenshots/win_native_audience.png)
- [`win_native_launch.png`](./evidence/screenshots/win_native_launch.png)
- [`win_native_mpr.png`](./evidence/screenshots/win_native_mpr.png)
- [`win_native_unicode_dicom.png`](./evidence/screenshots/win_native_unicode_dicom.png)
