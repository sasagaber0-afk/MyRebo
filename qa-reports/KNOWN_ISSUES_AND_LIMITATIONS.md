# Known Issues, Platform Gates & Clinical Boundaries

- **Run ID:** `QA-FINAL-20261209T151328Z`
- **Version:** `2.1.1-beta.1`
- **Generated At (UTC):** `2026-12-09T15:13:28.047Z`
- **Git Branch / Commit:** `fix/smartboard-freeze-and-performance` @ `606356f`
- **Pull Request / Latest CI / Draft Prerelease:** [PR #1](https://github.com/sasagaber0-afk/MyRebo/pull/1) · [CI Run 48319498039 (Windows x64 & macOS Intel PASS; ARM64 Queue-Cancelled; Local M1 ARM64 PASS)](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48319498039) · [Prior 4/4 CI 48229410570](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48229410570) · [Draft Prerelease v2.1.1-beta.1 (406446f)](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf)
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

Generated from run `QA-FINAL-20261209T151328Z`.

## Verification Boundaries, Signing Status & Known Edge Cases

1. **Native Windows x64 Qualification, SwiftShader & Unsigned Authenticode Status:** Executed natively on GitHub Actions `windows-latest` (`win32 x64 10.0.26100`, `Microsoft Windows Server 2025 Datacenter`, CI run `48319498039`) -> `PASS` (`SlideFlow-Studio-Setup-2.1.1-beta.1-x64.exe`, 104.19 MiB, strict installer/shortcut/uninstall/temp-cleanup assertions, Arabic/Unicode PPTX/PDF/DICOM, crash recovery, Settings persistence, **Mid 267-slice CT+MPR+Audience**, **Low Affinity-Mask-3 48-slice MR+MPR & 540-slice CT eviction/restoration+Audience**, PowerShell `Win32_Process` tree memory, 0 exceptions). GPU Classification: `SOFTWARE_SWIFTSHADER` (`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`); **Hardware GPU Acceleration:** `HARDWARE-GATED (Not Verified)`. Binary is **unsigned** and physical Windows laptop + Smart Board hardware testing is `HARDWARE-BLOCKED`.
2. **Native macOS ARM64 & Intel x64 Qualification & Ad-Hoc Signature Status:** Apple Silicon ARM64 DMG (`SlideFlow-Studio-2.1.1-beta.1-arm64.dmg`, 131.77 MiB, `2.1.1-beta.1` `arm64`) installed and verified natively on M1 -> `PASS` (PPTX/PDF/DICOM/Settings/Updater, 0 exceptions, `unsigned (ad-hoc / no Apple Developer ID)`) plus packaged `2.1.1-beta.1` 7/7 Groups A-G E2E (`qa_full_product_ui.cjs --binary=...`). In GitHub Actions CI run `48319498039`, `windows-latest` and `macos-15-intel` passed while hosted `macos-15` ARM64 timed out twice in GitHub's runner queue (`stepCount: 0`, skipping `Merge Dual-Arch`; prior 4/4 green CI verified in Run `48229410570`).
3. **Simulated Resource Profiles (`SIMULATED_RESOURCE_PROFILE`):** Windows Low (`1` worker / `128 MiB` decoded / `64 MiB` raw / `ProcessorAffinity = 3`) and Mid (`2` workers / `256 MiB` decoded) profiles ran on the GitHub Actions `windows-latest` VM (`15.99 GiB` RAM, 4 vCPUs); physical low-end 8 GB hardware was not directly tested.
4. **Physical Multi-Display Hardware & Interactive Smart Board (`HARDWARE-BLOCKED`):** Windowed Audience sync, bi-directional control authority (Operator / Board / Shared Control), disconnect/reconnect rehydration, and Touch Scrub via CDP `Input.dispatchTouchEvent` were verified in live Electron windows. Physical 3-monitor EDID attach/hotplug, projector mirroring, physical capacitive/IR touch, hardware stylus eraser tail, and palm rejection require an on-site doctor Smart Board + projector setup; see [`SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md`](./SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md).
5. **3D Slicer Cross-Tool Check:** 3D Slicer is not installed on this host. Independent differential reference verification of all 1084 files and 12 clinical/adversarial series was performed against `pydicom 3.0.2` + `numpy 2.5.5`.
6. **Unsupported Compressed DICOM Transfer Syntaxes:** JPEG 2000 (`1.2.840.10008.1.2.4.90`, `.91`), JPEG-LS (`.80`, `.81`), Lossless JPEG (`.57`, `.70`), JPEG Extended 12-bit (`.51`), Deflated Explicit VR LE (`.1.99`), and MPEG/HTJ2K are intentionally unsupported and fail closed with an explicit user-facing compatibility notice (`UI-REJECT-J2K`); RLE Lossless (`.1.2.5`) and JPEG Baseline (`.1.2.4.50`) are supported offline.
7. **Known Upstream Malformed GDCM/uavila Conformance Fixtures (4 files):**
   - `gdcm_data_sample/DICOMDIR`: entries=0, traversal=false
   - `gdcm_data_sample/ExplicitVRforPublicElementsImplicitVRforShadowElements.dcm`: slope 1.411233 !== 1
   - `gdcm_data_sample/IM-0001-0066.dcm`: Truncated DICOM element (6D00,6800): declared 1711302656 bytes exceeds remaining 8829 bytes.
   - `uavila_dicom_test_files/files/gdcm-CT-MONO2-8-abdo.dcm`: pixelSpacing mismatch
8. **By-Design Functional Scope Caps:**
   - **Legacy `.ppt` (pre-2007 binary):** Text extraction with explicit warnings; full XML shape round-trip applies to `.pptx`/`.pptm`/`.ppsx`.
   - **Orthogonal 3D MPR & 512 MiB Cap:** Rejects strongly oblique acquisitions (`MIN_AXIS_ALIGNED_COMPONENT = 0.996`, > ~5.1 deg tilt) and volumes exceeding 512 MiB (such as the 540-slice phantom) back to 2D viewing rather than fabricating inaccurate geometry or exhausting RAM.
9. **Chromium / OS RSS Allocator Reuse & Windows CI Sample-0 rAF Note:** After closing a study, SlideFlow releases 100% of internal slice buffers, raw byte caches, source registrations, workers, DOM nodes, listeners, and MPR volumes (`0 slices / 0 bytes / 0 vols`); native PartitionAlloc/libc/Metal/Windows backing pages may remain mapped in OS `RSS` for allocator reuse. On Windows CI, sample 0 of `rafFrameTimeMs.minMs` (`-5.27 ms` Mid / `-38.20 ms` Low) reflects `performance.now()` initialized just after the first `requestAnimationFrame` callback timestamp, whereas `p50Ms` (`15.6 ms`) and `p95Ms` (`15.7 ms` Mid / `31.4 ms` Low) capture true Chromium frame pacing.

## Diagnostic & Clinical Boundary Statement

- **Non-Diagnostic Software:** SlideFlow Studio is qualified strictly as an engineering / educational medical imaging presentation environment. It is **NOT** FDA-cleared, CE-marked, or clinically/diagnostically validated, and lacks DICOM Part 14 GSDF calibrated luminance QA.
- **PHI Warning:** Burned-in pixel annotations on Ultrasound / Secondary Capture images are flagged with a warning badge and are not altered when hiding DICOM header tags.

## Workstream B (multi-pane & cine) additions
- **FPS Presets & VFR Limitation:** Browsers do not reliably expose container CFR metadata across formats; FPS defaults to `30*` until selected by the user. Electron UI pixel verification exercised `30`, `24`, and `60` fps (`delta24 = 0.0434 s`, `delta60 = 0.0167 s`), while `23.976`, `25`, `29.97`, `50`, and `59.94` fps are verified via unit frame math (`tests/multiPaneAnnotationIsolation.test.ts`) and `ffprobe` fixture checks (`scripts/qa/generate_video_fixtures.cjs`). Variable-frame-rate (VFR) video frame-stepping is **NOT QUALIFIED**.
- **Untested Heavy 4-Pane Loads:** Simultaneous 4-pane 16-bit DICOM/MPR decoding, 4-pane simultaneous video decoding, and >30-minute multi-pane soak sessions were not measured; only 22.1s `SHORT_CI_SMOKE` soak was executed on `feat/multipane-independence-and-medical-cine`.
- **Hardware & Native OS Multi-Pane Execution:** Workstream B checks ran on Apple M1 macOS with CDP synthetic pointer/wheel dispatch; physical Smart Board touch, palm rejection, stylus tail, external mixed-DPI projectors, and native Windows execution of Workstream B (beyond CI) remain **HARDWARE-BLOCKED / ENVIRONMENT-GATED**.
- **Multi-Pane Export Rasterization:** `mergePaneAnnotationsForExport()` folds pane-scoped annotations back onto slide IDs in unit tests (`tests/multiPaneAnnotationIsolation.test.ts`) and `App.tsx` export paths, but end-to-end multi-pane raster export output was not asserted in UI E2E.
- **Bundle Entry Chunk Size:** Multi-pane UI wiring increased `dist/assets/index-*.js` to `546.19 kB` (`141.88 kB` gzip), triggering Rollup/Vite's `>500 kB` informational chunk-size notice (`npm run build` exit `0`).
- **PR Stack & CI Status:** PR #3 (`feat/multipane-independence-and-medical-cine`) is stacked on open PR #2 (`fix/smartboard-freeze-and-performance`) and must not merge before PR #2; live PR #3 CI checks are inspected after push without claiming cancelled or pending macOS runner jobs as passing.
