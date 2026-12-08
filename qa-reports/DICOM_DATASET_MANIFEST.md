# SlideFlow Studio — Controlled DICOM QA Test Corpus Manifest

- **Generated:** `2026-12-08`
- **Dataset Groups:** `16`
- **Total DICOM / Adversarial Files:** `544`
- **Distinct SeriesInstanceUIDs:** `40`
- **Total Frames:** `594`
- **Total Size:** `242.40 MB` (`254178422` bytes)
- **Storage Policy:** Stored outside repository in `/Users/tst/Downloads/SlideFlow_QA_Workspace/datasets/`; originals preserved unmodified.

## Dataset Summary Table

| Dataset Group | Source | Classification | Modalities | Files | Series | Frames | Size (MB) | Transfer Syntaxes | License |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| `gdcm_data_sample` | https://github.com/malaterre/gdcmData | vendor conformance / edge-case samples | CT, MR | 10 | 8 | 10 | 5.45 | `1.2.840.10008.1.2, 1.2.840.10008.1.2.1, 1.2.840.10008.1.2.4.57 ...` | GDCM public regression/conformance archive |
| `pydicom_data_mit` | https://github.com/pydicom/pydicom-data | synthetic / phantom / de-identified vendor test samples | CR, CT, MR, NM, OT, US | 20 | 9 | 48 | 2.28 | `1.2.840.10008.1.2, 1.2.840.10008.1.2.1, 1.2.840.10008.1.2.1.99 ...` | MIT License |
| `synthetic_adversarial_duplicate_slice` | local-generator://scripts/generate_synthetic_adversarial.py | synthetic | CT | 4 | 1 | 4 | 0.01 | `1.2.840.10008.1.2.1` | Repository internal QA test fixture (MIT) |
| `synthetic_adversarial_irregular_spacing` | local-generator://scripts/generate_synthetic_adversarial.py | synthetic | CT | 4 | 1 | 4 | 0.01 | `1.2.840.10008.1.2.1` | Repository internal QA test fixture (MIT) |
| `synthetic_adversarial_missing_geometry` | local-generator://scripts/generate_synthetic_adversarial.py | synthetic | CT | 4 | 1 | 4 | 0.01 | `1.2.840.10008.1.2.1` | Repository internal QA test fixture (MIT) |
| `synthetic_adversarial_oblique_20deg` | local-generator://scripts/generate_synthetic_adversarial.py | synthetic | CT | 4 | 1 | 4 | 0.01 | `1.2.840.10008.1.2.1` | Repository internal QA test fixture (MIT) |
| `synthetic_enhanced_multiframe_ct` | local-generator://scripts/generate_synthetic_adversarial.py | synthetic | CT | 1 | 1 | 8 | 0.02 | `1.2.840.10008.1.2.1` | Repository internal QA test fixture (MIT) |
| `synthetic_malformed_security` | local-generator://scripts/generate_synthetic_adversarial.py | synthetic | CT | 3 | 1 | 3 | 0.01 | `1.2.840.10008.1.2.1, 1.2.999.999.77.1` | Repository internal QA test fixture (MIT) |
| `synthetic_monochrome1_single` | local-generator://scripts/generate_synthetic_adversarial.py | synthetic | CT | 1 | 1 | 1 | 0.00 | `1.2.840.10008.1.2.1` | Repository internal QA test fixture (MIT) |
| `synthetic_sagittal_mr_5slices` | local-generator://scripts/generate_synthetic_adversarial.py | synthetic | MR | 5 | 1 | 5 | 0.01 | `1.2.840.10008.1.2.1` | Repository internal QA test fixture (MIT) |
| `tcia_lidc_ct_small_65` | https://www.cancerimagingarchive.net/collection/lidc-idri/ | de-identified research data | CT | 65 | 1 | 65 | 32.62 | `1.2.840.10008.1.2` | CC-BY 3.0 (TCIA) |
| `tcia_prostate_mr_coronal_24` | https://www.cancerimagingarchive.net/collection/prostate-diagnosis/ | de-identified research data | MR | 24 | 1 | 24 | 3.08 | `1.2.840.10008.1.2.1` | CC-BY 3.0 (TCIA) |
| `tcia_rider_phantom_mri_70` | https://www.cancerimagingarchive.net/collection/rider-phantom-mri/ | phantom | MR | 70 | 1 | 70 | 35.71 | `1.2.840.10008.1.2.1` | CC-BY 3.0 (TCIA) |
| `tcia_sts_ct_large_267` | https://www.cancerimagingarchive.net/collection/soft-tissue-sarcoma/ | de-identified research data | CT | 267 | 1 | 267 | 134.11 | `1.2.840.10008.1.2` | CC-BY 3.0 (TCIA) |
| `tcia_sts_mr_axial_48` | https://www.cancerimagingarchive.net/collection/soft-tissue-sarcoma/ | de-identified research data | MR | 48 | 1 | 48 | 24.10 | `1.2.840.10008.1.2` | CC-BY 3.0 (TCIA) |
| `uavila_dicom_test_files` | https://github.com/uavila/dicom-test-files | de-identified / vendor conformance test files | CR, CT, MR, NM, OT, SC, US | 14 | 11 | 29 | 4.98 | `1.2.840.10008.1.2, 1.2.840.10008.1.2.1, 1.2.840.10008.1.2.2 ...` | Public upstream repo (no SPDX license file in repo; mixed OsiriX/LEADTOOLS/GDCM/NEMA conformance samples) |

## Per-Dataset Notes & Limitations

- **`gdcm_data_sample`**: Includes DICOMDIR index and unusual/legacy VR conformance fixtures
- **`pydicom_data_mit`**: Includes Explicit Big Endian, Deflated Explicit VR LE, RLE, JPEG-LS, JP2K, Enhanced CT/MR
- **`synthetic_adversarial_duplicate_slice`**: Deterministic synthetic fixture for adversarial geometry, functional groups, malformed/DoS, and MONOCHROME1 tests
- **`synthetic_adversarial_irregular_spacing`**: Deterministic synthetic fixture for adversarial geometry, functional groups, malformed/DoS, and MONOCHROME1 tests
- **`synthetic_adversarial_missing_geometry`**: Deterministic synthetic fixture for adversarial geometry, functional groups, malformed/DoS, and MONOCHROME1 tests
- **`synthetic_adversarial_oblique_20deg`**: Deterministic synthetic fixture for adversarial geometry, functional groups, malformed/DoS, and MONOCHROME1 tests
- **`synthetic_enhanced_multiframe_ct`**: Deterministic synthetic fixture for adversarial geometry, functional groups, malformed/DoS, and MONOCHROME1 tests
- **`synthetic_malformed_security`**: Deterministic synthetic fixture for adversarial geometry, functional groups, malformed/DoS, and MONOCHROME1 tests
- **`synthetic_monochrome1_single`**: Deterministic synthetic fixture for adversarial geometry, functional groups, malformed/DoS, and MONOCHROME1 tests
- **`synthetic_sagittal_mr_5slices`**: Deterministic synthetic fixture for adversarial geometry, functional groups, malformed/DoS, and MONOCHROME1 tests
- **`tcia_lidc_ct_small_65`**: Thorax CT clinical research scan; single axial reconstruction series
- **`tcia_prostate_mr_coronal_24`**: Coronal T2W TSE prostate MR
- **`tcia_rider_phantom_mri_70`**: No known limitations; single phantom scan session
- **`tcia_sts_ct_large_267`**: Large 267-slice CT paired with STS_010 MR
- **`tcia_sts_mr_axial_48`**: Axial T1 MR paired with STS_010 CT for multi-series & Z-Lock tests
- **`uavila_dicom_test_files`**: Contains intentionally diverse JPEG 2000, JPEG Lossless, RGB, MONOCHROME1, RLE samples; several compressed files expected to fail closed in zero-dep engine

> Full per-file SHA-256 checksums, frame counts, transfer syntax UIDs, and pixel decode flags are recorded in [dataset-manifest.json](dataset-manifest.json).
