# QA Closure & Release Reproducibility Guide

- **Run ID:** `QA-FINAL-20261209T151328Z`
- **Version:** `2.1.1-beta.1`
- **Generated At (UTC):** `2026-12-09T15:13:28.047Z`
- **Git Branch / Commit:** `fix/smartboard-freeze-and-performance` @ `606356f`
- **Pull Request / Latest CI / Draft Prerelease:** [PR #1](https://github.com/sasagaber0-afk/MyRebo/pull/1) · [CI Run 48319498039 (Windows x64 & macOS Intel PASS; ARM64 Queue-Cancelled; Local M1 ARM64 PASS)](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48319498039) · [Prior 4/4 CI 48229410570](https://github.com/sasagaber0-afk/MyRebo/actions/runs/48229410570) · [Draft Prerelease v2.1.1-beta.1 (406446f)](https://github.com/sasagaber0-afk/MyRebo/releases/tag/untagged-1fb339247868ed8ef4cf)
- **Host Environment:** `darwin/arm64` (Apple M1, 8 cores, 8 GiB RAM, Node `v22.23.4`)
- **Electron GPU Mode Renderer:** `ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)`
- **Independent Reference Tooling:** `pydicom 3.0.2` + `numpy 2.5.5` (3D Slicer not installed on host)

---

All QA scripts reside in [`scripts/qa/`](../scripts/qa/) and use pinned Python packages ([`requirements-qa.lock.txt`](../scripts/qa/requirements-qa.lock.txt)), TypeScript via `tsx`, and native Electron CDP automation with zero extra runtime dependencies added to `package.json`.

## Step-by-Step Exact Execution Commands

```bash
# 0. Provision external Python 3.13 QA venv with pinned oracle packages
python3 -m venv "$SLIDEFLOW_QA_WORKSPACE/.venv"
"$SLIDEFLOW_QA_WORKSPACE/.venv/bin/pip" install -r scripts/qa/requirements-qa.lock.txt

# 1. Generate synthetic DICOM & Full Product (PDF/PPTX/MP4/WAV/sfsession) fixtures
"$SLIDEFLOW_QA_WORKSPACE/.venv/bin/python" scripts/qa/generate_synthetic_adversarial.py
node scripts/qa/generate_product_fixtures.mjs

# 2. Extract independent pydicom + numpy ground truth and sanitized dataset manifest
"$SLIDEFLOW_QA_WORKSPACE/.venv/bin/python" scripts/qa/extract_reference_and_manifest.py

# 3. Differential 2D & 3D MPR geometry/scalar/ROI/Z-lock validation
npx tsx scripts/qa/diff_validate_slideflow.ts

# 4. Node headless performance, adaptive policy before/after, eviction & 20-cycle churn stress
NODE_OPTIONS="--expose-gc" npx tsx scripts/qa/qa_perf_stability.ts
npx tsx scripts/qa/qa_resource_policy_bench.ts

# 5. Build, package, and run Electron UI, packaged 2.1.1-beta.1 E2E (A-G) & RSS leak audit
npm run build
CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac:arm64
node scripts/qa/qa_electron_ui.cjs --mode=gpu
node scripts/qa/qa_electron_ui.cjs --mode=software
node scripts/qa/qa_full_product_ui.cjs --binary="release/mac-arm64/SlideFlow Studio.app/Contents/MacOS/SlideFlow Studio"
SLIDEFLOW_DIAGNOSTICS=1 node scripts/qa/qa_smartboard_soak.cjs --mode=smoke
SLIDEFLOW_DIAGNOSTICS=1 node scripts/qa/qa_smartboard_soak.cjs --mode=stress
# Optional extended 30m/120m soak (not run in CI):
# SLIDEFLOW_DIAGNOSTICS=1 node scripts/qa/qa_smartboard_soak.cjs --mode=soak --duration-min=30
node scripts/qa/qa_rss_investigation.cjs

# 6. Dual-arch macOS & Windows packaging + native DMG / Windows CI checks
npm run typecheck
npm test
npm run build
SLIDEFLOW_CI_SMOKE=1 npm run smoke:electron
node scripts/qa/qa_macos_native_dmg.cjs
# Windows CI native NSIS check (Low/Mid profiles + 48/267/540 series) runs in GitHub Actions (.github/workflows/build-installers.yml):
# SLIDEFLOW_WIN_STRESS=1 node scripts/qa/ci_verify_windows_native.cjs
# node scripts/verifyReleaseArtifacts.cjs --platform=all --version=2.1.1-beta.1 --release-dir=...

# 7. Regenerate machine-consistent JSON & Markdown reports
node scripts/qa/generate_qa_reports.mjs
```

## Evidence Artifacts

- Machine JSONs: [`dataset-manifest.json`](./dataset-manifest.json), [`test-results.json`](./test-results.json), [`performance-results.json`](./performance-results.json), [`stability-memory-results.json`](./stability-memory-results.json)
- Raw Electron & CI logs: [`evidence/logs/`](./evidence/logs/)
- UI Screenshots (26 PNGs, incl. macOS M1 DMG & Windows x64 CI): [`evidence/screenshots/`](./evidence/screenshots/)
- Smart Board Freeze Investigation & On-Site Capture Guide: [`SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md`](./SMARTBOARD_FREEZE_ROOT_CAUSE_REPORT.md) · [`SMARTBOARD_DIAGNOSTICS_USER_GUIDE.md`](./SMARTBOARD_DIAGNOSTICS_USER_GUIDE.md) · [`Run-SlideFlow-SmartBoard-Diagnostics.bat`](../scripts/qa/Run-SlideFlow-SmartBoard-Diagnostics.bat)
- Physical Hardware Acceptance Checklist: [`SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md`](./SMARTBOARD_PHYSICAL_HARDWARE_CHECKLIST.md)
