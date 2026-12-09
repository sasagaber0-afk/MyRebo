# Known Issues, Platform Gates & Clinical Boundaries

- **Run ID:** `QA-FINAL-20261209T034709Z`
- **Version:** `2.1.1-beta.1`
- **Generated At (UTC):** `2026-12-09T03:47:09.029Z`
- **Git Branch / Commit:** `fix/qa-final-stability-and-reproducibility` @ `406446f`
- **Pull Request / CI / Draft Prerelease:** [PR #1](https://github.com/sasagaber0-afk/MyRebo/pull/1) · [CI Run 48171120439](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48171120439) · [Draft Prerelease v2.1.1-beta.1](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf)
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

Generated from run `QA-FINAL-20261209T034709Z`.

## Verification Boundaries, Signing Status & Known Edge Cases

1. **Native Windows x64 Qualification & Unsigned Authenticode Status:** Executed natively on GitHub Actions `windows-latest` (`win32 x64 10.0.26100`, CI run `48171120439`) -> `PASS` (`SlideFlow-Studio-Setup-2.1.1-beta.1-x64.exe`, 104.18 MiB, GPU `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`, desktop/Start Menu shortcuts, Unicode+Arabic PPTX/PDF/DICOM, crash recovery, Settings persistence, clean uninstall, 0 exceptions). Remaining Windows gap: binary is **unsigned** (no Authenticode secrets) and physical Windows laptop + Smart Board hardware testing is `HARDWARE-BLOCKED`.
2. **Native macOS ARM64 & Intel x64 Qualification & Ad-Hoc Signature Status:** Apple Silicon ARM64 DMG (`SlideFlow-Studio-2.1.1-beta.1-arm64.dmg`, 131.78 MiB, `2.1.1-beta.1` `arm64`) installed and verified natively on M1 -> `PASS` (PPTX/PDF/DICOM/Settings/Updater, 0 exceptions, `unsigned (ad-hoc / no Apple Developer ID)`). macOS Intel x64 (`macos-15-intel`) built & passed 219/219 unit tests + DMG/ZIP packaging in CI run `48171120439`; GitHub `macos-15` ARM64 runner queue timed out at 15m02s twice in run `48171120439`, so the ARM64 binary was built and qualified natively on M1 from identical `src/`.
3. **Physical Multi-Display Hardware & Interactive Smart Board (`HARDWARE-BLOCKED`):** Windowed Audience sync, bi-directional control authority (Operator / Board / Shared Control), disconnect/reconnect rehydration, and Touch Scrub via CDP `Input.dispatchTouchEvent` were verified in live Electron windows. Physical 3-monitor EDID attach/hotplug, projector mirroring, physical capacitive/IR touch, hardware stylus eraser tail, and palm rejection require an on-site doctor Smart Board + projector setup; see [`SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md`](./SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md).
4. **3D Slicer Cross-Tool Check:** 3D Slicer is not installed on this host. Independent differential reference verification of all 1084 files and 12 clinical/adversarial series was performed against `pydicom 3.0.2` + `numpy 2.5.5`.
5. **Unsupported Compressed DICOM Transfer Syntaxes:** JPEG 2000 (`1.2.840.10008.1.2.4.90`, `.91`), JPEG-LS (`.80`, `.81`), Lossless JPEG (`.57`, `.70`), JPEG Extended 12-bit (`.51`), Deflated Explicit VR LE (`.1.99`), and MPEG/HTJ2K are intentionally unsupported and fail closed with an explicit user-facing compatibility notice (`UI-REJECT-J2K`); RLE Lossless (`.1.2.5`) and JPEG Baseline (`.1.2.4.50`) are supported offline.
6. **Known Upstream Malformed GDCM/uavila Conformance Fixtures (4 files):**
   - `gdcm_data_sample/DICOMDIR`: entries=0, traversal=false
   - `gdcm_data_sample/ExplicitVRforPublicElementsImplicitVRforShadowElements.dcm`: slope 1.411233 !== 1
   - `gdcm_data_sample/IM-0001-0066.dcm`: Truncated DICOM element (6D00,6800): declared 1711302656 bytes exceeds remaining 8829 bytes.
   - `uavila_dicom_test_files/files/gdcm-CT-MONO2-8-abdo.dcm`: pixelSpacing mismatch
7. **By-Design Functional Scope Caps:**
   - **Legacy `.ppt` (pre-2007 binary):** Text extraction with explicit warnings; full XML shape round-trip applies to `.pptx`/`.pptm`/`.ppsx`.
   - **Orthogonal 3D MPR & 512 MiB Cap:** Rejects strongly oblique acquisitions (`MIN_AXIS_ALIGNED_COMPONENT = 0.996`, > ~5.1 deg tilt) and volumes exceeding 512 MiB (such as the 540-slice phantom) back to 2D viewing rather than fabricating inaccurate geometry or exhausting RAM.
8. **Chromium / macOS OS RSS Allocator Reuse After Document Close:** After closing a study, SlideFlow releases 100% of internal slice buffers, raw byte caches, source registrations, workers, DOM nodes, listeners, and MPR volumes (`0 slices / 0 bytes / 0 vols`); native PartitionAlloc/libc/Metal backing pages may remain mapped in OS `RSS` for allocator reuse.

## Diagnostic & Clinical Boundary Statement

- **Non-Diagnostic Software:** SlideFlow Studio is qualified strictly as an engineering / educational medical imaging presentation environment. It is **NOT** FDA-cleared, CE-marked, or clinically/diagnostically validated, and lacks DICOM Part 14 GSDF calibrated luminance QA.
- **PHI Warning:** Burned-in pixel annotations on Ultrasound / Secondary Capture images are flagged with a warning badge and are not altered when hiding DICOM header tags.
