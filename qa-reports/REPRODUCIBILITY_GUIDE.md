# QA Closure Reproducibility Guide

- **Run ID:** `QA-CLOSURE-20261208T200012Z`
- **Generated At (UTC):** `2026-12-08T20:00:12.826Z`
- **Git Branch / Commit:** `fix/dicom-scalability-and-audience-sync` @ `0f18cfb`
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

All QA scripts reside in [`scripts/qa/`](../scripts/qa/) and use Python `pydicom`, `numpy`, TypeScript via `tsx`, and native Electron CDP automation with zero external test frameworks added to `package.json`.

## Step-by-Step Exact Execution Commands

```bash
# 1. Generate synthetic adversarial fixtures (including 540-slice >256 MiB eviction phantom)
"$SLIDEFLOW_QA_WORKSPACE/.venv/bin/python" scripts/qa/generate_synthetic_adversarial.py

# 2. Extract independent pydicom + numpy ground truth and sanitized dataset manifest
"$SLIDEFLOW_QA_WORKSPACE/.venv/bin/python" scripts/qa/extract_reference_and_manifest.py

# 3. Differential 2D & 3D MPR geometry/scalar/ROI/Z-lock validation
npx tsx scripts/qa/diff_validate_slideflow.ts

# 4. Node headless performance, multi-study simultaneous load, eviction & 20-cycle churn stress
NODE_OPTIONS="--expose-gc" npx tsx scripts/qa/qa_perf_stability.ts

# 5. Build and run real Electron UI qualification (GPU enabled + Software baseline)
npm run build
node scripts/qa/qa_electron_ui.cjs --mode=gpu
node scripts/qa/qa_electron_ui.cjs --mode=software

# 6. Standard validation commands
npm run typecheck
npm test
npm run build
SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron
CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:dir

# 7. Regenerate machine-consistent JSON & Markdown reports
node scripts/qa/generate_qa_reports.mjs
```

## Evidence Artifacts

- Machine JSONs: [`dataset-manifest.json`](./dataset-manifest.json), [`test-results.json`](./test-results.json), [`performance-results.json`](./performance-results.json), [`stability-memory-results.json`](./stability-memory-results.json)
- Raw Electron logs: [`evidence/logs/`](./evidence/logs/)
- UI Screenshots (15 PNGs): [`evidence/screenshots/`](./evidence/screenshots/)
