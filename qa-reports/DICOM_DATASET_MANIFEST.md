# DICOM Dataset Manifest

- **Run ID:** `QA-FINAL-20261209T151328Z`
- **Version:** `2.1.1-beta.1`
- **Generated At (UTC):** `2026-12-09T15:13:28.047Z`
- **Git Branch / Commit:** `fix/smartboard-freeze-and-performance` @ `606356f`
- **Pull Request / Latest CI / Draft Prerelease:** [PR #1](https://github.com/sasagaber0-afk/MyRebo/pull/1) · [CI Run 48319498039 (Windows x64 & macOS Intel PASS; ARM64 Queue-Cancelled; Local M1 ARM64 PASS)](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48319498039) · [Prior 4/4 CI 48229410570](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48229410570) · [Draft Prerelease v2.1.1-beta.1 (406446f)](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf)
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

Authoritative dataset inventory generated directly from `dataset-manifest.json` for run `QA-FINAL-20261209T151328Z`. All file paths are workspace-relative; local host paths and PHI are excluded.

- **Dataset Groups:** 17
- **Total Files:** 1084
- **Total Series UIDs:** 41
- **Total Frames:** 1134
- **Total Corpus Size:** 512.82 MiB

| Dataset Group | Class | Modalities | Files | Series | Frames | Size | Transfer Syntaxes | Scope / Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gdcm_data_sample | vendor conformance samples | CT, MR | 10 | 8 | 10 | 5.45 MiB | 1.2.840.10008.1.2, 1.2.840.10008.1.2.1, 1.2.840.10008.1.2.4.57, 1.2.840.10008.1.2.4.70 | Includes DICOMDIR and exotic VR edge cases |
| pydicom_data_mit | synthetic / phantom / conformance samples | CR, CT, MR, NM, OT, US | 20 | 9 | 48 | 2.28 MiB | 1.2.840.10008.1.2, 1.2.840.10008.1.2.1, 1.2.840.10008.1.2.1.99, 1.2.840.10008.1.2.2, 1.2.840.10008.1.2.4.51, 1.2.840.10008.1.2.4.70, 1.2.840.10008.1.2.4.80, 1.2.840.10008.1.2.4.90, 1.2.840.10008.1.2.4.91, 1.2.840.10008.1.2.5 | Explicit BE, Deflated, RLE, JPEG-LS, JP2K, Enhanced CT/MR |
| synthetic_adversarial_duplicate_slice | synthetic | CT | 4 | 1 | 4 | 0.01 MiB | 1.2.840.10008.1.2.1 | Deterministic fixture for adversarial geometry, enhanced multi-frame, malformed/DoS, MONOCHROME1, or 540-slice >256 MiB cache eviction |
| synthetic_adversarial_irregular_spacing | synthetic | CT | 4 | 1 | 4 | 0.01 MiB | 1.2.840.10008.1.2.1 | Deterministic fixture for adversarial geometry, enhanced multi-frame, malformed/DoS, MONOCHROME1, or 540-slice >256 MiB cache eviction |
| synthetic_adversarial_missing_geometry | synthetic | CT | 4 | 1 | 4 | 0.01 MiB | 1.2.840.10008.1.2.1 | Deterministic fixture for adversarial geometry, enhanced multi-frame, malformed/DoS, MONOCHROME1, or 540-slice >256 MiB cache eviction |
| synthetic_adversarial_oblique_20deg | synthetic | CT | 4 | 1 | 4 | 0.01 MiB | 1.2.840.10008.1.2.1 | Deterministic fixture for adversarial geometry, enhanced multi-frame, malformed/DoS, MONOCHROME1, or 540-slice >256 MiB cache eviction |
| synthetic_enhanced_multiframe_ct | synthetic | CT | 1 | 1 | 8 | 0.02 MiB | 1.2.840.10008.1.2.1 | Deterministic fixture for adversarial geometry, enhanced multi-frame, malformed/DoS, MONOCHROME1, or 540-slice >256 MiB cache eviction |
| synthetic_large_ct_540_eviction | synthetic | CT | 540 | 1 | 540 | 270.42 MiB | 1.2.840.10008.1.2.1 | Deterministic fixture for adversarial geometry, enhanced multi-frame, malformed/DoS, MONOCHROME1, or 540-slice >256 MiB cache eviction |
| synthetic_malformed_security | synthetic | CT | 3 | 1 | 3 | 0.01 MiB | 1.2.840.10008.1.2.1, 1.2.999.999.77.1 | Deterministic fixture for adversarial geometry, enhanced multi-frame, malformed/DoS, MONOCHROME1, or 540-slice >256 MiB cache eviction |
| synthetic_monochrome1_single | synthetic | CT | 1 | 1 | 1 | 0.00 MiB | 1.2.840.10008.1.2.1 | Deterministic fixture for adversarial geometry, enhanced multi-frame, malformed/DoS, MONOCHROME1, or 540-slice >256 MiB cache eviction |
| synthetic_sagittal_mr_5slices | synthetic | MR | 5 | 1 | 5 | 0.01 MiB | 1.2.840.10008.1.2.1 | Deterministic fixture for adversarial geometry, enhanced multi-frame, malformed/DoS, MONOCHROME1, or 540-slice >256 MiB cache eviction |
| tcia_lidc_ct_small_65 | de-identified research data | CT | 65 | 1 | 65 | 32.62 MiB | 1.2.840.10008.1.2 | Thorax CT clinical research scan (65 slices) |
| tcia_prostate_mr_coronal_24 | de-identified research data | MR | 24 | 1 | 24 | 3.08 MiB | 1.2.840.10008.1.2.1 | Coronal T2W TSE prostate MR (24 slices) |
| tcia_rider_phantom_mri_70 | phantom | MR | 70 | 1 | 70 | 35.71 MiB | 1.2.840.10008.1.2.1 | Single phantom scan session with MultiFlip T1 sharing positions (MPR rejected cleanly) |
| tcia_sts_ct_large_267 | de-identified research data | CT | 267 | 1 | 267 | 134.11 MiB | 1.2.840.10008.1.2 | Large 267-slice CT paired with STS_010 MR |
| tcia_sts_mr_axial_48 | de-identified research data | MR | 48 | 1 | 48 | 24.10 MiB | 1.2.840.10008.1.2 | Axial T1 MR (48 slices) paired with STS_010 CT |
| uavila_dicom_test_files | de-identified / vendor conformance test files | CR, CT, MR, NM, OT, SC, US | 14 | 11 | 29 | 4.98 MiB | 1.2.840.10008.1.2, 1.2.840.10008.1.2.1, 1.2.840.10008.1.2.2, 1.2.840.10008.1.2.4.70, 1.2.840.10008.1.2.4.90, 1.2.840.10008.1.2.4.91, 1.2.840.10008.1.2.5 | Mixed JPEG 2000, JPEG Lossless, RGB, MONOCHROME1, RLE conformance files |
