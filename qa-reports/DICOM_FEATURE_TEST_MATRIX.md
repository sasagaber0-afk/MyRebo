# DICOM Feature & UI Verification Matrix

- **Run ID:** `QA-FINAL-20261209T151328Z`
- **Version:** `2.1.1-beta.1`
- **Generated At (UTC):** `2026-12-09T15:13:28.047Z`
- **Git Branch / Commit:** `fix/smartboard-freeze-and-performance` @ `606356f`
- **Pull Request / Latest CI / Draft Prerelease:** [PR #1](https://github.com/sasagaber0-afk/MyRebo/pull/1) · [CI Run 48319498039 (Windows x64 & macOS Intel PASS; ARM64 Queue-Cancelled; Local M1 ARM64 PASS)](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48319498039) · [Prior 4/4 CI 48229410570](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48229410570) · [Draft Prerelease v2.1.1-beta.1 (406446f)](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf)
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

Generated directly from `test-results.json` (`runId: QA-FINAL-20261209T151328Z`).

## Differential Validation vs pydicom 3.0.2 + numpy 2.5.5

- **Total Files Checked:** 1084
- **Supported Files Passed:** 1062 / 1065 (99.72% of supported files; 3 known upstream nonstandard/malformed GDCM fixtures) out of 1084 total corpus files checked
- **Unsupported Transfer Syntaxes Rejected Fail-Closed:** 15
- **Malformed / Traversal Files Rejected Fail-Closed:** 3
- **DICOMDIR Manifests Verified (Safe Join / Traversal Rejected):** 1
- **Series Checked:** 12 / 12 PASS
- **Unexpected Discrepancies:** 0
- **Known Upstream Malformed Conformance Fixtures Documented:** 4
- **CT <-> MR Spatial Z-Lock (`tcia_sts_mr_axial_48` <-> `tcia_sts_ct_large_267`):** `PASS` (MR slice 38 at z=86.28 mm -> CT slice 18 at z=88.04 mm, delta=1.76 mm)

| Series Group | Files | Slides | MPR Compatible | Eviction Restore | Status |
| --- | --- | --- | --- | --- | --- |
| tcia_lidc_ct_small_65 | 65 | 65 | Yes | FAIL | PASS |
| tcia_sts_ct_large_267 | 267 | 267 | Yes | FAIL | PASS |
| tcia_sts_mr_axial_48 | 48 | 48 | Yes | FAIL | PASS |
| tcia_prostate_mr_coronal_24 | 24 | 24 | Yes | FAIL | PASS |
| tcia_rider_phantom_mri_70 | 70 | 70 | No (Duplicate or coincident slice positions detected between slices 1 and 2.) | FAIL | PASS |
| synthetic_large_ct_540_eviction | 540 | 540 | No (MPR 3D volume allocation (512×512×540×4 bytes) exceeds 512 MB limit.) | PASS | PASS |
| synthetic_sagittal_mr_5slices | 5 | 5 | Yes | FAIL | PASS |
| synthetic_enhanced_multiframe_ct | 1 | 8 | Yes | FAIL | PASS |
| synthetic_adversarial_irregular_spacing | 4 | 4 | No (Irregular slice spacing or missing slice gap detected between slices 1 and 2 (2.000 mm vs expected 2.667 mm).) | FAIL | PASS |
| synthetic_adversarial_duplicate_slice | 4 | 4 | No (Duplicate or coincident slice positions detected between slices 2 and 3.) | FAIL | PASS |
| synthetic_adversarial_missing_geometry | 4 | 4 | No (Slice 4 is missing ImagePositionPatient (0020,0032); cannot reconstruct 3D geometry from SliceThickness alone.) | FAIL | PASS |
| synthetic_adversarial_oblique_20deg | 4 | 4 | No (Oblique or double-oblique image plane orientation is not supported for orthogonal 3D MPR grid reconstruction without oblique resampling.) | FAIL | PASS |

### Known Upstream Malformed / Non-Standard Conformance Fixtures

| File | Classification | Observed Conformance Behavior |
| --- | --- | --- |
| gdcm_data_sample/DICOMDIR | DICOMDIR | entries=0, traversal=false |
| gdcm_data_sample/ExplicitVRforPublicElementsImplicitVRforShadowElements.dcm | NONSTANDARD_CONFORMANCE | slope 1.411233 !== 1 |
| gdcm_data_sample/IM-0001-0066.dcm | UNEXPECTED_PARSE_ERROR | Truncated DICOM element (6D00,6800): declared 1711302656 bytes exceeds remaining 8829 bytes. |
| uavila_dicom_test_files/files/gdcm-CT-MONO2-8-abdo.dcm | NONSTANDARD_CONFORMANCE | pixelSpacing mismatch |

## Real Electron UI Qualification Runs (GPU Metal + Software Baseline)

- **GPU Mode (`(native GPU acceleration enabled)`):** 7/7 workflows PASS
- **Software Baseline (`--disable-gpu --no-sandbox`):** 2/2 workflows PASS

| Mode | Workflow ID | Slides | Assertions | Open Latency | Audience Sync | Status | Exceptions |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GPU | UI-TCIA-CT-267 | 267 | 13/13 | 441.5 ms | 1094.29 ms | PASS | 0 |
| GPU | UI-SYNTH-CT-540-EVICTION | 540 | 13/13 | 721.19 ms | 977.27 ms | PASS | 0 |
| GPU | UI-TCIA-MR-AXIAL-48 | 48 | 12/12 | 109.59 ms | 793.65 ms | PASS | 0 |
| GPU | UI-TCIA-MR-CORONAL-24 | 24 | 12/12 | 129.17 ms | 783.43 ms | PASS | 0 |
| GPU | UI-TCIA-CT-LIDC-65 | 65 | 12/12 | 220.75 ms | 797.39 ms | PASS | 0 |
| GPU | UI-REJECT-J2K | - | PASS | - | - | PASS | 0 |
| GPU | UI-REJECT-TRUNC | - | PASS | - | - | PASS | 0 |
| SOFTWARE | UI-TCIA-CT-267 | 267 | 13/13 | 501.48 ms | 891.4 ms | PASS | 0 |
| SOFTWARE | UI-SYNTH-CT-540-EVICTION | 540 | 13/13 | 928.34 ms | 834.39 ms | PASS | 0 |
