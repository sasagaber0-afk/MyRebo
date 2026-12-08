# SlideFlow Studio — QA & Qualification Reproducibility Guide

- **Repository Root:** `/Users/tst/Downloads/SlideflowStudio`
- **QA Branch:** `qa/full-product-dicom-performance-qualification`
- **Verified Commit:** `0067c59` (plus documentation commit on top)

---

## 1. Prerequisites

- **Node.js & npm:** Node `v22.23.4`, `npm run build`
- **Python QA Reference Virtualenv (External, Never Added to `package.json`):**
  ```bash
  python3 -m venv /Users/tst/Downloads/SlideFlow_QA_Workspace/.venv
  /Users/tst/Downloads/SlideFlow_QA_Workspace/.venv/bin/pip install \
    pydicom==3.0.2 numpy==2.5.5 pillow==13.0.0 \
    pylibjpeg==2.1.0 pylibjpeg-libjpeg==2.5.0 pylibjpeg-openjpeg==2.6.0 python-gdcm==3.2.6
  ```

---

## 2. Reproducing the External Controlled DICOM Corpus (`544` files)

Datasets live outside the repository under `/Users/tst/Downloads/SlideFlow_QA_Workspace/datasets/`:

1. **`uavila/dicom-test-files`** (`14` `.dcm` files):
   ```bash
   git clone --depth 1 https://github.com/uavila/dicom-test-files.git /Users/tst/Downloads/SlideFlow_QA_Workspace/datasets/uavila_dicom_test_files
   ```
2. **TCIA Open-Access CC-BY 3.0 Series** (via NBIA REST `getImage?SeriesInstanceUID=<UID>`):
   - `tcia_lidc_ct_small_65` (`LIDC-IDRI`, `65` CT): `1.3.6.1.4.1.14519.5.2.1.6279.6001.314917368146772872954571551463`
   - `tcia_sts_ct_large_267` (`Soft-tissue-Sarcoma`, `267` CT): `1.3.6.1.4.1.14519.5.2.1.5168.1900.197754415891602187397505258429`
   - `tcia_sts_mr_axial_48` (`Soft-tissue-Sarcoma`, `48` MR): `1.3.6.1.4.1.14519.5.2.1.5168.1900.104193299251798317056218297018`
   - `tcia_prostate_mr_coronal_24` (`PROSTATE-DIAGNOSIS`, `24` MR): `1.3.6.1.4.1.14519.5.2.1.4792.2002.115178120278427420002997506613`
   - `tcia_rider_phantom_mri_70` (`RIDER Phantom MRI`, `70` MR): `1.2.840.113619.2.176.3596.3311940.6866.1220205031.849`
3. **`pydicom-data` (`MIT`, `20` files)** & **`malaterre/gdcmData` (`10` files)** & **Synthetic Adversarial Fixtures (`28` files)**:
   Generated & fetched via `/Users/tst/Downloads/SlideFlow_QA_Workspace/scripts/download_corpus.py` and `generate_synthetic_adversarial.py`. Full SHA-256 inventory is in [dataset-manifest.json](dataset-manifest.json).

---

## 3. Running Validation, Differential, UI & Benchmark Suites

```bash
cd /Users/tst/Downloads/SlideflowStudio

# 1. Core static, unit/integration, build, Electron smoke, macOS unpacked build
npm run typecheck
npm test
npm run build
SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron
CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:dir

# 2. Extract independent pydicom/numpy ground truth
/Users/tst/Downloads/SlideFlow_QA_Workspace/.venv/bin/python \
  /Users/tst/Downloads/SlideFlow_QA_Workspace/scripts/extract_reference_and_manifest.py

# 3. Differential validation (SlideFlow vs pydicom/numpy across 544 files & 11 series)
npx tsx /Users/tst/Downloads/SlideFlow_QA_Workspace/scripts/diff_validate_slideflow.ts

# 4. Hardware performance, scrubbing, MPR & 15-cycle GC memory churn
NODE_OPTIONS="--expose-gc" npx tsx \
  /Users/tst/Downloads/SlideFlow_QA_Workspace/scripts/qa_perf_stability.ts

# 5. Live Electron CDP UI automation & 16 screenshots
node /Users/tst/Downloads/SlideFlow_QA_Workspace/scripts/qa_electron_ui.cjs
```
