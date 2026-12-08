# Known Issues, Platform Gates & Clinical Boundaries

- **Run ID:** `QA-CLOSURE-20261208T200012Z`
- **Generated At (UTC):** `2026-12-08T20:00:12.826Z`
- **Git Branch / Commit:** `fix/dicom-scalability-and-audience-sync` @ `0f18cfb`
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

Generated from run `QA-CLOSURE-20261208T200012Z`.

## Remaining Technical / Verification Gaps

1. **Windows Packaging Cross-Build on macOS ARM64 (`package:win:dir`):** Executed on `darwin/arm64` -> exit code 0 (Windows x64 unpacked Electron dir bundle built on macOS arm64 (unsigned local build; native Windows execution still platform-gated)). Windows NSIS/portable packaging and Windows DirectX/DX11 ANGLE GPU behavior must be built and verified on a native Windows host.
2. **Physical Multi-Display Hardware (Laptop + Smart Board + Projector):** Windowed Audience sync, bi-directional state updates, Touch Scrub via CDP `Input.dispatchTouchEvent`, and sync-generation cancellation were verified in live Electron windows on this single-display MacBook Air. Physical 3-monitor EDID attach/hotplug, projector mirroring, and capacitive/IR Smart Board hardware stylus events remain hardware-gated.
3. **3D Slicer Cross-Tool Check:** 3D Slicer is not installed on this host. Independent differential reference verification of all 1084 files and 12 clinical/adversarial series was performed against `pydicom 3.0.2` + `numpy 2.5.5`.
4. **Unsupported Compressed DICOM Transfer Syntaxes:** JPEG 2000 (`1.2.840.10008.1.2.4.90`, `.91`), JPEG-LS (`.80`, `.81`), Lossless JPEG (`.57`, `.70`), JPEG Extended 12-bit (`.51`), Deflated Explicit VR LE (`.1.99`), and MPEG/HTJ2K are intentionally unsupported and fail closed with an explicit user-facing compatibility notice (`UI-REJECT-J2K`); RLE Lossless (`.1.2.5`) is supported offline.
5. **Known Upstream Malformed GDCM/uavila Conformance Fixtures (4 files):**
   - `gdcm_data_sample/DICOMDIR`: entries=0, traversal=false
   - `gdcm_data_sample/ExplicitVRforPublicElementsImplicitVRforShadowElements.dcm`: slope 1.411233 !== 1
   - `gdcm_data_sample/IM-0001-0066.dcm`: Truncated DICOM element (6D00,6800): declared 1711302656 bytes exceeds remaining 8829 bytes.
   - `uavila_dicom_test_files/files/gdcm-CT-MONO2-8-abdo.dcm`: pixelSpacing mismatch
6. **macOS OS RSS Allocator Reuse After Document Close:** After closing a study, SlideFlow releases 100% of internal slice buffers, raw byte caches, source registrations, and MPR volumes (`0 slices / 0 bytes / 0 volumes`, and V8 `ArrayBuffers` returns to baseline); native libc/malloc/Metal backing pages may remain mapped in OS `RSS` for reuse until OS memory pressure.

## Diagnostic & Clinical Boundary Statement

- **Non-Diagnostic Software:** SlideFlow Studio is qualified strictly as an engineering / educational medical imaging presentation environment. It is **NOT** FDA-cleared, CE-marked, or clinically/diagnostically validated, and lacks DICOM Part 14 GSDF calibrated luminance QA.
- **PHI Warning:** Burned-in pixel annotations on Ultrasound / Secondary Capture images are flagged with a warning badge and are not altered when hiding DICOM header tags.
