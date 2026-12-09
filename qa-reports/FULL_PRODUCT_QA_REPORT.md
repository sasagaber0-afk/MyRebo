# SlideFlow Studio — Final Product QA, DICOM & Release Qualification Report

- **Run ID:** `QA-FINAL-20261209T034709Z`
- **Version:** `2.1.1-beta.1`
- **Generated At (UTC):** `2026-12-09T03:47:09.029Z`
- **Git Branch / Commit:** `fix/qa-final-stability-and-reproducibility` @ `406446f`
- **Pull Request / CI / Draft Prerelease:** [PR #1](https://github.com/sasagaber0-afk/MyRebo/pull/1) · [CI Run 48171120439](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48171120439) · [Draft Prerelease v2.1.1-beta.1](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf)
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

## 1. Executive Summary

This report documents the completed qualification of SlideFlow Studio `2.1.1-beta.1` on branch `fix/qa-final-stability-and-reproducibility` (`406446f`), covering Phase 1 reliability hardening, Full Product E2E testing across all application subsystems, multi-process Electron RSS auditing, native Apple Silicon M1 DMG qualification, and GitHub Actions CI qualification for macOS Intel `x64` and native Windows `x64` under run `QA-FINAL-20261209T034709Z`.

- **Differential Validation (`pydicom` / `numpy`):** **1062 / 1065 (99.72%)** supported files passed out of **1084** total corpus files checked (15 unsupported transfer syntaxes fail-closed + 3 malformed fail-closed + 1 DICOMDIR + 3 known upstream malformed conformance fixtures documented) with **`0`** unexpected discrepancies across all 12 clinical & adversarial series.
- **Full Product Functional UI Qualification (`qa_full_product_ui.cjs`):** **7 / 7** functional groups (A–G: PPTX/PDF/Arabic search, 5 annotation layers, `.sfsession` migration & crash recovery, all 5 Smart Board modes + Audience reconnect, video/audio + Radiology filters, clinical measurements/Quad MPR, Export/Print/Settings persistence) PASSED with **0** uncaught exceptions (executed against pre-bump build `2.1.0`, followed by `2.1.1-beta.1` installer verification on macOS M1 DMG & Windows x64 CI).
- **GPU & Software DICOM UI Qualification:** Native Metal GPU (`ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`) **7 / 7** PASS; Software baseline (`--disable-gpu --no-sandbox`) **2 / 2** PASS; **0** uncaught exceptions.
- **Dual-Platform Installers & Draft Prerelease (`v2.1.1-beta.1`):** Windows `x64` NSIS EXE (`PASS` on `windows-latest`), macOS Intel `x64` (`PASS` on `macos-15-intel`), and macOS Apple Silicon `arm64` DMG (`PASS` on M1 host after `macos-15` hosted queue timeout); **11** assets (10 binaries/YAML feeds + `SHA256SUMS.txt`) uploaded to Draft Prerelease `v2.1.1-beta.1`.
- **Engineering Boundary:** SlideFlow Studio is **NOT** cleared for clinical diagnostic reading, builds are **unsigned**, and physical Smart Board / multi-monitor hardware checks remain `HARDWARE-BLOCKED`.

## 2. Build, Test & CI Validation Commands

| Command / Job | Exit Code | Status | Result Summary |
| --- | --- | --- | --- |
| npm run typecheck | 0 | PASS | 0 errors (tsc --noEmit && tsc -p tsconfig.electron.json --noEmit) on 406446f |
| npm test | 0 | PASS | 27/27 files, 219/219 tests PASS (6.48s) on 406446f |
| npm run build | 0 | PASS | vite build (3.83s, index-BzXH8xkz.js 486.61 kB / 124.38 kB gzip) + tsc electron PASS on 406446f |
| SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron | 0 | PASS | macOS arm64 Electron smoke PASS (loadWaitMs=356, 0 exceptions) on 406446f |
| node scripts/qa/qa_macos_native_dmg.cjs | 0 | PASS | Native M1 ARM64 DMG install/launch/PPTX+PDF+DICOM+Settings+Updater PASS (unsigned ad-hoc, 0 exceptions) |
| node scripts/verifyReleaseArtifacts.cjs --platform=all --version=2.1.1-beta.1 | 0 | PASS | Verified 11 release assets across macOS arm64 + macOS x64 + Windows x64 + merged beta-mac.yml + beta.yml |
| GitHub Actions CI Run 48171120439 (windows-latest) | 0 | PASS | 219/219 tests + NSIS EXE + ci_verify_windows_native.cjs PASS (win32 x64 10.0.26100, ANGLE SwiftShader, Arabic/Unicode, uninstall) |
| GitHub Actions CI Run 48171120439 (macos-15-intel) | 0 | PASS | 219/219 tests + DMG/ZIP/blockmap/x64-beta-mac.yml PASS |
| GitHub Actions CI Run 48171120439 (macos-15 ARM64) | 1 | HOST_QUEUE_TIMEOUT | GitHub macos-15 runner queued 15m02s and auto-canceled; covered natively on Apple M1 host instead |

## 3. Phase 1 Final Stabilization Fixes & Leak Audit

| Area Addressed | Resolution | Primary Files | Observed Verification Evidence |
| --- | --- | --- | --- |
| AbortSignal Listener Accumulation in `ensureSlice()` | Fixed | `src/engine/dicom/dicomPixelPipeline.ts`, `tests/dicomScalabilityAndAudienceSync.test.ts` | Guaranteed `cleanup()` removes abort listeners across resolved, rejected, cancelled, and timed-out restores; verified listener count delta `0` and cross-document isolation in Vitest. |
| Disk-Backed Source File Integrity (`SOURCE_MODIFIED` Check) | Fixed | `src/main/dicomStudyBroker.ts`, `src/shared/ipc.ts` | Bound O(1) header+tail fingerprint recorded at study registration and re-checked on lazy disk reload; rejects swapped/modified same-size files explicitly without re-hashing full multi-hundred-MB volumes. |
| Real Web Worker Queue Cancellation & Pool Recycle | Fixed | `src/engine/dicom/dicomDecodeWorker.ts`, `dicomWorkerPool.ts`, `dicomPixelPipeline.ts` | Propagates queued/active cancellation to workers, drops stale results on aborted studies, recycles stuck workers (`workerRecycles`), and resets cleanly (`workerCount=0`) on study close. |
| Electron Multi-Process RSS & Resource Leak Audit | Verified (0 JS/Worker Leaks) | `scripts/qa/qa_rss_investigation.cjs` | Across 6 CT-267 + 3 CT-540 cycles: V8 heap `+0.23 MiB`, DOM `0`, listeners `0`, workers `0`, SliceStore `0 B`, MPR `0 vols`. |
| Reach Dock `touch-lock` Preset Stale-Closure Race & Audience Reconnect Hydration | Fixed | `src/renderer/App.tsx`, `src/main/index.ts`, `tests/smartBoardExperience.test.ts` | Added `settingsRef`/`commitSettingsPatch` (fixing rapid `SmartBoardWorkspace` preset overwrite) and changed `audience:close` to emit `audience:closed` + bump `audienceSyncNonce`; verified in Vitest (`smartBoardExperience` Test 6) + UI `GroupD`. |

## 4. Prior QA Closure DICOM Scalability Fixes (Retained & Verified)

| Defect Closed | Resolution | Primary Files | Observed Verification Evidence |
| --- | --- | --- | --- |
| DicomSliceStore >256 MiB LRU Eviction Permanently Lost Slices (`getSlice() -> null`) | Fixed | `src/engine/dicom/dicomPixelPipeline.ts`, `dicomWorkerPool.ts`, `dicomDecodeWorker.ts`, `SlideCanvas.tsx`, `SlideThumbnail.tsx`, `MprViewer.tsx` | 540-slice CT UI & Node eviction tests PASS: initial evictions=40, re-decoded restorations=12, 80/80 marker match=80/80 |
| Audience Sync Silent 180 MiB Truncation & Main Base64 Bulk IPC | Fixed | `src/main/dicomStudyBroker.ts`, `src/engine/dicom/audienceDicomSync.ts`, `AudienceView.tsx`, `App.tsx`, `ipcAuthorization.ts` | Zero Base64 bulk transfers; 540-slice (270 MiB decoded) UI Audience sync PASS (540/540 verified files); stale sync generation & rapid switch recovery covered in Vitest + UI test 12 (PASS) |
| Unbounded `rawFiles` Buffer Pinning on Disk-Backed Studies | Fixed | `src/engine/dicom/dicomSeries.ts`, `dicomPixelPipeline.ts`, `loadDicomStudyFromSource()` | External disk-backed open pins `rawBytesTotal=0` B while indexing all 267 frames under 64 MiB/doc & 128 MiB global raw LRU caps |
| MPR Fails on Partially Evicted Cache (`validateSeriesForMpr` before `ensureSlices`) | Fixed | `src/engine/dicom/mprVolume.ts`, `MprViewer.tsx`, `diff_validate_slideflow.ts` | Preflight validates geometry with `{ ignoreMissingPixels: true }`, then restores missing frames via `ensureSlices`; verified on CT267/MR48/MR24/LIDC65 UI MPR + 540-slice >512 MiB safe 2D fallback (PASS) |
| CLI / Second-Instance DICOM Directory Launch Support | Fixed | `src/main/platform/launchArgs.ts`, `src/main/index.ts` | All 5 Electron UI DICOM workflows + Windows CI Unicode paths open directly via CLI launch & second-instance handoff (plus fail-closed rejection on malformed/unsupported files) |

## 5. Dual-Platform Release & Draft Prerelease Artifacts (`v2.1.1-beta.1`)

- **Target Commit:** `fix/qa-final-stability-and-reproducibility` @ `406446f` (`406446fc190da95e08fd0727ee2813ada8bad962`)
- **Pull Request:** https://github.com/sasagaber0-afk/MyRebo/pull/1
- **GitHub Actions CI Run:** https://github.com/sasagaber0-afk/MyRebo/actions/runs/48171120439
- **Draft Prerelease URL:** https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf (`draft: true`, `prerelease: true`, `11` uploaded assets incl. `SHA256SUMS.txt`)
- **CI Provenance Note:** Windows x64 (windows-latest) and macOS Intel x64 (macos-15-intel) built & verified in CI run 48171120439; GitHub macos-15 ARM64 queue timed out after 15m02s so ARM64 installer was built & verified natively on Apple M1 from identical src/.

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
| GitHub Actions `macos-15` ARM64 Hosted Runner Queue Timeout | CI Infrastructure Gate (Covered Locally on M1) | In CI run `48171120439`, `windows-latest` & `macos-15-intel` succeeded, while `macos-15` queued 15m02s and auto-canceled; ARM64 DMG/ZIP were built & verified natively on Apple Silicon M1 from identical `src/`. | Keep `macos-15` in workflow matrix; retry hosted ARM64 run when GitHub runner capacity is available or publish M1-built ARM64 assets |
| Physical Multi-Monitor EDID & Hardware Smart Board Touch/Stylus | Hardware-Gated | Single-display MacBook Air & headless Windows CI runner (`ANGLE SwiftShader`); Touch Scrub tested via CDP `Input.dispatchTouchEvent` and Windowed Audience via dual BrowserWindows. | Execute [`SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md`](./SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md) on physical Windows laptop + Smart Board + projector |
| 3D Slicer Cross-Application Differential Check | Tooling Absent on Host | 3D Slicer is not installed on host; verified instead against `pydicom 3.0.2 + numpy 2.5.5` across all 1084 files and 12 clinical/adversarial series | Optional spot-check in 3D Slicer if clinical teaching partner requires Slicer comparison screenshots |
| Known Upstream Malformed GDCM/uavila Conformance Fixtures | Known Conformance Edge | 4 intentionally/historically malformed test files (`gdcm_data_sample/DICOMDIR`, `gdcm_data_sample/ExplicitVRforPublicElementsImplicitVRforShadowElements.dcm`, `gdcm_data_sample/IM-0001-0066.dcm`, `uavila_dicom_test_files/files/gdcm-CT-MONO2-8-abdo.dcm`) fail closed or differ from partial pydicom reads; 0 unexpected discrepancies across clean clinical files | Documented in KNOWN_ISSUES_AND_LIMITATIONS.md; preserve fail-closed header/trailer validation |

## 7. Features Verified (See `FEATURE_INVENTORY_AND_TEST_MATRIX.md` for Full 32-Feature Matrix)

| Feature / Capability | Method | Scope & Quantitative Result | Status |
| --- | --- | --- | --- |
| Automated Unit & Security Regression Suite (`npm test`) | Unit / Vitest | 27/27 files, 219/219 tests PASS (6.48s) on 406446f | PASS |
| Full Product Functional UI E2E (`qa_full_product_ui.cjs` Groups A–G) | Electron CDP UI | 7/7 groups PASS (built pre-bump under 2.1.0, 0 exceptions across 2 runs; see Dual-Platform for 2.1.1-beta.1) | PASS |
| 2D DICOM Parse, Pixel Decode & Fail-Closed Rejections | Differential (pydicom/numpy) | 1062/1065 (99.72%) supported pass of 1084 total (15 unsupported + 3 malformed rejected + 1 DICOMDIR + 3 known upstream malformed); 0 unexpected discrepancies | PASS |
| >256 MiB Eviction & Lazy Worker Restoration (540-slice CT) | Electron UI + Node | GPU & SW UI PASS; Node 80/80 marker match=80/80 | PASS |
| 3D MPR (Axial/Coronal/Sagittal + Crosshairs + MIP/MinIP/AVG/Slice + >512 MiB Cap) | Electron UI + Diff | TCIA CT267, MR48, MR24, LIDC65 MPR 3D PASS; 540-slice 2D cap fallback PASS; unmount releases 0 vols | PASS |
| Authorized On-Demand Audience Window Sync & Multi-Study Switch | Electron UI + Security | GPU & SW Windowed Audience verified all files + mid/last + W/L + multi-study tab switch + disconnect/reconnect | PASS |
| CT <-> MR Spatial Z-Lock (`STS_010`) | Differential + Node | Delta Z = 1.76 mm across modality volumes | PASS |
| UI Resource Release, Reopen & Multi-Process RSS Audit | Electron UI + CDP Memory | After close: 0 slices / 0 MPR vols; 6-cycle RSS audit 0 JS/DOM/worker leaks | PASS |
| Native Windows x64 CI Installer + Launch + Unicode/Arabic + Uninstall | GitHub Actions (`windows-latest`) | win32 x64 10.0.26100, SlideFlow-Studio-Setup-2.1.1-beta.1-x64.exe, 0 exceptions | PASS |
| Native macOS Apple Silicon ARM64 DMG Install + Launch + PPTX/PDF/DICOM | Apple M1 Local DMG Install | SlideFlow-Studio-2.1.1-beta.1-arm64.dmg (2.1.1-beta.1 arm64), 0 exceptions | PASS |

## 8. Platform-Gated Features

| Feature | Gate Reason | QA Mitigation |
| --- | --- | --- |
| Apple Developer ID Signing / Notarization & Windows Authenticode Signing | No signing secrets configured in environment/GitHub repo; artifacts are unsigned (`ad-hoc` on macOS, unsigned NSIS on Windows) | CI & local builds cleanly produce unsigned installers; attach secrets to `.github/workflows/release.yml` for signed release |
| GitHub Actions Hosted `macos-15` ARM64 Runner Build | CI run 48171120439: GitHub macos-15 runner queued 15m02s and auto-canceled; covered natively on Apple M1 host instead | Native Apple Silicon M1 DMG/ZIP built, installed, and E2E verified locally (`qa_macos_native_dmg.cjs`) |
| Physical Smart Board IR/Capacitive Touch, Stylus Eraser & 3-Monitor EDID Hotplug | No physical Smart Board or external projector connected on test hosts | CDP touch scrub (`Input.dispatchTouchEvent`), dual-window control authority & [`SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md`](./SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md) |

## 9. Not-Tested Workflows

| Workflow | Reason Not Executed |
| --- | --- |
| Lossy JPEG 2000 / JPEG-LS / MPEG Pixel Decoding | Intentionally unsupported transfer syntaxes fail closed with user compatibility notice (RLE Lossless `.1.2.5` & JPEG Baseline `.1.2.4.50` supported offline) |
| Live GitHub Releases Self-Update Download & Signature Flash on Signed Build | Release is Draft Prerelease and unsigned; UpdatePanel UI & blockmap/YAML differential logic verified offline in Vitest & Settings UI |
| Physical Windows PC Hardware GPU Drivers & Physical Smart Board / Projector Session | Classified `HARDWARE-BLOCKED` in [`SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md`](./SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md) (headless Windows CI used `ANGLE Vulkan SwiftShader`) |
| Clinical Diagnostic Reading / DICOM Part 14 GSDF Calibration | Non-diagnostic teaching software scope; excluded by mission boundaries |

## 10. Performance Measurements (GPU vs Software vs Node)

See full breakdown in [`PERFORMANCE_BENCHMARK_REPORT.md`](./PERFORMANCE_BENCHMARK_REPORT.md).

| Workflow | Slides | Open (GPU) | Open (SW) | Scrub P50/P95 (GPU) | Scrub P50/P95 (SW) | MPR Plane/Slab (GPU) | Audience Sync (GPU) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| UI-TCIA-CT-267 | 267 | 441.5 ms | 501.48 ms | 24.19 / 36.73 ms | 56.66 / 87.35 ms | 33.4 / 49.28 ms | 1094.29 ms |
| UI-SYNTH-CT-540-EVICTION | 540 | 721.19 ms | 928.34 ms | 32.75 / 62.07 ms | 75.11 / 109.17 ms | 2D Fallback | 977.27 ms |
| UI-TCIA-MR-AXIAL-48 | 48 | 109.59 ms | Not Run in SW | 12.34 / 23.28 ms | - | 33.22 / 33.14 ms | 793.65 ms |
| UI-TCIA-MR-CORONAL-24 | 24 | 129.17 ms | Not Run in SW | 13.27 / 16.34 ms | - | 33.21 / 32.55 ms | 783.43 ms |
| UI-TCIA-CT-LIDC-65 | 65 | 220.75 ms | Not Run in SW | 12.35 / 26.25 ms | - | 33.31 / 33.23 ms | 797.39 ms |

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

## 12. Visual Evidence Screenshots (23 Captured)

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
- [`win_native_launch.png`](./evidence/screenshots/win_native_launch.png)
- [`win_native_unicode_dicom.png`](./evidence/screenshots/win_native_unicode_dicom.png)
